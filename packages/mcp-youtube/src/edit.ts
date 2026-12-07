import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";

import type { YouTubeClient } from "./youtube.js";

/**
 * Changes to the channel: a video's details, captions and playlists. Every function takes `dryRun`: it then reads
 * what is there and answers with what would change, sending nothing.
 */

// ---------------------------------------------------------------- video details

interface VideoSnippet {
  title?: string;
  description?: string;
  tags?: string[];
  categoryId?: string;
  defaultLanguage?: string;
  defaultAudioLanguage?: string;
}

/** The snippet fields videos.update keeps; anything left out of the request would be cleared, so all are sent back. */
const SNIPPET_FIELDS = ["title", "description", "tags", "categoryId", "defaultLanguage", "defaultAudioLanguage"] as const;

interface VideoStatus {
  privacyStatus?: string;
  publishAt?: string;
  embeddable?: boolean;
  license?: string;
  publicStatsViewable?: boolean;
  selfDeclaredMadeForKids?: boolean;
  containsSyntheticMedia?: boolean;
}

/** The status fields videos.update keeps; like the snippet, every one is sent back so nothing is reset. */
const STATUS_FIELDS = ["privacyStatus", "publishAt", "embeddable", "license", "publicStatsViewable", "selfDeclaredMadeForKids", "containsSyntheticMedia"] as const;

export type VideoChanges = Partial<Pick<VideoSnippet, (typeof SNIPPET_FIELDS)[number]>> & {
  /** public | unlisted | private. With publishAt it must be private (YouTube makes it public at that time). */
  privacyStatus?: string;
  /** ISO 8601, in the future: schedules the video. */
  publishAt?: string;
  /** "Altered or synthetic content" (YouTube Studio: "Uso de IA"): true = yes, false = no. */
  containsSyntheticMedia?: boolean;
  /** "Made for kids" declaration. */
  selfDeclaredMadeForKids?: boolean;
  /** "Paid promotion" declaration (product placement, sponsorship, endorsement). */
  hasPaidProductPlacement?: boolean;
};

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

function merge<T extends object>(fields: readonly string[], current: T, changes: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const value = changes[f] ?? (current as Record<string, unknown>)[f];
    if (value !== undefined) out[f] = value;
  }
  const changed: FieldChange[] = fields
    .filter((f) => changes[f] !== undefined && JSON.stringify(changes[f]) !== JSON.stringify((current as Record<string, unknown>)[f]))
    .map((f) => ({ field: f, before: (current as Record<string, unknown>)[f] ?? null, after: changes[f] }));
  return { out, changed };
}

export async function updateVideo(yt: YouTubeClient, videoId: string, changes: VideoChanges, dryRun: boolean) {
  if (changes.publishAt !== undefined) {
    const when = Date.parse(changes.publishAt);
    if (Number.isNaN(when)) throw new Error("publish_at must be an ISO 8601 date and time, e.g. 2026-12-13T09:00:00-03:00.");
    if (when <= Date.now()) throw new Error("publish_at must be in the future.");
    if (changes.privacyStatus && changes.privacyStatus !== "private") {
      throw new Error("A scheduled video stays private until publish_at; YouTube makes it public then. Leave privacy out or use 'private'.");
    }
    changes = { ...changes, privacyStatus: "private", publishAt: new Date(when).toISOString().replace(/\.\d{3}Z$/, "Z") };
  }
  const res = await yt.data<{
    items?: { id: string; snippet?: VideoSnippet; status?: VideoStatus; paidProductPlacementDetails?: { hasPaidProductPlacement?: boolean } }[];
  }>("/videos", { part: "snippet,status,paidProductPlacementDetails", id: videoId });
  const item = res.items?.[0];
  if (!item?.snippet) throw new Error(`Video ${videoId} not found, or this account cannot see it.`);
  const currentStatus = item.status ?? {};
  if (currentStatus.privacyStatus === "public" && changes.publishAt) throw new Error("This video is already public; it can no longer be scheduled.");

  const snippet = merge(SNIPPET_FIELDS, item.snippet, changes);
  const statusChanges = { ...changes } as Record<string, unknown>;
  // Making a scheduled video public or unlisted now drops its schedule.
  if (changes.privacyStatus && changes.privacyStatus !== "private" && !changes.publishAt) statusChanges.publishAt = undefined;
  const status = merge(STATUS_FIELDS, currentStatus, statusChanges);
  if (changes.privacyStatus && changes.privacyStatus !== "private" && currentStatus.publishAt) {
    delete status.out.publishAt;
    status.changed.push({ field: "publishAt", before: currentStatus.publishAt, after: null });
  }
  const paid = merge(["hasPaidProductPlacement"], item.paidProductPlacementDetails ?? {}, changes as Record<string, unknown>);
  const changed = [...snippet.changed, ...status.changed, ...paid.changed];
  if (snippet.out.title === undefined || snippet.out.categoryId === undefined) throw new Error("YouTube needs a title and a category to update a video.");
  if (!changed.length) return { video_id: videoId, status: "unchanged" as const, changes: [] };
  if (dryRun) return { video_id: videoId, status: "dry_run" as const, changes: changed };
  const parts = [snippet.changed.length ? "snippet" : "", status.changed.length ? "status" : "", paid.changed.length ? "paidProductPlacementDetails" : ""].filter(Boolean);
  const body: Record<string, unknown> = { id: videoId };
  if (snippet.changed.length) body.snippet = snippet.out;
  if (status.changed.length) body.status = status.out;
  if (paid.changed.length) body.paidProductPlacementDetails = paid.out;
  await yt.write("PUT", "/videos", { part: parts.join(",") }, body);
  return { video_id: videoId, status: "updated" as const, changes: changed };
}

// ---------------------------------------------------------------- localizations (title and description per language)

export interface LocalizationInput {
  title?: string;
  description?: string;
  /** Absolute path of a UTF-8 text file with the title (used when title is left out). */
  title_file?: string;
  /** Absolute path of a UTF-8 text file with the description (used when description is left out). */
  description_file?: string;
}

async function textFrom(value: string | undefined, file: string | undefined, what: string, lang: string) {
  if (value !== undefined) return value;
  if (file === undefined) return undefined;
  if (!isAbsolute(file)) throw new Error(`${lang}: ${what}_file must be an absolute path.`);
  return (await readFile(file, "utf8")).replace(/^﻿/, "").replace(/\s+$/, "");
}

/**
 * Adds or changes the title and description of a video in other languages (videos.localizations). Languages not named
 * keep what they have; `remove` takes languages out. The video's default language must be set, and it cannot be
 * localized here (its title and description are the main ones).
 */
export async function updateLocalizations(
  yt: YouTubeClient,
  videoId: string,
  input: Record<string, LocalizationInput>,
  remove: string[],
  dryRun: boolean,
) {
  const res = await yt.data<{ items?: { id: string; snippet?: VideoSnippet; localizations?: Record<string, { title?: string; description?: string }> }[] }>(
    "/videos",
    { part: "snippet,localizations", id: videoId },
  );
  const item = res.items?.[0];
  if (!item?.snippet) throw new Error(`Video ${videoId} not found, or this account cannot see it.`);
  const main = item.snippet.defaultLanguage;
  if (!main) throw new Error("The video has no default language; set default_language with video_update first (YouTube requires it for translations).");
  const current = item.localizations ?? {};
  const next: Record<string, { title: string; description: string }> = {};
  for (const [lang, v] of Object.entries(current)) next[lang] = { title: v.title ?? "", description: v.description ?? "" };
  const changed: FieldChange[] = [];
  for (const [lang, v] of Object.entries(input)) {
    if (lang.toLowerCase() === main.toLowerCase()) throw new Error(`${lang} is the video's default language; change its title and description with video_update.`);
    const title = await textFrom(v.title, v.title_file, "title", lang);
    const description = await textFrom(v.description, v.description_file, "description", lang);
    const before = current[lang];
    const after = { title: title ?? before?.title ?? "", description: description ?? before?.description ?? "" };
    if (!after.title) throw new Error(`${lang}: a title is required.`);
    if (after.title.length > 100) throw new Error(`${lang}: title has ${after.title.length} characters (YouTube allows 100).`);
    if (after.description.length > 5000) throw new Error(`${lang}: description has ${after.description.length} characters (YouTube allows 5000).`);
    if (/[<>]/.test(after.title + after.description)) throw new Error(`${lang}: YouTube does not accept < or > in titles and descriptions.`);
    if (before?.title === after.title && (before?.description ?? "") === after.description) continue;
    next[lang] = after;
    changed.push({ field: lang, before: before ? { title: before.title } : null, after: { title: after.title, description_chars: after.description.length } });
  }
  for (const lang of remove) {
    if (!next[lang]) continue;
    delete next[lang];
    changed.push({ field: lang, before: { title: current[lang]?.title }, after: null });
  }
  const languages = Object.keys(next).sort();
  if (!changed.length) return { video_id: videoId, default_language: main, status: "unchanged" as const, changes: [], languages };
  if (dryRun) return { video_id: videoId, default_language: main, status: "dry_run" as const, changes: changed, languages };
  await yt.write("PUT", "/videos", { part: "localizations" }, { id: videoId, localizations: next });
  return { video_id: videoId, default_language: main, status: "updated" as const, changes: changed, languages };
}

// ---------------------------------------------------------------- captions

interface CaptionResource {
  id: string;
  snippet?: { videoId?: string; language?: string; name?: string; trackKind?: string; isDraft?: boolean; lastUpdated?: string };
}

export interface CaptionTrack {
  id: string;
  language?: string;
  name?: string;
  /** standard = sent by the owner; asr = YouTube's automatic transcription; forced = forced captions. */
  kind?: string;
  draft?: boolean;
  last_updated?: string;
}

export async function listCaptions(yt: YouTubeClient, videoId: string): Promise<CaptionTrack[]> {
  const res = await yt.data<{ items?: CaptionResource[] }>("/captions", { part: "snippet", videoId });
  return (res.items ?? []).map((c) => ({
    id: c.id,
    language: c.snippet?.language,
    name: c.snippet?.name,
    kind: c.snippet?.trackKind?.toLowerCase(),
    draft: c.snippet?.isDraft,
    last_updated: c.snippet?.lastUpdated,
  }));
}

const CAPTION_START = /^(WEBVTT|﻿?WEBVTT|﻿?\d+\s*\r?\n\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->)/;

export async function uploadCaption(
  yt: YouTubeClient,
  opts: { videoId: string; file: string; language: string; name: string; replace: boolean; dryRun: boolean },
) {
  if (!isAbsolute(opts.file)) throw new Error("file must be an absolute path to an .srt or .vtt file.");
  const media = await readFile(opts.file);
  const text = media.toString("utf8").trimStart();
  if (!CAPTION_START.test(text)) throw new Error(`${opts.file} does not look like an SRT or WebVTT file.`);
  const cues = (text.match(/-->/g) ?? []).length;

  const existing = (await listCaptions(yt, opts.videoId)).filter((t) => t.kind === "standard" && t.language === opts.language && (t.name ?? "") === opts.name);
  if (existing.length && !opts.replace) {
    throw new Error(
      `The video already has a caption track in '${opts.language}'${opts.name ? ` named '${opts.name}'` : ""} (${existing.map((t) => t.id).join(", ")}). Pass replace: true to put this file in its place.`,
    );
  }
  const plan = { video_id: opts.videoId, language: opts.language, name: opts.name, cues, replaces: existing.map((t) => t.id) };
  if (opts.dryRun) return { status: "dry_run" as const, ...plan };
  for (const track of existing) await yt.write("DELETE", "/captions", { id: track.id });
  const created = await yt.upload<CaptionResource>(
    "POST",
    "/captions",
    { part: "snippet" },
    { snippet: { videoId: opts.videoId, language: opts.language, name: opts.name, isDraft: false } },
    media,
  );
  return { status: existing.length ? ("replaced" as const) : ("uploaded" as const), caption_id: created?.id, ...plan };
}

/** Saves one caption track (the owner's or YouTube's automatic one) of the channel's video to a file. */
export async function downloadCaption(yt: YouTubeClient, opts: { captionId: string; format: "srt" | "vtt" | "sbv"; output: string }) {
  if (!isAbsolute(opts.output)) throw new Error("output must be an absolute file path.");
  const text = await yt.data<string>(`/captions/${encodeURIComponent(opts.captionId)}`, { tfmt: opts.format });
  await mkdir(dirname(opts.output), { recursive: true });
  await writeFile(opts.output, text, "utf8");
  return { caption_id: opts.captionId, file: opts.output, cues: (text.match(/-->/g) ?? []).length };
}

// ---------------------------------------------------------------- playlists

interface PlaylistResource {
  id: string;
  snippet?: { title?: string; description?: string; defaultLanguage?: string; publishedAt?: string };
  status?: { privacyStatus?: string };
  contentDetails?: { itemCount?: number };
}

export interface PlaylistSummary {
  id: string;
  title: string;
  description?: string;
  privacy?: string;
  items?: number;
  default_language?: string;
}

const toPlaylist = (p: PlaylistResource): PlaylistSummary => ({
  id: p.id,
  title: p.snippet?.title ?? "",
  description: p.snippet?.description || undefined,
  privacy: p.status?.privacyStatus,
  items: p.contentDetails?.itemCount,
  default_language: p.snippet?.defaultLanguage,
});

export async function myPlaylists(yt: YouTubeClient): Promise<PlaylistSummary[]> {
  const out: PlaylistSummary[] = [];
  let pageToken: string | undefined;
  do {
    const res = await yt.data<{ items?: PlaylistResource[]; nextPageToken?: string }>("/playlists", {
      part: "snippet,status,contentDetails",
      mine: true,
      maxResults: 50,
      pageToken,
    });
    out.push(...(res.items ?? []).map(toPlaylist));
    pageToken = res.nextPageToken;
  } while (pageToken);
  return out;
}

interface PlaylistItemResource {
  id: string;
  snippet?: { title?: string; position?: number; resourceId?: { videoId?: string } };
}

export interface PlaylistEntry {
  item_id: string;
  video_id?: string;
  title?: string;
  position?: number;
}

export async function playlistEntries(yt: YouTubeClient, playlistId: string): Promise<PlaylistEntry[]> {
  const out: PlaylistEntry[] = [];
  let pageToken: string | undefined;
  do {
    const res = await yt.data<{ items?: PlaylistItemResource[]; nextPageToken?: string }>("/playlistItems", {
      part: "snippet",
      playlistId,
      maxResults: 50,
      pageToken,
    });
    out.push(
      ...(res.items ?? []).map((i) => ({ item_id: i.id, video_id: i.snippet?.resourceId?.videoId, title: i.snippet?.title, position: i.snippet?.position })),
    );
    pageToken = res.nextPageToken;
  } while (pageToken);
  return out;
}

export async function savePlaylist(
  yt: YouTubeClient,
  opts: { playlistId?: string; title: string; description?: string; privacy: string; language?: string; dryRun: boolean },
) {
  const snippet = { title: opts.title, description: opts.description ?? "", ...(opts.language ? { defaultLanguage: opts.language } : {}) };
  const body = { snippet, status: { privacyStatus: opts.privacy } };
  if (opts.playlistId) {
    const current = (await myPlaylists(yt)).find((p) => p.id === opts.playlistId);
    if (!current) throw new Error(`Playlist ${opts.playlistId} is not one of this channel's playlists.`);
    if (opts.dryRun) return { status: "dry_run" as const, before: current, after: { ...body, id: opts.playlistId } };
    const res = await yt.write<PlaylistResource>("PUT", "/playlists", { part: "snippet,status" }, { id: opts.playlistId, ...body });
    return { status: "updated" as const, playlist: toPlaylist(res) };
  }
  const same = (await myPlaylists(yt)).filter((p) => p.title.trim().toLowerCase() === opts.title.trim().toLowerCase());
  if (same.length) {
    throw new Error(`The channel already has a playlist titled '${opts.title}' (${same.map((p) => p.id).join(", ")}). Pass playlist_id to change it.`);
  }
  if (opts.dryRun) return { status: "dry_run" as const, would_create: body };
  const res = await yt.write<PlaylistResource>("POST", "/playlists", { part: "snippet,status" }, body);
  return { status: "created" as const, playlist: toPlaylist(res) };
}

export async function addToPlaylist(yt: YouTubeClient, opts: { playlistId: string; videoIds: string[]; position?: number; dryRun: boolean }) {
  const present = new Set((await playlistEntries(yt, opts.playlistId)).map((e) => e.video_id));
  const toAdd = [...new Set(opts.videoIds)].filter((id) => !present.has(id));
  const skipped = opts.videoIds.filter((id) => present.has(id));
  if (opts.dryRun) return { status: "dry_run" as const, playlist_id: opts.playlistId, would_add: toAdd, already_there: skipped };
  const added: string[] = [];
  for (const [i, videoId] of toAdd.entries()) {
    await yt.write("POST", "/playlistItems", { part: "snippet" }, {
      snippet: {
        playlistId: opts.playlistId,
        resourceId: { kind: "youtube#video", videoId },
        ...(opts.position !== undefined ? { position: opts.position + i } : {}),
      },
    });
    added.push(videoId);
  }
  return { status: "added" as const, playlist_id: opts.playlistId, added, already_there: skipped };
}
