import type { OAuthManager } from "./oauth.js";
import type { StoredProfile } from "./profiles.js";

export interface ApiEndpoints {
  data: string;
  analytics: string;
  reporting: string;
  /** Media uploads (captions). Defaults to Google's upload endpoint. */
  upload?: string;
}

export const GOOGLE_APIS: ApiEndpoints = {
  data: "https://www.googleapis.com/youtube/v3",
  analytics: "https://youtubeanalytics.googleapis.com/v2",
  reporting: "https://youtubereporting.googleapis.com/v1",
  upload: "https://www.googleapis.com/upload/youtube/v3",
};

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Query = Record<string, string | number | boolean | undefined>;

/** One authorized channel. Picks the right API (Data, Analytics or Reporting) for each call. */
export class YouTubeClient {
  constructor(
    private readonly oauth: OAuthManager,
    private readonly profile: StoredProfile,
    private readonly apis: ApiEndpoints = GOOGLE_APIS,
  ) {}

  private async request<T>(url: string, init: RequestInit = {}, retry = true): Promise<T> {
    const token = await this.oauth.accessToken(this.profile);
    const response = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
    if (response.status === 401 && retry) {
      this.oauth.forget(this.profile.profile);
      return this.request<T>(url, init, false);
    }
    return parseResponse<T>(response);
  }

  private url(base: string, path: string, query: Query = {}): string {
    const url = new URL(`${base}${path}`);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  data<T>(path: string, query: Query): Promise<T> {
    return this.request<T>(this.url(this.apis.data, path, query));
  }

  /**
   * Public Data API resources read with an API key instead of the owner's token. Comments need this: Google only lets
   * OAuth list them with a scope that can also manage them, and this server stays read-only.
   */
  async publicData<T>(path: string, query: Query, apiKey: string): Promise<T> {
    return parseResponse<T>(await fetch(this.url(this.apis.data, path, { ...query, key: apiKey })));
  }

  /** A Data API change (POST, PUT or DELETE) with a JSON body. Needs a profile authorized for edit. */
  write<T>(method: "POST" | "PUT" | "DELETE", path: string, query: Query, body?: unknown): Promise<T> {
    return this.request<T>(this.url(this.apis.data, path, query), {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify(body) }),
    });
  }

  /** A multipart upload: JSON metadata plus a file (captions). */
  upload<T>(method: "POST" | "PUT", path: string, query: Query, metadata: unknown, media: Buffer, mediaType = "application/octet-stream"): Promise<T> {
    const boundary = `mcp-youtube-${Date.now().toString(36)}`;
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
          `--${boundary}\r\nContent-Type: ${mediaType}\r\n\r\n`,
      ),
      media,
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    return this.request<T>(this.url(this.apis.upload ?? GOOGLE_APIS.upload!, path, { ...query, uploadType: "multipart" }), {
      method,
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });
  }

  analytics<T>(query: Query): Promise<T> {
    return this.request<T>(this.url(this.apis.analytics, "/reports", { ids: "channel==MINE", ...query }));
  }

  reporting<T>(path: string, query: Query = {}, init: RequestInit = {}): Promise<T> {
    return this.request<T>(this.url(this.apis.reporting, path, query), init);
  }

  /** Report files are downloaded with the same authorization. */
  download(url: string): Promise<string> {
    return this.request<string>(url);
  }
}

async function parseResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[] } };
    const reason = body.error?.errors?.[0]?.reason;
    const hint =
      reason === "quotaExceeded"
        ? " The daily quota of this Google Cloud project is used up; it resets at midnight Pacific time."
        : response.status === 403
          ? " Check that the API is enabled in the Google Cloud project and that this account owns or manages the channel."
          : "";
    throw new ApiError(`YouTube API ${response.status}${reason ? ` (${reason})` : ""}: ${body.error?.message ?? response.statusText}.${hint}`, response.status);
  }
  if (response.status === 204) return undefined as T;
  const type = response.headers.get("content-type") ?? "";
  return (type.includes("json") ? await response.json() : await response.text()) as T;
}

// ---------------------------------------------------------------- shapes and helpers

export interface AnalyticsResponse {
  columnHeaders?: { name: string }[];
  rows?: (string | number)[][];
}

/** Turns an Analytics API answer into plain objects. */
export function rowsToObjects(response: AnalyticsResponse): Record<string, string | number>[] {
  const names = (response.columnHeaders ?? []).map((c) => c.name);
  return (response.rows ?? []).map((row) => Object.fromEntries(names.map((name, i) => [name, row[i] as string | number])));
}

/** ISO 8601 duration (PT1H2M3S) to seconds. */
export function durationSeconds(iso: string | undefined): number | undefined {
  const m = iso?.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return undefined;
  const [, d, h, min, s] = m.map((x) => Number(x ?? 0));
  return (d ?? 0) * 86400 + (h ?? 0) * 3600 + (min ?? 0) * 60 + (s ?? 0);
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The day before an ISO timestamp, as YYYY-MM-DD. Analytics counts days in Pacific time, so a video published
 * early in the UTC day may already have views on the previous Pacific day.
 */
export function dayBefore(iso: string): string {
  return new Date(Date.parse(iso.slice(0, 10)) - 86_400_000).toISOString().slice(0, 10);
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
