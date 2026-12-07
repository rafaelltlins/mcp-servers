import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** A profile is one authorized Google account + YouTube channel, stored outside any project folder. */
export interface ChannelRef {
  id: string;
  title: string;
  handle?: string;
}

export interface StoredProfile {
  profile: string;
  refresh_token: string;
  scopes: string[];
  /** "edit" when the user also granted the edit scope (auth_start with access "edit"). */
  access: "read" | "edit";
  account_email?: string;
  channel?: ChannelRef;
  authorized_at: string;
}

const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export function defaultHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env.YOUTUBE_MCP_HOME?.trim()) return env.YOUTUBE_MCP_HOME.trim();
  if (process.platform === "win32" && env.APPDATA) return join(env.APPDATA, "mcp-youtube");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "mcp-youtube");
}

export function assertProfileName(name: string): string {
  if (!PROFILE_NAME.test(name)) {
    throw new Error("Invalid profile name: use 1 to 63 lowercase letters, digits, '-' or '_', starting with a letter or digit.");
  }
  return name;
}

export class ProfileStore {
  readonly dir: string;

  constructor(home: string) {
    this.dir = join(home, "profiles");
  }

  private file(name: string): string {
    return join(this.dir, `${assertProfileName(name)}.json`);
  }

  async get(name: string): Promise<StoredProfile | undefined> {
    try {
      return JSON.parse(await readFile(this.file(name), "utf8")) as StoredProfile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async require(name: string): Promise<StoredProfile> {
    const profile = await this.get(name);
    if (!profile) {
      throw new Error(`Profile '${name}' is not authorized yet. Call auth_start with this profile name first.`);
    }
    return profile;
  }

  async save(profile: StoredProfile): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    // The refresh token is a credential: keep the file private to the user where the OS supports it.
    await writeFile(this.file(profile.profile), JSON.stringify(profile, null, 2), { encoding: "utf8", mode: 0o600 });
  }

  async remove(name: string): Promise<boolean> {
    const path = this.file(name);
    try {
      await rm(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  async list(): Promise<StoredProfile[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const profiles: StoredProfile[] = [];
    for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
      const profile = await this.get(name.slice(0, -5)).catch(() => undefined);
      if (profile) profiles.push(profile);
    }
    return profiles;
  }
}

/** What tools may show about a profile: never the token. */
export function publicProfile(profile: StoredProfile) {
  const { refresh_token: _secret, ...rest } = profile;
  return rest;
}
