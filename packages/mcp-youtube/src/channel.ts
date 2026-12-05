import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { chunk, dayBefore, daysAgo, durationSeconds, rowsToObjects, today, type AnalyticsResponse, type YouTubeClient } from "./youtube.js";

/** Analytics has no "lifetime" switch: a start date before YouTube existed covers everything. */
export const LIFETIME_START = "2005-02-14";

// ---------------------------------------------------------------- Data API

interface ChannelResource {
  id: string;
  snippet?: { title?: string; customUrl?: string; publishedAt?: string; country?: string; description?: string };
  statistics?: { viewCount?: string; subscriberCount?: string; hiddenSubscriberCount?: boolean; videoCount?: string };
  contentDetails?: { relatedPlaylists?: { uploads?: string } };
}

export interface ChannelSummary {
  id: string;
  title: string;
  handle?: string;
  published_at?: string;
  country?: string;
  subscribers?: number;
  views?: number;
  videos?: number;
  uploads_playlist?: string;
}

export async function myChannels(client: YouTubeClient): Promise<ChannelSummary[]> {
  const res = await client.data<{ items?: ChannelResource[] }>("/channels", { part: "snippet,statistics,contentDetails", mine: true });
  return (res.items ?? []).map((c) => ({
    id: c.id,
    title: c.snippet?.title ?? "",
    handle: c.snippet?.customUrl,
    published_at: c.snippet?.publishedAt,
    country: c.snippet?.country,
    subscribers: c.statistics?.hiddenSubscriberCount ? undefined : num(c.statistics?.subscriberCount),
    views: num(c.statistics?.viewCount),
    videos: num(c.statistics?.videoCount),
    uploads_playlist: c.contentDetails?.relatedPlaylists?.uploads,
  }));
}

export async function myChannel(client: YouTubeClient): Promise<ChannelSummary> {
  const [channel] = await myChannels(client);
  if (!channel) throw new Error("This Google account has no YouTube channel. Sign in again and pick the account or brand account that owns the channel.");
  return channel;
}

interface VideoResource {
  id: string;
  snippet?: { title?: string; description?: string; tags?: string[]; categoryId?: string; publishedAt?: string; defaultAudioLanguage?: string };
  contentDetails?: { duration?: string };
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
  status?: { privacyStatus?: string; publishAt?: string };
}

export interface VideoSummary {
  id: string;
  title: string;
  published_at?: string;
  privacy?: string;
  scheduled_for?: string;
  duration_s?: number;
  /** Guess from duration only (Shorts can last up to 3 minutes). Analytics' creatorContentType is the real answer. */
  likely_short?: boolean;
  views?: number;
  likes?: number;
  comments?: number;
  description?: string;
  tags?: string[];
  category_id?: string;
}

function toVideo(v: VideoResource, full: boolean): VideoSummary {
  const duration = durationSeconds(v.contentDetails?.duration);
  return {
    id: v.id,
    title: v.snippet?.title ?? "",
    published_at: v.snippet?.publishedAt,
    privacy: v.status?.privacyStatus,
    scheduled_for: v.status?.publishAt,
    duration_s: duration,
    likely_short: duration === undefined ? undefined : duration <= 180,
    views: num(v.statistics?.viewCount),
    likes: num(v.statistics?.likeCount),
    comments: num(v.statistics?.commentCount),
    ...(full
      ? { description: v.snippet?.description, tags: v.snippet?.tags, category_id: v.snippet?.categoryId }
      : {}),
  };
}

export async function videoDetails(client: YouTubeClient, ids: string[], full = false): Promise<VideoSummary[]> {
  const out: VideoSummary[] = [];
  for (const group of chunk(ids, 50)) {
    const res = await client.data<{ items?: VideoResource[] }>("/videos", { part: "snippet,contentDetails,statistics,status", id: group.join(",") });
    out.push(...(res.items ?? []).map((v) => toVideo(v, full)));
  }
  return out;
}

export async function listVideos(client: YouTubeClient, uploadsPlaylist: string, max: number): Promise<VideoSummary[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const res = await client.data<{ items?: { contentDetails?: { videoId?: string } }[]; nextPageToken?: string }>("/playlistItems", {
      part: "contentDetails",
      playlistId: uploadsPlaylist,
      maxResults: 50,
      pageToken,
    });
    for (const item of res.items ?? []) if (item.contentDetails?.videoId) ids.push(item.contentDetails.videoId);
    pageToken = res.nextPageToken;
  } while (pageToken && ids.length < max);
  return videoDetails(client, ids.slice(0, max));
}

// ---------------------------------------------------------------- comments (Data API)

interface CommentResource {
  id: string;
  snippet?: {
    videoId?: string;
    textDisplay?: string;
    authorDisplayName?: string;
    authorChannelId?: { value?: string };
    likeCount?: number;
    publishedAt?: string;
    updatedAt?: string;
  };
}

interface CommentThreadResource {
  id: string;
  snippet?: { videoId?: string; totalReplyCount?: number; topLevelComment?: CommentResource };
  replies?: { comments?: CommentResource[] };
}

export interface CommentSummary {
  id: string;
  author: string;
  by_owner: boolean;
  text: string;
  likes?: number;
  published_at?: string;
  edited_at?: string;
}

export interface CommentThread extends CommentSummary {
  video_id?: string;
  reply_count: number;
  /** Up to 5 replies, oldest first, as the API returns them with the thread. */
  replies: CommentSummary[];
  /** Newest of the comment and the returned replies. */
  last_activity: string;
  /** The owner wrote the comment or one of the returned replies. */
  answered_by_owner: boolean;
}

/** At most this many threads are read per call (1 quota unit per 100). */
const MAX_THREADS_SCANNED = 500;

function toComment(c: CommentResource, ownerId: string): CommentSummary {
  const s = c.snippet ?? {};
  return {
    id: c.id,
    author: s.authorDisplayName ?? "",
    by_owner: s.authorChannelId?.value === ownerId,
    text: s.textDisplay ?? "",
    likes: s.likeCount,
    published_at: s.publishedAt,
    ...(s.updatedAt && s.updatedAt !== s.publishedAt ? { edited_at: s.updatedAt } : {}),
  };
}

/**
 * Public comment threads of one video or of every video of the channel, newest activity first. Comments held for
 * review are not returned (reading them needs a write scope). With `since`, keeps only threads with a comment or
 * reply at or after it.
 */
export async function commentThreads(
  client: YouTubeClient,
  ownerId: string,
  apiKey: string,
  opts: { videoId?: string; since?: string; max: number },
): Promise<CommentThread[]> {
  const out: CommentThread[] = [];
  let scanned = 0;
  let pageToken: string | undefined;
  do {
    const query = {
      part: "snippet,replies",
      ...(opts.videoId ? { videoId: opts.videoId } : { allThreadsRelatedToChannelId: ownerId }),
      order: "time",
      textFormat: "plainText",
      maxResults: 100,
      pageToken,
    };
    const res = await client.publicData<{ items?: CommentThreadResource[]; nextPageToken?: string }>("/commentThreads", query, apiKey);
    for (const t of res.items ?? []) {
      scanned++;
      const top = t.snippet?.topLevelComment;
      if (!top) continue;
      const head = toComment(top, ownerId);
      const replies = (t.replies?.comments ?? [])
        .map((r) => toComment(r, ownerId))
        .sort((a, b) => (a.published_at ?? "").localeCompare(b.published_at ?? ""));
      const last_activity = [head.published_at, ...replies.map((r) => r.published_at)].filter((d): d is string => !!d).sort().at(-1) ?? "";
      if (opts.since && last_activity < opts.since) continue;
      out.push({
        ...head,
        video_id: t.snippet?.videoId ?? top.snippet?.videoId,
        reply_count: t.snippet?.totalReplyCount ?? replies.length,
        replies,
        last_activity,
        answered_by_owner: head.by_owner || replies.some((r) => r.by_owner),
      });
    }
    pageToken = res.nextPageToken;
  } while (pageToken && scanned < MAX_THREADS_SCANNED && (opts.since || out.length < opts.max));
  return out.sort((a, b) => b.last_activity.localeCompare(a.last_activity)).slice(0, opts.max);
}

// ---------------------------------------------------------------- Analytics API

export const VIDEO_METRICS = [
  "views",
  "estimatedMinutesWatched",
  "averageViewDuration",
  "averageViewPercentage",
  "likes",
  "comments",
  "shares",
  "subscribersGained",
  "subscribersLost",
];

export interface RetentionPoint {
  ratio: number;
  watch_ratio: number;
  relative?: number;
}

export interface VideoReport {
  video_id: string;
  period: { start: string; end: string };
  metrics?: Record<string, string | number>;
  traffic_sources?: { source: string; views: number; minutes: number }[];
  retention?: {
    points: RetentionPoint[];
    /** Share of the audience still watching at 30 s, interpolated (needs the duration). 1.0 = everyone who started. */
    at_30s?: number;
    at_60s?: number;
  };
  daily?: Record<string, string | number>[];
  errors?: Record<string, string>;
}

export async function videoReport(
  client: YouTubeClient,
  videoId: string,
  options: {
    start?: string;
    end?: string;
    /** Publication time: the default start, so a daily series doesn't carry thousands of empty days since 2005. */
    publishedAt?: string;
    durationS?: number;
    daily?: boolean;
    retention?: boolean;
    traffic?: boolean;
  } = {},
): Promise<VideoReport> {
  const start = options.start ?? (options.publishedAt ? dayBefore(options.publishedAt) : LIFETIME_START);
  const end = options.end ?? today();
  const report: VideoReport = { video_id: videoId, period: { start, end } };
  const errors: Record<string, string> = {};
  const filters = `video==${videoId}`;

  try {
    const res = await client.analytics<AnalyticsResponse>({ startDate: start, endDate: end, metrics: VIDEO_METRICS.join(","), filters });
    report.metrics = rowsToObjects(res)[0] ?? {};
  } catch (e) {
    errors.metrics = message(e);
  }

  if (options.traffic !== false) {
    try {
      const res = await client.analytics<AnalyticsResponse>({
        startDate: start,
        endDate: end,
        dimensions: "insightTrafficSourceType",
        metrics: "views,estimatedMinutesWatched",
        filters,
        sort: "-views",
      });
      report.traffic_sources = rowsToObjects(res).map((r) => ({
        source: String(r.insightTrafficSourceType),
        views: Number(r.views ?? 0),
        minutes: Number(r.estimatedMinutesWatched ?? 0),
      }));
    } catch (e) {
      errors.traffic_sources = message(e);
    }
  }

  if (options.retention !== false) {
    try {
      const res = await client.analytics<AnalyticsResponse>({
        startDate: start,
        endDate: end,
        dimensions: "elapsedVideoTimeRatio",
        metrics: "audienceWatchRatio,relativeRetentionPerformance",
        filters,
      });
      const points = rowsToObjects(res).map((r) => ({
        ratio: Number(r.elapsedVideoTimeRatio),
        watch_ratio: Number(r.audienceWatchRatio),
        relative: r.relativeRetentionPerformance === undefined ? undefined : Number(r.relativeRetentionPerformance),
      }));
      report.retention = {
        points,
        at_30s: options.durationS ? retentionAt(points, 30 / options.durationS) : undefined,
        at_60s: options.durationS ? retentionAt(points, 60 / options.durationS) : undefined,
      };
    } catch (e) {
      errors.retention = message(e);
    }
  }

  if (options.daily) {
    try {
      const res = await client.analytics<AnalyticsResponse>({
        startDate: start,
        endDate: end,
        dimensions: "day",
        metrics: "views,estimatedMinutesWatched,averageViewPercentage,subscribersGained",
        filters,
        sort: "day",
      });
      report.daily = rowsToObjects(res);
    } catch (e) {
      errors.daily = message(e);
    }
  }

  if (Object.keys(errors).length) report.errors = errors;
  return report;
}

/** Linear interpolation on the retention curve (elapsedVideoTimeRatio 0..1). */
export function retentionAt(points: RetentionPoint[], ratio: number): number | undefined {
  if (!points.length || ratio > 1) return undefined;
  const sorted = [...points].sort((a, b) => a.ratio - b.ratio);
  if (ratio <= sorted[0]!.ratio) return round(sorted[0]!.watch_ratio);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!;
    const b = sorted[i]!;
    if (ratio <= b.ratio) {
      const t = (ratio - a.ratio) / (b.ratio - a.ratio || 1);
      return round(a.watch_ratio + t * (b.watch_ratio - a.watch_ratio));
    }
  }
  return round(sorted[sorted.length - 1]!.watch_ratio);
}

/** Channel-wide daily series from `start` (YYYY-MM-DD) to today. */
export async function channelDaily(client: YouTubeClient, start: string) {
  const res = await client.analytics<AnalyticsResponse>({
    startDate: start,
    endDate: today(),
    dimensions: "day",
    metrics: "views,estimatedMinutesWatched,subscribersGained,subscribersLost",
    sort: "day",
  });
  return rowsToObjects(res);
}

/** Splits the channel's views between Shorts, long videos and lives. */
export async function contentTypeSplit(client: YouTubeClient, start = LIFETIME_START, end = today()) {
  const res = await client.analytics<AnalyticsResponse>({
    startDate: start,
    endDate: end,
    dimensions: "creatorContentType",
    metrics: "views,estimatedMinutesWatched,averageViewPercentage",
  });
  return rowsToObjects(res);
}

// ---------------------------------------------------------------- Reporting API (thumbnail impressions and CTR)

interface ReportType {
  id: string;
  name?: string;
  systemManaged?: boolean;
}
interface Job {
  id: string;
  reportTypeId: string;
  name?: string;
  createTime?: string;
}
interface Report {
  id: string;
  startTime: string;
  endTime: string;
  createTime?: string;
  downloadUrl: string;
}

const isReach = (id: string) => /reach/i.test(id);

/** Creates the daily reach jobs once. YouTube only produces reach files from the day a job exists. */
export async function setupReach(client: YouTubeClient) {
  const types = await client.reporting<{ reportTypes?: ReportType[] }>("/reportTypes", { pageSize: 100 });
  const reachTypes = (types.reportTypes ?? []).filter((t) => isReach(t.id) && !t.systemManaged);
  const jobs = await listJobs(client);
  const created: Job[] = [];
  for (const type of reachTypes) {
    if (jobs.some((j) => j.reportTypeId === type.id)) continue;
    const job = await client.reporting<Job>("/jobs", {}, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reportTypeId: type.id, name: `mcp-youtube ${type.id}` }),
    });
    created.push(job);
  }
  return {
    available_reach_types: reachTypes.map((t) => t.id),
    created: created.map((j) => ({ id: j.id, report_type: j.reportTypeId })),
    already_existing: jobs.filter((j) => isReach(j.reportTypeId)).map((j) => ({ id: j.id, report_type: j.reportTypeId, since: j.createTime })),
  };
}

async function listJobs(client: YouTubeClient): Promise<Job[]> {
  const res = await client.reporting<{ jobs?: Job[] }>("/jobs", { pageSize: 100 });
  return res.jobs ?? [];
}

async function listReports(client: YouTubeClient, jobId: string, startAtOrAfter?: string): Promise<Report[]> {
  const reports: Report[] = [];
  let pageToken: string | undefined;
  do {
    const res = await client.reporting<{ reports?: Report[]; nextPageToken?: string }>(`/jobs/${encodeURIComponent(jobId)}/reports`, {
      pageSize: 100,
      pageToken,
      startTimeAtOrAfter: startAtOrAfter ? `${startAtOrAfter}T00:00:00Z` : undefined,
    });
    reports.push(...(res.reports ?? []));
    pageToken = res.nextPageToken;
  } while (pageToken);
  return reports;
}

export interface ReachRow {
  date: string;
  video_id: string;
  impressions: number;
  ctr?: number;
}

export async function reachMetrics(
  client: YouTubeClient,
  cacheDir: string,
  options: { start?: string; end?: string; videoId?: string } = {},
) {
  const jobs = (await listJobs(client)).filter((j) => isReach(j.reportTypeId));
  if (!jobs.length) {
    return { status: "not_set_up", next_step: "Call reach_setup once. The first daily files appear about 2 days later." };
  }
  // Prefer the most detailed type that has files; rows are summed per day and video, so one type is enough.
  const perJob: { job: Job; reports: Report[] }[] = [];
  for (const job of jobs) perJob.push({ job, reports: await listReports(client, job.id, options.start) });
  const withFiles = perJob.filter((p) => p.reports.length);
  if (!withFiles.length) {
    return {
      status: "waiting_for_first_files",
      jobs: jobs.map((j) => ({ report_type: j.reportTypeId, since: j.createTime })),
      next_step: "YouTube has not produced any reach file yet. They usually start about 2 days after reach_setup.",
    };
  }
  const chosen = withFiles.sort((a, b) => b.reports.length - a.reports.length)[0]!;

  const rows: ReachRow[] = [];
  const columnsSeen = new Set<string>();
  // YouTube may reissue a day's file: keep only the newest file for each day.
  const newestPerDay = new Map<string, Report>();
  for (const r of chosen.reports) {
    const day = r.startTime.slice(0, 10);
    const prev = newestPerDay.get(day);
    if (!prev || (r.createTime ?? "") > (prev.createTime ?? "")) newestPerDay.set(day, r);
  }
  const dir = join(cacheDir, chosen.job.id);
  await mkdir(dir, { recursive: true });
  for (const [day, report] of [...newestPerDay].sort()) {
    if (options.end && day > options.end) continue;
    const file = join(dir, `${day}_${report.id}.csv`);
    let csv: string;
    try {
      csv = await readFile(file, "utf8");
    } catch {
      csv = await client.download(report.downloadUrl);
      await writeFile(file, csv, "utf8");
    }
    const table = parseCsv(csv);
    table.columns.forEach((c) => columnsSeen.add(c));
    rows.push(...aggregateReach(table, options.videoId));
  }

  const byVideo = new Map<string, { impressions: number; clicks: number; hasCtr: boolean; days: Set<string> }>();
  for (const r of rows) {
    const v = byVideo.get(r.video_id) ?? { impressions: 0, clicks: 0, hasCtr: false, days: new Set() };
    v.impressions += r.impressions;
    if (r.ctr !== undefined) {
      v.clicks += r.impressions * r.ctr;
      v.hasCtr = true;
    }
    v.days.add(r.date);
    byVideo.set(r.video_id, v);
  }
  return {
    status: "ok",
    report_type: chosen.job.reportTypeId,
    tracked_since: chosen.job.createTime,
    days: newestPerDay.size,
    videos: [...byVideo]
      .map(([video_id, v]) => ({
        video_id,
        impressions: Math.round(v.impressions),
        ctr: v.hasCtr && v.impressions ? round(v.clicks / v.impressions) : undefined,
        days: v.days.size,
      }))
      .sort((a, b) => b.impressions - a.impressions),
    daily: options.videoId ? rows.sort((a, b) => a.date.localeCompare(b.date)) : undefined,
    columns_seen: [...columnsSeen],
    note: "ctr is in the unit of the report file (check columns_seen and the YouTube Reporting API docs), averaged weighted by impressions. Days before the reach job existed are not available.",
  };
}

export function parseCsv(text: string): { columns: string[]; rows: string[][] } {
  const lines: string[][] = [];
  let field = "";
  let row: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((x) => x !== "")) lines.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x !== "")) lines.push(row);
  const [columns = [], ...rows] = lines;
  return { columns, rows };
}

/** Sums impressions per day and video; the CTR is averaged weighted by impressions. Column names are matched loosely. */
export function aggregateReach(table: { columns: string[]; rows: string[][] }, onlyVideo?: string): ReachRow[] {
  const col = (test: (name: string) => boolean) => table.columns.findIndex(test);
  const date = col((c) => c === "date");
  const video = col((c) => c === "video_id");
  const impressions = col((c) => /impressions$/.test(c) && !/ctr/.test(c));
  const ctr = col((c) => /impressions_ctr$|click_through_rate|_ctr$/.test(c));
  if (date < 0 || video < 0 || impressions < 0) return [];
  const acc = new Map<string, { date: string; video_id: string; impressions: number; clicks: number; hasCtr: boolean }>();
  for (const r of table.rows) {
    const videoId = r[video] ?? "";
    if (!videoId || (onlyVideo && videoId !== onlyVideo)) continue;
    const day = formatDay(r[date] ?? "");
    const imp = Number(r[impressions] ?? 0) || 0;
    const rate = ctr >= 0 ? Number(r[ctr]) : NaN;
    const key = `${day}|${videoId}`;
    const a = acc.get(key) ?? { date: day, video_id: videoId, impressions: 0, clicks: 0, hasCtr: false };
    a.impressions += imp;
    if (!Number.isNaN(rate)) {
      a.clicks += imp * rate;
      a.hasCtr = true;
    }
    acc.set(key, a);
  }
  return [...acc.values()].map((a) => ({
    date: a.date,
    video_id: a.video_id,
    impressions: a.impressions,
    ctr: a.hasCtr && a.impressions ? a.clicks / a.impressions : undefined,
  }));
}

/** Reports give dates as YYYYMMDD. */
function formatDay(raw: string): string {
  return /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : raw;
}

// ---------------------------------------------------------------- helpers

function num(value: string | undefined): number | undefined {
  return value === undefined ? undefined : Number(value);
}

function round(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
