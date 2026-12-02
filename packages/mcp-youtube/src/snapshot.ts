import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import {
  channelDaily,
  contentTypeSplit,
  listVideos,
  message,
  myChannel,
  reachMetrics,
  videoReport,
  type RetentionPoint,
} from "./channel.js";
import { dayBefore, daysAgo, type YouTubeClient } from "./youtube.js";

export const SNAPSHOT_FORMAT = "mcp-youtube.snapshot/1";

/** Keeps every 5% of the curve: enough to read the shape without 100 points per video. */
function sampleCurve(points: RetentionPoint[]): RetentionPoint[] {
  return points.filter((p) => Math.round(p.ratio * 100) % 5 === 0);
}

/**
 * Writes one JSON file with everything known about the channel today. Run it daily: the folder becomes the
 * channel's history, readable by any analysis tool without calling the APIs again.
 */
export async function takeSnapshot(
  client: YouTubeClient,
  options: { outputDir: string; cacheDir: string; maxVideos: number; dailyDays?: number },
) {
  if (!isAbsolute(options.outputDir)) throw new Error("output_dir must be an absolute path.");
  const takenAt = new Date();
  const errors: Record<string, string> = {};

  const channel = await myChannel(client);
  const videos = channel.uploads_playlist ? await listVideos(client, channel.uploads_playlist, options.maxVideos) : [];

  const reach = await reachMetrics(client, options.cacheDir).catch((e: unknown) => {
    errors.reach = message(e);
    return undefined;
  });
  const reachByVideo = new Map(
    reach && "videos" in reach && reach.videos ? reach.videos.map((v) => [v.video_id, v] as const) : [],
  );

  // The channel series starts at its first video (or the last `dailyDays` days): earlier days are all zero.
  const firstVideo = videos.map((v) => v.published_at).filter((d): d is string => !!d).sort()[0];
  const dailyStart = options.dailyDays
    ? daysAgo(options.dailyDays)
    : firstVideo
      ? dayBefore(firstVideo)
      : channel.published_at
        ? dayBefore(channel.published_at)
        : daysAgo(90);
  const daily = await channelDaily(client, dailyStart).catch((e: unknown) => {
    errors.channel_daily = message(e);
    return undefined;
  });
  const split = await contentTypeSplit(client).catch((e: unknown) => {
    errors.content_types = message(e);
    return undefined;
  });

  const perVideo = [];
  for (const v of videos) {
    const published = v.privacy === "public" || !v.privacy;
    const report = published
      ? await videoReport(client, v.id, { publishedAt: v.published_at, durationS: v.duration_s, daily: true })
      : undefined;
    perVideo.push({
      ...v,
      analytics: report && {
        metrics: report.metrics,
        traffic_sources: report.traffic_sources,
        retention: report.retention && {
          at_30s: report.retention.at_30s,
          at_60s: report.retention.at_60s,
          curve: sampleCurve(report.retention.points),
        },
        daily: report.daily,
        errors: report.errors,
      },
      reach: reachByVideo.get(v.id),
    });
  }

  const snapshot = {
    format: SNAPSHOT_FORMAT,
    taken_at: takenAt.toISOString(),
    notes: [
      "Analytics data usually lags 2 to 3 days behind.",
      "retention.at_30s is the share of viewers still watching at 30 s (1.0 = everyone who started).",
      "likely_short is a guess from duration; content_types gives the real split.",
    ],
    channel,
    content_types: split,
    channel_daily: daily,
    reach_status: reach ? { status: reach.status, report_type: "report_type" in reach ? reach.report_type : undefined, days: "days" in reach ? reach.days : undefined } : undefined,
    videos: perVideo,
    errors: Object.keys(errors).length ? errors : undefined,
  };

  await mkdir(options.outputDir, { recursive: true });
  const stamp = takenAt.toISOString().slice(0, 16).replace(":", "");
  const file = join(options.outputDir, `${stamp}Z.json`);
  await writeFile(file, JSON.stringify(snapshot, null, 1), "utf8");
  return {
    file,
    channel: channel.title,
    videos: perVideo.length,
    with_analytics: perVideo.filter((v) => v.analytics?.metrics && Object.keys(v.analytics.metrics).length).length,
    reach: snapshot.reach_status,
    errors: snapshot.errors,
  };
}
