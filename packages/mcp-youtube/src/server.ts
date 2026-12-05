import { createRequire } from "node:module";
import { join } from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { commentThreads, LIFETIME_START, listVideos, message, myChannel, myChannels, reachMetrics, setupReach, videoDetails, videoReport } from "./channel.js";
import { OAuthManager, type OAuthOptions } from "./oauth.js";
import { assertProfileName, ProfileStore, publicProfile } from "./profiles.js";
import { takeSnapshot } from "./snapshot.js";
import { rowsToObjects, today, YouTubeClient, type AnalyticsResponse, type ApiEndpoints } from "./youtube.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const WEBSITE_URL = "https://github.com/rafaelltlins/mcp-servers/tree/main/packages/mcp-youtube";
// Many MCP clients cancel a tool call after 60 seconds, so waiting stops before that.
const MAX_WAIT_SECONDS = 50;

export interface ServerOptions extends OAuthOptions {
  /** Folder for profiles and cached report files. */
  home: string;
  apis?: ApiEndpoints;
  /** API key for public Data API reads that the read-only sign-in cannot do (comments). */
  apiKey?: string;
}

const profileArg = z
  .string()
  .min(1)
  .max(63)
  .describe("Name of an authorized profile (one Google account + channel), e.g. 'my-channel'. See auth_status.");
const dateArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

function ok(data: unknown, isError = false): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], ...(isError ? { isError } : {}) };
}

function guarded<Args>(handler: (args: Args) => Promise<CallToolResult>) {
  return async (args: Args): Promise<CallToolResult> => {
    try {
      return await handler(args);
    } catch (error) {
      return ok({ error: message(error) }, true);
    }
  };
}

const READ = { readOnlyHint: true, openWorldHint: true } as const;

export function createServer(options: ServerOptions): McpServer {
  const server = new McpServer({ name: "mcp-youtube", title: "YouTube (unofficial)", version, websiteUrl: WEBSITE_URL });
  const store = new ProfileStore(options.home);
  const oauth = new OAuthManager(store, options);
  const cacheDir = (profile: string) => join(options.home, "cache", profile, "reach");

  async function client(profile: string): Promise<YouTubeClient> {
    return new YouTubeClient(oauth, await store.require(assertProfileName(profile)), options.apis);
  }

  // ------------------------------------------------------------ authorization

  server.registerTool(
    "auth_start",
    {
      title: "Authorize a channel",
      description:
        "Opens Google's sign-in in the browser so the user can authorize READ-ONLY access to one channel, saved under a profile name. " +
        "The user picks the Google account and, if it has several, the channel or brand account. Waits up to wait_seconds; " +
        "if still pending, call auth_status later (the sign-in stays open for 10 minutes). Re-running it replaces the profile's authorization.",
      inputSchema: {
        profile: profileArg,
        wait_seconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).default(45),
      },
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: true },
    },
    guarded(async ({ profile, wait_seconds }) => {
      assertProfileName(profile);
      const { url, done } = await oauth.start(profile, async (tokens) => {
        oauth.rememberAccessToken(profile, tokens.accessToken, tokens.expiresIn);
        const draft = {
          profile,
          refresh_token: tokens.refreshToken,
          scopes: tokens.scopes,
          access: "read" as const,
          account_email: tokens.email,
          authorized_at: new Date().toISOString(),
        };
        const channel = await myChannel(new YouTubeClient(oauth, draft, options.apis)).catch(() => undefined);
        const stored = { ...draft, channel: channel && { id: channel.id, title: channel.title, handle: channel.handle } };
        await store.save(stored);
        return stored;
      });
      const result = await Promise.race([
        done,
        new Promise<undefined>((r) => setTimeout(() => r(undefined), wait_seconds * 1000).unref()),
      ]);
      if (!result) {
        return ok({
          status: "pending",
          profile,
          sign_in_url: url,
          next_step: "Ask the user to finish the sign-in in the browser (open sign_in_url if no tab opened), then call auth_status.",
        });
      }
      if (result.status === "failed") return ok(result, true);
      return ok({
        status: "authorized",
        profile: publicProfile(result.stored!),
        next_step: result.stored?.channel
          ? "Confirm with the user that this is the expected channel, then call reach_setup."
          : "This account has no channel. Run auth_start again and pick the account or brand account that owns the channel.",
      });
    }),
  );

  server.registerTool(
    "auth_status",
    {
      title: "Authorized channels",
      description: "Lists the authorized profiles (account, channel, scopes) and a sign-in still waiting for the browser. Never shows tokens.",
      inputSchema: { profile: profileArg.optional().describe("Only this profile.") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(async ({ profile }) => {
      const profiles = profile ? [await store.get(assertProfileName(profile))].filter((p) => !!p) : await store.list();
      const flow = profile ? oauth.pending(profile) : undefined;
      return ok({
        profiles: profiles.map(publicProfile),
        pending: flow ? [{ profile: flow.profile, sign_in_url: flow.url }] : [],
        profiles_folder: store.dir,
        ...(profile && !profiles.length && !flow ? { note: `Profile '${profile}' is not authorized. Call auth_start.` } : {}),
      });
    }),
  );

  server.registerTool(
    "auth_remove",
    {
      title: "Forget a channel",
      description:
        "Deletes the saved authorization of a profile on this computer. It does not revoke it at Google: to do that, remove the app at https://myaccount.google.com/permissions.",
      inputSchema: { profile: profileArg },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guarded(async ({ profile }) => {
      assertProfileName(profile);
      oauth.forget(profile);
      return ok({ profile, removed: await store.remove(profile) });
    }),
  );

  // ------------------------------------------------------------ channel and videos (Data API)

  server.registerTool(
    "channel_overview",
    {
      title: "Channel overview",
      description: "The authorized channel: id, handle, creation date, subscribers, total views and videos. Free (1 quota unit).",
      inputSchema: { profile: profileArg },
      annotations: READ,
    },
    guarded(async ({ profile }) => ok({ channels: await myChannels(await client(profile)) })),
  );

  server.registerTool(
    "list_videos",
    {
      title: "List videos",
      description:
        "The channel's uploads, newest first, with publish date, privacy, duration, views, likes and comments. Includes private and scheduled videos. likely_short is a guess from duration.",
      inputSchema: { profile: profileArg, max_results: z.number().int().min(1).max(500).default(50) },
      annotations: READ,
    },
    guarded(async ({ profile, max_results }) => {
      const yt = await client(profile);
      const channel = await myChannel(yt);
      if (!channel.uploads_playlist) return ok({ videos: [] });
      return ok({ channel: channel.title, videos: await listVideos(yt, channel.uploads_playlist, max_results) });
    }),
  );

  server.registerTool(
    "video_details",
    {
      title: "Video details",
      description: "Title, description, tags, category, duration and public counters of up to 50 videos (any public video, not only the channel's).",
      inputSchema: { profile: profileArg, video_ids: z.array(z.string().min(1)).min(1).max(50) },
      annotations: READ,
    },
    guarded(async ({ profile, video_ids }) => ok({ videos: await videoDetails(await client(profile), video_ids, true) })),
  );

  server.registerTool(
    "comments",
    {
      title: "Comments",
      description:
        "Public comments of one video, or of every video of the channel, with their replies (up to 5 each), newest activity first. " +
        "Each thread says whether the channel owner wrote it or answered it (answered_by_owner), so you can list what still needs a reply. " +
        "Comments held for review in YouTube Studio are not returned. Free (1 quota unit per 100 threads).",
      inputSchema: {
        profile: profileArg,
        video_id: z.string().min(1).optional().describe("Only this video. Default: every video of the channel."),
        since: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/, "Use YYYY-MM-DD or an ISO timestamp")
          .optional()
          .describe("Only threads with a comment or reply at or after this date or ISO timestamp (UTC)."),
        unanswered_only: z.boolean().default(false).describe("Only threads the owner neither wrote nor answered."),
        max_results: z.number().int().min(1).max(100).default(50),
      },
      annotations: READ,
    },
    guarded(async ({ profile, video_id, since, unanswered_only, max_results }) => {
      if (!options.apiKey) {
        return ok(
          {
            error:
              "Reading comments needs YOUTUBE_API_KEY: an API key of the same Google Cloud project, restricted to the YouTube Data API v3. " +
              "Google only lets a sign-in list comments with a scope that can also manage them, and this server stays read-only. " +
              "Setup: GOOGLE_CLOUD.md, part 8.",
          },
          true,
        );
      }
      const yt = await client(profile);
      const channel = await myChannel(yt);
      const threads = await commentThreads(yt, channel.id, options.apiKey, { videoId: video_id, since, max: unanswered_only ? 100 : max_results });
      const shown = (unanswered_only ? threads.filter((t) => !t.answered_by_owner) : threads).slice(0, max_results);
      return ok({
        channel: channel.title,
        threads: shown,
        unanswered: threads.filter((t) => !t.answered_by_owner).length,
        reply_in_studio: `https://studio.youtube.com/channel/${channel.id}/comments/inbox`,
      });
    }),
  );

  // ------------------------------------------------------------ analytics (Analytics API)

  server.registerTool(
    "video_report",
    {
      title: "Video report",
      description:
        "Owner analytics of one video: views, watch time, average view duration and percentage, likes, comments, shares, subscribers; " +
        "traffic sources; retention curve with the share still watching at 30 s and 60 s; optional daily series. Data lags 2 to 3 days.",
      inputSchema: {
        profile: profileArg,
        video_id: z.string().min(1),
        start_date: dateArg.optional().describe("Default: the day the video was published."),
        end_date: dateArg.optional().describe("Default: today."),
        daily: z.boolean().default(false),
      },
      annotations: READ,
    },
    guarded(async ({ profile, video_id, start_date, end_date, daily }) => {
      const yt = await client(profile);
      const [details] = await videoDetails(yt, [video_id]);
      const report = await videoReport(yt, video_id, {
        start: start_date,
        end: end_date,
        publishedAt: details?.published_at,
        durationS: details?.duration_s,
        daily,
      });
      return ok({ video: details, ...report }, !!report.errors && !report.metrics);
    }),
  );

  server.registerTool(
    "analytics_query",
    {
      title: "Analytics query",
      description:
        "Any YouTube Analytics API v2 report for the channel (ids=channel==MINE), for what the other tools do not cover. " +
        "Metrics and dimensions: https://developers.google.com/youtube/analytics/metrics and /dimensions. Example: metrics 'views,averageViewPercentage', dimensions 'day'.",
      inputSchema: {
        profile: profileArg,
        metrics: z.string().min(1).describe("Comma-separated, e.g. 'views,estimatedMinutesWatched'."),
        start_date: dateArg.default(LIFETIME_START),
        end_date: dateArg.optional().describe("Default: today."),
        dimensions: z.string().optional(),
        filters: z.string().optional().describe("e.g. 'video==VIDEO_ID' or 'country==BR'."),
        sort: z.string().optional(),
        max_results: z.number().int().min(1).max(500).optional(),
      },
      annotations: READ,
    },
    guarded(async ({ profile, metrics, start_date, end_date, dimensions, filters, sort, max_results }) => {
      const res = await (await client(profile)).analytics<AnalyticsResponse>({
        startDate: start_date,
        endDate: end_date ?? today(),
        metrics,
        dimensions,
        filters,
        sort,
        maxResults: max_results,
      });
      return ok({ rows: rowsToObjects(res) });
    }),
  );

  // ------------------------------------------------------------ impressions and CTR (Reporting API)

  server.registerTool(
    "reach_setup",
    {
      title: "Start collecting impressions and CTR",
      description:
        "Creates, once, the daily YouTube Reporting jobs for thumbnail reach (impressions and CTR). YouTube only produces these files from the day the job exists, " +
        "so run it as soon as a channel is authorized. Safe to repeat: existing jobs are kept. Changes the channel's reporting settings, nothing visible.",
      inputSchema: { profile: profileArg },
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: true },
    },
    guarded(async ({ profile }) => ok(await setupReach(await client(profile)))),
  );

  server.registerTool(
    "reach_metrics",
    {
      title: "Impressions and CTR",
      description:
        "Thumbnail impressions and click-through rate per video, summed from the daily reach files (downloaded once and cached locally). " +
        "Tells you if reach_setup is missing or the first files are not ready yet.",
      inputSchema: {
        profile: profileArg,
        video_id: z.string().optional().describe("Also return this video's daily series."),
        start_date: dateArg.optional(),
        end_date: dateArg.optional(),
      },
      annotations: READ,
    },
    guarded(async ({ profile, video_id, start_date, end_date }) =>
      ok(await reachMetrics(await client(profile), cacheDir(profile), { videoId: video_id, start: start_date, end: end_date })),
    ),
  );

  // ------------------------------------------------------------ history

  server.registerTool(
    "snapshot",
    {
      title: "Save a channel snapshot",
      description:
        "Saves one JSON file in output_dir with the channel, every video's counters, analytics, traffic sources, retention (curve every 5% and at 30/60 s), " +
        "daily series and reach. Run it once a day to build the channel's history for analysis. Returns the file path, not the content. " +
        "Uses several API calls per video (free, within the daily quota).",
      inputSchema: {
        profile: profileArg,
        output_dir: z.string().min(1).describe("Absolute folder for the snapshot files, usually inside the channel's own folder."),
        max_videos: z.number().int().min(1).max(500).default(200),
        daily_days: z
          .number()
          .int()
          .min(7)
          .max(3650)
          .optional()
          .describe("Days of the channel-wide daily series. Default: from the channel's first video. Each video's series always starts at its publication."),
      },
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: true },
    },
    guarded(async ({ profile, output_dir, max_videos, daily_days }) =>
      ok(await takeSnapshot(await client(profile), { outputDir: output_dir, cacheDir: cacheDir(profile), maxVideos: max_videos, dailyDays: daily_days })),
    ),
  );

  return server;
}
