import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { ProfileStore, StoredProfile } from "./profiles.js";

/** Read-only scopes: every profile gets these. */
export const READ_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];

/**
 * Added only when the user asks for edit access. youtube.force-ssl lets the server change a video's details, send
 * captions and manage playlists; uploading videos (youtube.upload) is not part of this server.
 */
export const EDIT_SCOPES = ["https://www.googleapis.com/auth/youtube.force-ssl"];

export type Access = "read" | "edit";

export function scopesFor(access: Access): string[] {
  return access === "edit" ? [...READ_SCOPES, ...EDIT_SCOPES] : READ_SCOPES;
}

export function canEdit(scopes: string[]): boolean {
  return EDIT_SCOPES.every((s) => scopes.includes(s));
}

export interface OAuthEndpoints {
  authUrl: string;
  tokenUrl: string;
}

export const GOOGLE_ENDPOINTS: OAuthEndpoints = {
  authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
};

export interface OAuthOptions {
  clientId?: string;
  clientSecret?: string;
  endpoints?: Partial<OAuthEndpoints>;
  /** Opens the consent page. Tests pass a recorder; production opens the default browser. */
  openUrl?: (url: string) => void | Promise<void>;
  /** How long a started sign-in stays open for the browser to come back. */
  flowTtlMs?: number;
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
}

export interface FlowResult {
  status: "pending" | "authorized" | "failed";
  profile: string;
  error?: string;
  stored?: StoredProfile;
}

interface PendingFlow {
  profile: string;
  url: string;
  access: Access;
  done: Promise<FlowResult>;
  result?: FlowResult;
  close: () => void;
}

export class AuthError extends Error {}

export class OAuthManager {
  private readonly endpoints: OAuthEndpoints;
  private readonly flows = new Map<string, PendingFlow>();
  private readonly accessTokens = new Map<string, { token: string; expiresAt: number }>();

  constructor(
    private readonly store: ProfileStore,
    private readonly options: OAuthOptions = {},
  ) {
    this.endpoints = { ...GOOGLE_ENDPOINTS, ...options.endpoints };
  }

  private credentials(): { clientId: string; clientSecret: string } {
    const clientId = this.options.clientId?.trim();
    const clientSecret = this.options.clientSecret?.trim();
    if (!clientId || !clientSecret) {
      throw new AuthError(
        "YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET are not set. Create a Desktop OAuth client in Google Cloud and add both to this server's environment.",
      );
    }
    return { clientId, clientSecret };
  }

  /** Starts (or reuses) a browser sign-in for a profile. `onAuthorized` runs once with the new tokens. */
  async start(
    profile: string,
    onAuthorized: (tokens: { refreshToken: string; scopes: string[]; email?: string; accessToken: string; expiresIn: number }) => Promise<StoredProfile>,
    access: Access = "read",
  ): Promise<{ url: string; done: Promise<FlowResult> }> {
    const existing = this.flows.get(profile);
    if (existing && !existing.result && existing.access === access) return { url: existing.url, done: existing.done };
    if (existing && !existing.result) this.forget(profile);

    const { clientId, clientSecret } = this.credentials();
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(16).toString("hex");

    let resolve!: (result: FlowResult) => void;
    const done = new Promise<FlowResult>((r) => (resolve = r));
    const server: Server = createServer();
    let redirectUri = "";

    const finish = (result: FlowResult) => {
      const flow = this.flows.get(profile);
      if (flow) flow.result = result;
      clearTimeout(timer);
      server.close();
      resolve(result);
    };

    server.on("request", async (req, res) => {
      const url = new URL(req.url ?? "/", redirectUri);
      if (url.pathname !== "/") {
        res.writeHead(404).end();
        return;
      }
      const page = (title: string, text: string) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:sans-serif;max-width:32rem;margin:4rem auto"><h1>${title}</h1><p>${text}</p></body>`);
      };
      if (url.searchParams.get("state") !== state) {
        page("Sign-in not recognized", "This page does not match the sign-in that was started. Start it again from your assistant.");
        return;
      }
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      if (error || !code) {
        page("Sign-in cancelled", "Nothing was authorized. You can close this tab.");
        finish({ status: "failed", profile, error: `Google returned: ${error ?? "no code"}` });
        return;
      }
      try {
        const tokens = await this.tokenRequest({
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
          client_id: clientId,
          client_secret: clientSecret,
        });
        if (!tokens.refresh_token || !tokens.access_token) {
          throw new AuthError("Google did not return a refresh token. Remove this app's access in your Google account and sign in again.");
        }
        const stored = await onAuthorized({
          refreshToken: tokens.refresh_token,
          accessToken: tokens.access_token,
          expiresIn: tokens.expires_in ?? 3600,
          scopes: (tokens.scope ?? "").split(" ").filter(Boolean),
          email: emailFromIdToken(tokens.id_token),
        });
        page("Done", "The channel was authorized. You can close this tab and go back to your assistant.");
        finish({ status: "authorized", profile, stored });
      } catch (err) {
        page("Sign-in failed", "Go back to your assistant to see what happened.");
        finish({ status: "failed", profile, error: err instanceof Error ? err.message : String(err) });
      }
    });

    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const timer = setTimeout(
      () => finish({ status: "failed", profile, error: "The sign-in window expired. Call auth_start again." }),
      this.options.flowTtlMs ?? 10 * 60_000,
    );
    timer.unref();

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopesFor(access).join(" "),
      access_type: "offline",
      // consent: always return a refresh token. select_account: choose the account (and channel) each time.
      prompt: "consent select_account",
      include_granted_scopes: "true",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    });
    const url = `${this.endpoints.authUrl}?${params}`;
    this.flows.set(profile, { profile, url, access, done, close: () => server.close() });
    try {
      await this.options.openUrl?.(url);
    } catch {
      // The URL is also returned, so the user can open it by hand.
    }
    return { url, done };
  }

  /** Remembers a fresh access token so the first API call after sign-in needs no refresh. */
  rememberAccessToken(profile: string, token: string, expiresIn: number): void {
    this.accessTokens.set(profile, { token, expiresAt: Date.now() + (expiresIn - 60) * 1000 });
  }

  pending(profile: string): PendingFlow | undefined {
    const flow = this.flows.get(profile);
    return flow && !flow.result ? flow : undefined;
  }

  forget(profile: string): void {
    this.accessTokens.delete(profile);
    this.flows.get(profile)?.close();
    this.flows.delete(profile);
  }

  async accessToken(profile: StoredProfile): Promise<string> {
    const cached = this.accessTokens.get(profile.profile);
    if (cached && cached.expiresAt > Date.now()) return cached.token;
    const { clientId, clientSecret } = this.credentials();
    const tokens = await this.tokenRequest({
      grant_type: "refresh_token",
      refresh_token: profile.refresh_token,
      client_id: clientId,
      client_secret: clientSecret,
    }).catch((error: unknown) => {
      if (error instanceof AuthError && /invalid_grant/.test(error.message)) {
        throw new AuthError(
          `The authorization of profile '${profile.profile}' expired or was revoked. Call auth_start again. If this repeats every 7 days, publish the OAuth app (Google Cloud > OAuth consent screen > In production).`,
        );
      }
      throw error;
    });
    if (!tokens.access_token) throw new AuthError("Google did not return an access token.");
    this.rememberAccessToken(profile.profile, tokens.access_token, tokens.expires_in ?? 3600);
    return tokens.access_token;
  }

  private async tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
    const response = await fetch(this.endpoints.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    });
    const data = (await response.json().catch(() => ({}))) as TokenResponse;
    if (!response.ok || data.error) {
      // Never echo the request: it carries the client secret and tokens.
      throw new AuthError(`Token request failed (${response.status}): ${data.error ?? "unknown"}${data.error_description ? ` - ${data.error_description}` : ""}`);
    }
    return data;
  }
}

/** The id_token comes straight from Google's token endpoint over TLS, so its payload is only decoded, not verified. */
export function emailFromIdToken(idToken: string | undefined): string | undefined {
  const payload = idToken?.split(".")[1];
  if (!payload) return undefined;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { email?: string };
    return data.email;
  } catch {
    return undefined;
  }
}
