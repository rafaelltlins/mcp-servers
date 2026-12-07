import { createRequire } from "node:module";
import { join } from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { commentThreads, LIFETIME_START, listVideos, message, myChannel, myChannels, reachMetrics, setupReach, videoDetails, videoReport } from "./channel.js";
import { addToPlaylist, downloadCaption, listCaptions, myPlaylists, playlistEntries, savePlaylist, updateLocalizations, updateVideo, uploadCaption } from "./edit.js";
import { canEdit, OAuthManager, type OAuthOptions } from "./oauth.js";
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
const EDIT = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
const dryRunArg = z.boolean().default(false).describe("Only show what would change; nothing is sent to YouTube.");
const languageArg = z
  .string()
  .regex(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/, "Use a BCP-47 code such as 'pt-BR' or 'en'");

export function createServer(options: ServerOptions): McpServer {
  const server = new McpServer({ name: "mcp-youtube", title: "YouTube (unofficial)", version, websiteUrl: WEBSITE_URL });
  const store = new ProfileStore(options.home);
  const oauth = new OAuthManager(store, options);
  const cacheDir = (profile: string) => join(options.home, "cache", profile, "reach");

  async function client(profile: string): Promise<YouTubeClient> {
    return new YouTubeClient(oauth, await store.require(assertProfileName(profile)), options.apis);
  }

  /** A client for changes: refuses profiles that were authorized read-only. */
  async function editor(profile: string): Promise<YouTubeClient> {
    const stored = await store.require(assertProfileName(profile));
    if (!canEdit(stored.scopes)) {
      throw new Error(
        `Profile '${profile}' was authorized read-only. To change videos, captions or playlists, call auth_start with access 'edit' ` +
          "(the Google Cloud consent screen must list the youtube.force-ssl scope: GOOGLE_CLOUD.md, part 9).",
      );
    }
    return new YouTubeClient(oauth, stored, options.apis);
  }

  // ------------------------------------------------------------ authorization

  server.registerTool(
    "auth_start",
    {
      title: "Authorize a channel",
      description:
        "Opens Google's sign-in in the browser so the user can authorize access to one channel, saved under a profile name. " +
        "access 'read' (default) only reads; 'edit' also lets the edit tools change video details, captions and playlists (never upload or delete videos). " +
        "The user picks the Google account and, if it has several, the channel or brand account. Waits up to wait_seconds; " +
        "if still pending, call auth_status later (the sign-in stays open for 10 minutes). Re-running it replaces the profile's authorization.",
      inputSchema: {
        profile: profileArg,
        access: z.enum(["read", "edit"]).default("read").describe("'edit' adds the scope the edit tools need."),
        wait_seconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).default(45),
      },
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: true },
    },
    guarded(async ({ profile, access, wait_seconds }) => {
      assertProfileName(profile);
      const { url, done } = await oauth.start(profile, async (tokens) => {
        oauth.rememberAccessToken(profile, tokens.accessToken, tokens.expiresIn);
        const draft = {
          profile,
          refresh_token: tokens.refreshToken,
          scopes: tokens.scopes,
          access: canEdit(tokens.scopes) ? ("edit" as const) : ("read" as const),
          account_email: tokens.email,
          authorized_at: new Date().toISOString(),
        };
        const channel = await myChannel(new YouTubeClient(oauth, draft, options.apis)).catch(() => undefined);
        const stored = { ...draft, channel: channel && { id: channel.id, title: channel.title, handle: channel.handle } };
        await store.save(stored);
        return stored;
      }, access);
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
      if (access === "edit" && result.stored?.access !== "edit") {
        return ok(
          {
            status: "authorized_read_only",
            profile: publicProfile(result.stored!),
            error:
              "Google did not grant the edit scope. Add https://www.googleapis.com/auth/youtube.force-ssl to the OAuth consent screen (Data access), " +
              "then run auth_start again with access 'edit' and keep every box checked on the consent page.",
          },
          true,
        );
      }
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

  // ------------------------------------------------------------ changes (need a profile authorized with access "edit")

  server.registerTool(
    "video_update",
    {
      title: "Update a video's details",
      description:
        "Changes the title, description, tags, category, languages, privacy, schedule or declarations (altered/synthetic content, made for kids, paid promotion) of one of the channel's videos (scheduled and private ones too); fields left out stay as they are. " +
        "publish_at schedules a private video: YouTube makes it public at that time (it cannot be set on a video that is already public). " +
        "Common categories: 1 Film & Animation, 10 Music, 20 Gaming, 22 People & Blogs, 23 Comedy, 24 Entertainment, 25 News & Politics, 26 Howto & Style, " +
        "27 Education, 28 Science & Technology, 29 Nonprofits & Activism. Answers with each field before and after. 50 quota units. Needs access 'edit'.",
      inputSchema: {
        profile: profileArg,
        video_id: z.string().min(1),
        title: z.string().min(1).max(100).optional(),
        description: z.string().max(5000).optional(),
        tags: z.array(z.string().min(1)).optional().describe("Replaces all tags."),
        category_id: z.string().regex(/^\d+$/).optional(),
        default_language: languageArg.optional().describe("Language of the title and description, e.g. 'pt-BR'."),
        default_audio_language: languageArg.optional().describe("Language spoken in the video, e.g. 'pt-BR'."),
        privacy: z.enum(["public", "unlisted", "private"]).optional().describe("Making it public or unlisted now drops a schedule."),
        publish_at: z.string().min(1).optional().describe("ISO 8601 with time zone, e.g. '2026-12-13T09:00:00-03:00'. Keeps the video private until then."),
        ai_altered: z.boolean().optional().describe("Altered or synthetic content declaration (realistic people, events or places made or changed with AI): true = yes, false = no."),
        made_for_kids: z.boolean().optional().describe("Made for kids declaration."),
        paid_promotion: z.boolean().optional().describe("Paid promotion declaration (product placement, sponsorship, endorsement)."),
        dry_run: dryRunArg,
      },
      annotations: EDIT,
    },
    guarded(async ({ profile, video_id, title, description, tags, category_id, default_language, default_audio_language, privacy, publish_at, ai_altered, made_for_kids, paid_promotion, dry_run }) =>
      ok(
        await updateVideo(
          await editor(profile),
          video_id,
          {
            title,
            description,
            tags,
            categoryId: category_id,
            defaultLanguage: default_language,
            defaultAudioLanguage: default_audio_language,
            privacyStatus: privacy,
            publishAt: publish_at,
            containsSyntheticMedia: ai_altered,
            selfDeclaredMadeForKids: made_for_kids,
            hasPaidProductPlacement: paid_promotion,
          },
          dry_run,
        ),
      ),
    ),
  );

  server.registerTool(
    "video_localizations",
    {
      title: "Translate a video's title and description",
      description:
        "Adds or changes the title and description of one of the channel's videos in other languages (what viewers see when their YouTube is set to that language). " +
        "Languages not named keep what they have; remove takes languages out. Give the text directly or as absolute paths to UTF-8 text files (title_file, description_file). " +
        "The video's default language must be set (see video_update) and cannot be one of them. Answers with each language before and after. 51 quota units. Needs access 'edit'.",
      inputSchema: {
        profile: profileArg,
        video_id: z.string().min(1),
        localizations: z
          .record(
            languageArg,
            z.object({
              title: z.string().min(1).max(100).optional(),
              description: z.string().max(5000).optional(),
              title_file: z.string().min(1).optional(),
              description_file: z.string().min(1).optional(),
            }),
          )
          .default({})
          .describe("Language code (e.g. 'es', 'en') to its title and description."),
        remove: z.array(languageArg).default([]).describe("Languages to take out."),
        dry_run: dryRunArg,
      },
      annotations: EDIT,
    },
    guarded(async ({ profile, video_id, localizations, remove, dry_run }) =>
      ok(await updateLocalizations(await editor(profile), video_id, localizations, remove, dry_run)),
    ),
  );

  server.registerTool(
    "captions_list",
    {
      title: "Caption tracks of a video",
      description: "The caption tracks of one of the channel's videos: language, name, kind (standard = sent by the owner, asr = automatic). 50 quota units. Needs access 'edit' (Google requires it to list captions).",
      inputSchema: { profile: profileArg, video_id: z.string().min(1) },
      annotations: READ,
    },
    guarded(async ({ profile, video_id }) => ok({ video_id, tracks: await listCaptions(await editor(profile), video_id) })),
  );

  server.registerTool(
    "caption_download",
    {
      title: "Save a caption track to a file",
      description:
        "Saves one caption track of the channel's video (caption_id from captions_list; YouTube's automatic track included) to a file on this computer. " +
        "200 quota units. Needs access 'edit'.",
      inputSchema: {
        profile: profileArg,
        caption_id: z.string().min(1),
        format: z.enum(["srt", "vtt", "sbv"]).default("srt"),
        output: z.string().min(1).describe("Absolute path of the file to write."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    guarded(async ({ profile, caption_id, format, output }) => ok(await downloadCaption(await editor(profile), { captionId: caption_id, format, output }))),
  );

  server.registerTool(
    "caption_upload",
    {
      title: "Send a caption file",
      description:
        "Sends an .srt or .vtt file on this computer as a published caption track of one of the channel's videos. If a track the owner sent already exists " +
        "in that language (and name), it is only replaced with replace: true. YouTube's automatic track is never touched. 400 quota units (+50 to replace). Needs access 'edit'.",
      inputSchema: {
        profile: profileArg,
        video_id: z.string().min(1),
        file: z.string().min(1).describe("Absolute path of the .srt or .vtt file."),
        language: languageArg.describe("Language of the captions, e.g. 'pt-BR'."),
        name: z.string().max(150).default("").describe("Track name shown to viewers; empty shows only the language."),
        replace: z.boolean().default(false),
        dry_run: dryRunArg,
      },
      annotations: { ...EDIT, destructiveHint: true },
    },
    guarded(async ({ profile, video_id, file, language, name, replace, dry_run }) =>
      ok(await uploadCaption(await editor(profile), { videoId: video_id, file, language, name, replace, dryRun: dry_run })),
    ),
  );

  server.registerTool(
    "playlists",
    {
      title: "Playlists",
      description: "The channel's playlists (title, privacy, number of videos), or, with playlist_id, the videos of one playlist in order. 1 quota unit per 50.",
      inputSchema: { profile: profileArg, playlist_id: z.string().min(1).optional() },
      annotations: READ,
    },
    guarded(async ({ profile, playlist_id }) => {
      const yt = await client(profile);
      return ok(playlist_id ? { playlist_id, videos: await playlistEntries(yt, playlist_id) } : { playlists: await myPlaylists(yt) });
    }),
  );

  server.registerTool(
    "playlist_save",
    {
      title: "Create or change a playlist",
      description:
        "Without playlist_id, creates a playlist (refused if the channel already has one with the same title); with it, replaces that playlist's title, description and privacy. " +
        "50 quota units. Needs access 'edit'.",
      inputSchema: {
        profile: profileArg,
        playlist_id: z.string().min(1).optional(),
        title: z.string().min(1).max(150),
        description: z.string().max(5000).optional(),
        privacy: z.enum(["public", "unlisted", "private"]).default("public"),
        default_language: languageArg.optional(),
        dry_run: dryRunArg,
      },
      annotations: EDIT,
    },
    guarded(async ({ profile, playlist_id, title, description, privacy, default_language, dry_run }) =>
      ok(await savePlaylist(await editor(profile), { playlistId: playlist_id, title, description, privacy, language: default_language, dryRun: dry_run })),
    ),
  );

  server.registerTool(
    "playlist_add",
    {
      title: "Add videos to a playlist",
      description:
        "Adds videos to a playlist in the given order, at the end or from position (0 = first). Videos already in it are skipped. Scheduled and private videos can be added; " +
        "viewers only see them once public. 50 quota units per video. Needs access 'edit'.",
      inputSchema: {
        profile: profileArg,
        playlist_id: z.string().min(1),
        video_ids: z.array(z.string().min(1)).min(1).max(50),
        position: z.number().int().min(0).optional(),
        dry_run: dryRunArg,
      },
      annotations: EDIT,
    },
    guarded(async ({ profile, playlist_id, video_ids, position, dry_run }) =>
      ok(await addToPlaylist(await editor(profile), { playlistId: playlist_id, videoIds: video_ids, position, dryRun: dry_run })),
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
