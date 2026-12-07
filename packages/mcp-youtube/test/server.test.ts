import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { aggregateReach, parseCsv, retentionAt } from "../src/channel.js";
import { emailFromIdToken } from "../src/oauth.js";
import { createServer } from "../src/server.js";

const CHANNEL = {
  id: "UC123",
  snippet: { title: "Test Channel", customUrl: "@test", publishedAt: "2026-09-01T00:00:00Z" },
  statistics: { viewCount: "1000", subscriberCount: "50", videoCount: "2" },
  contentDetails: { relatedPlaylists: { uploads: "UU123" } },
};
const VIDEOS: Record<string, unknown> = {
  vidLong: {
    id: "vidLong",
    snippet: { title: "Long video", publishedAt: "2026-10-01T00:00:00Z", tags: ["a"], categoryId: "22", description: "Desc" },
    contentDetails: { duration: "PT10M" },
    statistics: { viewCount: "900", likeCount: "40", commentCount: "5" },
    status: { privacyStatus: "public" },
  },
  vidPriv: {
    id: "vidPriv",
    snippet: { title: "Private", categoryId: "22" },
    status: { privacyStatus: "private", embeddable: true, license: "youtube", selfDeclaredMadeForKids: false, containsSyntheticMedia: false },
  },
  vidLoc: {
    id: "vidLoc",
    snippet: { title: "Título", categoryId: "27", defaultLanguage: "pt-BR" },
    localizations: { en: { title: "Old title", description: "Old" } },
  },
  vidShort: {
    id: "vidShort",
    snippet: { title: "Short", publishedAt: "2026-10-05T00:00:00Z" },
    contentDetails: { duration: "PT45S" },
    statistics: { viewCount: "100" },
    status: { privacyStatus: "public" },
  },
};
const ID_TOKEN = `x.${Buffer.from(JSON.stringify({ email: "owner@example.com" })).toString("base64url")}.y`;

const analyticsCalls: URLSearchParams[] = [];

function analyticsAnswer(params: URLSearchParams) {
  analyticsCalls.push(params);
  const dims = params.get("dimensions");
  if (dims === "elapsedVideoTimeRatio") {
    return {
      columnHeaders: [{ name: "elapsedVideoTimeRatio" }, { name: "audienceWatchRatio" }, { name: "relativeRetentionPerformance" }],
      rows: [
        [0.0, 1.0, 0.5],
        [0.05, 0.6, 0.5],
        [0.1, 0.5, 0.5],
        [1.0, 0.2, 0.5],
      ],
    };
  }
  if (dims === "insightTrafficSourceType") {
    return {
      columnHeaders: [{ name: "insightTrafficSourceType" }, { name: "views" }, { name: "estimatedMinutesWatched" }],
      rows: [
        ["SUBSCRIBER", 10, 30],
        ["YT_SEARCH", 5, 12],
      ],
    };
  }
  if (dims === "day") {
    return {
      columnHeaders: [{ name: "day" }, { name: "views" }],
      rows: [
        ["2026-10-01", 3],
        ["2026-10-02", 4],
      ],
    };
  }
  if (dims === "creatorContentType") {
    return {
      columnHeaders: [{ name: "creatorContentType" }, { name: "views" }],
      rows: [
        ["videoOnDemand", 900],
        ["shorts", 100],
      ],
    };
  }
  return {
    columnHeaders: params.get("metrics")!.split(",").map((name) => ({ name })),
    rows: [params.get("metrics")!.split(",").map((_, i) => i + 1)],
  };
}

const comment = (id: string, author: string, channelId: string, text: string, publishedAt: string) => ({
  id,
  snippet: { videoId: "vidLong", textDisplay: text, authorDisplayName: author, authorChannelId: { value: channelId }, likeCount: 0, publishedAt, updatedAt: publishedAt },
});
const COMMENT_THREADS = [
  {
    id: "t-new",
    snippet: { videoId: "vidLong", totalReplyCount: 0, topLevelComment: comment("c-new", "Viewer B", "UCviewerB", "Amém!", "2026-12-04T10:00:00Z") },
  },
  {
    id: "t-answered",
    snippet: { videoId: "vidLong", totalReplyCount: 1, topLevelComment: comment("c-old", "Viewer A", "UCviewerA", "Lindo vídeo", "2026-12-01T10:00:00Z") },
    replies: { comments: [comment("r-owner", "Test Channel", "UC123", "Obrigado!", "2026-12-02T10:00:00Z")] },
  },
];
const commentQueries: URLSearchParams[] = [];
const FORCE_SSL = "https://www.googleapis.com/auth/youtube.force-ssl";

const REACH_CSV = [
  "date,channel_id,video_id,traffic_source_type,video_thumbnail_impressions,video_thumbnail_impressions_ctr",
  "20261020,UC123,vidLong,1,800,0.05",
  "20261020,UC123,vidLong,3,200,0.10",
  "20261020,UC123,vidShort,1,100,0.02",
].join("\n");

describe("mcp-youtube", () => {
  let google: Server;
  let base: string;
  let home: string;
  let mcp: Client;
  let opened: string[];
  let tokenRequests: URLSearchParams[];
  let createdJobs: string[];
  let downloads: number;
  let refreshFails: boolean;
  let writes: { method: string; path: string; query: URLSearchParams; body: string }[];
  let captions: { id: string; snippet: Record<string, unknown> }[];
  let playlists: { id: string; snippet: Record<string, unknown>; status: Record<string, unknown> }[];
  let playlistItems: Record<string, string[]>;

  const connect = async (credentials = true, apiKey = "api-key") => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createServer({
      home,
      clientId: credentials ? "client-id" : undefined,
      clientSecret: credentials ? "client-secret" : undefined,
      apiKey,
      endpoints: { authUrl: `${base}/auth`, tokenUrl: `${base}/token` },
      apis: { data: `${base}/data`, analytics: `${base}/analytics`, reporting: `${base}/reporting`, upload: `${base}/upload` },
      openUrl: (url) => {
        opened.push(url);
      },
    }).connect(serverTransport);
    mcp = new Client({ name: "test", version: "1.0.0" });
    await mcp.connect(clientTransport);
  };

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { data: JSON.parse(result.content[0]!.text), isError: result.isError === true };
  };

  /** Runs auth_start and plays the browser: follows the redirect back with a code. */
  const authorize = async (profile = "my-channel", access?: "read" | "edit", grantEdit = true) => {
    const before = opened.length;
    const pending = call("auth_start", { profile, wait_seconds: 5, ...(access ? { access } : {}) });
    while (opened.length === before) await new Promise((r) => setTimeout(r, 5));
    const consent = new URL(opened.at(-1)!);
    const back = new URL(consent.searchParams.get("redirect_uri")!);
    const askedEdit = consent.searchParams.get("scope")!.split(" ").includes(FORCE_SSL);
    back.searchParams.set("code", askedEdit && grantEdit ? "auth-code-edit" : "auth-code");
    back.searchParams.set("state", consent.searchParams.get("state")!);
    const page = await fetch(back);
    expect(page.status).toBe(200);
    return pending;
  };

  beforeEach(async () => {
    opened = [];
    tokenRequests = [];
    createdJobs = [];
    downloads = 0;
    refreshFails = false;
    writes = [];
    captions = [{ id: "asr-1", snippet: { language: "pt", name: "", trackKind: "asr" } }];
    playlists = [];
    playlistItems = {};
    home = await mkdtemp(join(tmpdir(), "mcp-youtube-"));
    google = createHttpServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks).toString();
      const url = new URL(req.url!, base);
      const json = (status: number, data: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (url.pathname === "/token") {
        const form = new URLSearchParams(body);
        tokenRequests.push(form);
        if (form.get("grant_type") === "refresh_token" && refreshFails) return json(400, { error: "invalid_grant" });
        return json(200, {
          access_token: "access-1",
          expires_in: 3600,
          refresh_token: form.get("grant_type") === "authorization_code" ? "refresh-1" : undefined,
          scope:
            "openid email https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly" +
            (form.get("code") === "auth-code-edit" ? ` ${FORCE_SSL}` : ""),
          id_token: ID_TOKEN,
        });
      }
      if (url.pathname === "/data/commentThreads") {
        commentQueries.push(url.searchParams);
        if (req.headers.authorization) return json(403, { error: { message: "insufficient scopes" } });
        if (url.searchParams.get("key") !== "api-key") return json(400, { error: { message: "bad key" } });
        return json(200, { items: COMMENT_THREADS });
      }
      if (req.headers.authorization !== "Bearer access-1") return json(401, { error: { message: "no auth" } });
      if (url.pathname === "/data/channels") return json(200, { items: [CHANNEL] });
      if (req.method !== "GET") writes.push({ method: req.method!, path: url.pathname, query: url.searchParams, body });
      if (url.pathname === "/data/videos" && req.method === "PUT") return json(200, JSON.parse(body));
      if (url.pathname === "/data/captions" && req.method === "DELETE") {
        captions = captions.filter((c) => c.id !== url.searchParams.get("id"));
        res.writeHead(204);
        return res.end();
      }
      if (url.pathname === "/data/captions") return json(200, { items: captions });
      if (url.pathname === "/data/captions/asr-1") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        return res.end(`1
00:00:00,000 --> 00:00:01,000
auto ${url.searchParams.get("tfmt")}
`);
      }
      if (url.pathname === "/upload/captions" && req.method === "POST") {
        if (url.searchParams.get("uploadType") !== "multipart") return json(400, { error: { message: "not multipart" } });
        const meta = JSON.parse(body.split("\r\n\r\n")[1]!.split("\r\n")[0]!);
        const created = { id: `cap-${captions.length + 1}`, snippet: { ...meta.snippet, trackKind: "standard" } };
        captions.push(created);
        return json(200, created);
      }
      if (url.pathname === "/data/playlists" && req.method === "POST") {
        const created = { id: `PL${playlists.length + 1}`, ...JSON.parse(body) };
        playlists.push(created);
        return json(200, created);
      }
      if (url.pathname === "/data/playlists" && req.method === "PUT") {
        const changed = JSON.parse(body);
        playlists = playlists.map((p) => (p.id === changed.id ? changed : p));
        return json(200, changed);
      }
      if (url.pathname === "/data/playlists") {
        return json(200, { items: playlists.map((p) => ({ ...p, contentDetails: { itemCount: (playlistItems[p.id] ?? []).length } })) });
      }
      if (url.pathname === "/data/playlistItems" && req.method === "POST") {
        const { snippet } = JSON.parse(body);
        const list = (playlistItems[snippet.playlistId] ??= []);
        list.splice(snippet.position ?? list.length, 0, snippet.resourceId.videoId);
        return json(200, { id: `item-${list.length}` });
      }
      if (url.pathname === "/data/playlistItems" && url.searchParams.get("playlistId") !== "UU123") {
        const ids = playlistItems[url.searchParams.get("playlistId")!] ?? [];
        return json(200, { items: ids.map((videoId, position) => ({ id: `item-${position}`, snippet: { position, resourceId: { videoId } } })) });
      }
      if (url.pathname === "/data/playlistItems") {
        return json(200, { items: [{ contentDetails: { videoId: "vidLong" } }, { contentDetails: { videoId: "vidShort" } }] });
      }
      if (url.pathname === "/data/videos") {
        return json(200, { items: url.searchParams.get("id")!.split(",").map((id) => VIDEOS[id]).filter(Boolean) });
      }
      if (url.pathname === "/analytics/reports") {
        if (url.searchParams.get("ids") !== "channel==MINE") return json(400, { error: { message: "bad ids" } });
        return json(200, analyticsAnswer(url.searchParams));
      }
      if (url.pathname === "/reporting/reportTypes") {
        return json(200, { reportTypes: [{ id: "channel_basic_a2" }, { id: "channel_reach_basic_a1" }, { id: "channel_reach_combined_a1" }] });
      }
      if (url.pathname === "/reporting/jobs" && req.method === "POST") {
        const { reportTypeId } = JSON.parse(body);
        createdJobs.push(reportTypeId);
        return json(200, { id: `job-${reportTypeId}`, reportTypeId });
      }
      if (url.pathname === "/reporting/jobs") {
        return json(200, { jobs: createdJobs.map((t) => ({ id: `job-${t}`, reportTypeId: t, createTime: "2026-10-19T00:00:00Z" })) });
      }
      if (url.pathname === "/reporting/jobs/job-channel_reach_basic_a1/reports") {
        return json(200, {
          reports: [
            { id: "r1", startTime: "2026-10-20T07:00:00Z", endTime: "2026-10-21T07:00:00Z", createTime: "2026-10-22T00:00:00Z", downloadUrl: `${base}/download/r1` },
          ],
        });
      }
      if (url.pathname.startsWith("/reporting/jobs/")) return json(200, {});
      if (url.pathname === "/download/r1") {
        downloads++;
        res.writeHead(200, { "Content-Type": "text/csv" });
        return res.end(REACH_CSV);
      }
      return json(404, { error: { message: `unexpected ${url.pathname}` } });
    });
    await new Promise<void>((r) => google.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(google.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await mcp?.close();
    await new Promise((r) => google.close(() => r(undefined)));
    await rm(home, { recursive: true, force: true });
  });

  it("authorizes a profile through the browser and never exposes the token", async () => {
    await connect();
    const { data, isError } = await authorize();
    expect(isError).toBe(false);
    expect(data.status).toBe("authorized");
    expect(data.profile.channel).toEqual({ id: "UC123", title: "Test Channel", handle: "@test" });
    expect(data.profile.account_email).toBe("owner@example.com");
    expect(JSON.stringify(data)).not.toContain("refresh-1");

    const consent = new URL(opened[0]!);
    const scopes = consent.searchParams.get("scope")!.split(" ");
    expect(scopes).toContain("https://www.googleapis.com/auth/yt-analytics.readonly");
    expect(scopes.every((s) => !/youtube$|youtube\.upload|youtube\.force-ssl/.test(s))).toBe(true);
    expect(consent.searchParams.get("code_challenge_method")).toBe("S256");
    expect(tokenRequests[0]!.get("code_verifier")).toBeTruthy();

    const saved = JSON.parse(await readFile(join(home, "profiles", "my-channel.json"), "utf8"));
    expect(saved.refresh_token).toBe("refresh-1");

    const status = await call("auth_status", {});
    expect(status.data.profiles).toHaveLength(1);
    expect(JSON.stringify(status.data)).not.toContain("refresh-1");
  });

  it("returns pending with the URL when the browser does not come back in time", async () => {
    await connect();
    const { data } = await call("auth_start", { profile: "slow", wait_seconds: 0 });
    expect(data.status).toBe("pending");
    expect(data.sign_in_url).toContain("client_id=client-id");
    const status = await call("auth_status", { profile: "slow" });
    expect(status.data.pending[0].profile).toBe("slow");
    await call("auth_remove", { profile: "slow" }); // closes the waiting listener
  });

  it("explains missing credentials and unknown profiles", async () => {
    await connect(false);
    const start = await call("auth_start", { profile: "x", wait_seconds: 0 });
    expect(start.isError).toBe(true);
    expect(start.data.error).toContain("YOUTUBE_CLIENT_ID");
    const overview = await call("channel_overview", { profile: "nobody" });
    expect(overview.isError).toBe(true);
    expect(overview.data.error).toContain("auth_start");
    const bad = await call("channel_overview", { profile: "../etc" });
    expect(bad.data.error).toContain("Invalid profile name");
  });

  it("lists videos and builds a video report with retention at 30 s", async () => {
    await connect();
    await authorize();
    const list = await call("list_videos", { profile: "my-channel" });
    expect(list.data.videos.map((v: { id: string }) => v.id)).toEqual(["vidLong", "vidShort"]);
    expect(list.data.videos[1].likely_short).toBe(true);
    expect(list.data.videos[0].duration_s).toBe(600);

    const report = await call("video_report", { profile: "my-channel", video_id: "vidLong", daily: true });
    expect(report.isError).toBe(false);
    expect(report.data.metrics.views).toBe(1);
    expect(report.data.traffic_sources[0]).toEqual({ source: "SUBSCRIBER", views: 10, minutes: 30 });
    // 30 s of 600 s = ratio 0.05 -> 0.6
    expect(report.data.retention.at_30s).toBe(0.6);
    expect(report.data.daily).toHaveLength(2);
  });

  it("lists comments, marks the owner's answers and filters what still needs a reply", async () => {
    await connect();
    await authorize();
    const all = await call("comments", { profile: "my-channel" });
    expect(all.isError).toBe(false);
    expect(all.data.threads.map((t: { id: string }) => t.id)).toEqual(["c-new", "c-old"]);
    expect(all.data.threads[1].answered_by_owner).toBe(true);
    expect(all.data.threads[1].replies[0].by_owner).toBe(true);
    expect(all.data.threads[0].answered_by_owner).toBe(false);
    expect(all.data.unanswered).toBe(1);
    expect(all.data.reply_in_studio).toContain("/channel/UC123/comments");
    expect(commentQueries.at(-1)!.get("allThreadsRelatedToChannelId")).toBe("UC123");

    const open = await call("comments", { profile: "my-channel", unanswered_only: true });
    expect(open.data.threads.map((t: { id: string }) => t.id)).toEqual(["c-new"]);

    const recent = await call("comments", { profile: "my-channel", video_id: "vidLong", since: "2026-12-03" });
    expect(recent.data.threads.map((t: { id: string }) => t.id)).toEqual(["c-new"]);
    expect(commentQueries.at(-1)!.get("videoId")).toBe("vidLong");
  });

  it("explains that comments need an API key instead of asking for a write scope", async () => {
    await connect(true, "");
    await authorize();
    const res = await call("comments", { profile: "my-channel" });
    expect(res.isError).toBe(true);
    expect(res.data.error).toContain("YOUTUBE_API_KEY");
  });

  it("asks to authorize again when the refresh token was revoked", async () => {
    await connect();
    await authorize();
    await mcp.close();
    refreshFails = true;
    await connect(); // a new process has no access token in memory
    const res = await call("channel_overview", { profile: "my-channel" });
    expect(res.isError).toBe(true);
    expect(res.data.error).toContain("auth_start again");
  });

  it("sets up reach jobs once and sums impressions with a weighted CTR", async () => {
    await connect();
    await authorize();
    const before = await call("reach_metrics", { profile: "my-channel" });
    expect(before.data.status).toBe("not_set_up");

    const setup = await call("reach_setup", { profile: "my-channel" });
    expect(setup.data.created.map((j: { report_type: string }) => j.report_type)).toEqual(["channel_reach_basic_a1", "channel_reach_combined_a1"]);
    const again = await call("reach_setup", { profile: "my-channel" });
    expect(again.data.created).toEqual([]);

    const reach = await call("reach_metrics", { profile: "my-channel" });
    expect(reach.data.status).toBe("ok");
    const long = reach.data.videos.find((v: { video_id: string }) => v.video_id === "vidLong");
    expect(long.impressions).toBe(1000);
    expect(long.ctr).toBe(0.06); // (800*0.05 + 200*0.10) / 1000
    await call("reach_metrics", { profile: "my-channel" });
    expect(downloads).toBe(1); // cached after the first download
  });


  it("refuses edit tools on a read-only profile and asks for access 'edit'", async () => {
    await connect();
    await authorize();
    const res = await call("video_update", { profile: "my-channel", video_id: "vidLong", category_id: "27" });
    expect(res.isError).toBe(true);
    expect(res.data.error).toContain("access 'edit'");
    expect(writes).toEqual([]);
  });

  it("asks for the edit scope only with access 'edit' and reports when Google did not grant it", async () => {
    await connect();
    const denied = await authorize("my-channel", "edit", false);
    expect(new URL(opened[0]!).searchParams.get("scope")!.split(" ")).toContain(FORCE_SSL);
    expect(denied.isError).toBe(true);
    expect(denied.data.status).toBe("authorized_read_only");

    const granted = await authorize("my-channel", "edit");
    expect(granted.data.profile.access).toBe("edit");
    expect(granted.data.profile.scopes).toContain(FORCE_SSL);
  });

  it("updates only the given video fields and keeps the rest", async () => {
    await connect();
    await authorize("my-channel", "edit");
    const dry = await call("video_update", { profile: "my-channel", video_id: "vidLong", category_id: "27", dry_run: true });
    expect(dry.data.status).toBe("dry_run");
    expect(dry.data.changes).toEqual([{ field: "categoryId", before: "22", after: "27" }]);
    expect(writes).toEqual([]);

    const res = await call("video_update", {
      profile: "my-channel",
      video_id: "vidLong",
      category_id: "27",
      default_language: "pt-BR",
      default_audio_language: "pt-BR",
    });
    expect(res.data.status).toBe("updated");
    const sent = JSON.parse(writes[0]!.body);
    expect(writes[0]!.query.get("part")).toBe("snippet");
    expect(sent.snippet).toEqual({
      title: "Long video",
      description: "Desc",
      tags: ["a"],
      categoryId: "27",
      defaultLanguage: "pt-BR",
      defaultAudioLanguage: "pt-BR",
    });

    const same = await call("video_update", { profile: "my-channel", video_id: "vidLong", category_id: "22" });
    expect(same.data.status).toBe("unchanged");
  });

  it("schedules a private video and sends back every status field", async () => {
    await connect();
    await authorize("my-channel", "edit");
    const res = await call("video_update", { profile: "my-channel", video_id: "vidPriv", publish_at: "2099-12-13T09:00:00-03:00", category_id: "27" });
    expect(res.isError).toBe(false);
    expect(res.data.changes).toContainEqual({ field: "publishAt", before: null, after: "2099-12-13T12:00:00Z" });
    expect(writes[0]!.query.get("part")).toBe("snippet,status");
    const sent = JSON.parse(writes[0]!.body);
    expect(sent.status).toEqual({
      privacyStatus: "private",
      publishAt: "2099-12-13T12:00:00Z",
      embeddable: true,
      license: "youtube",
      selfDeclaredMadeForKids: false,
      containsSyntheticMedia: false,
    });

    const past = await call("video_update", { profile: "my-channel", video_id: "vidPriv", publish_at: "2020-01-01T00:00:00Z" });
    expect(past.data.error).toContain("future");
    const publicOne = await call("video_update", { profile: "my-channel", video_id: "vidLong", publish_at: "2099-01-01T00:00:00Z" });
    expect(publicOne.data.error).toContain("already public");
  });

  it("sets the AI, made-for-kids and paid promotion declarations", async () => {
    await connect();
    await authorize("my-channel", "edit");
    const res = await call("video_update", { profile: "my-channel", video_id: "vidPriv", ai_altered: true, paid_promotion: false });
    expect(res.isError).toBe(false);
    expect(res.data.changes).toContainEqual({ field: "containsSyntheticMedia", before: false, after: true });
    expect(res.data.changes).toContainEqual({ field: "hasPaidProductPlacement", before: null, after: false });
    expect(writes[0]!.query.get("part")).toBe("status,paidProductPlacementDetails");
    const sent = JSON.parse(writes[0]!.body);
    expect(sent.status.containsSyntheticMedia).toBe(true);
    expect(sent.status.selfDeclaredMadeForKids).toBe(false);
    expect(sent.paidProductPlacementDetails).toEqual({ hasPaidProductPlacement: false });
    expect(sent.snippet).toBeUndefined();
  });

  it("adds translated titles and descriptions, from text or files, keeping the other languages", async () => {
    await connect();
    await authorize("my-channel", "edit");
    const desc = join(home, "descricao.txt");
    await writeFile(desc, `${String.fromCharCode(0xfeff)}Descripción${String.fromCharCode(10)}`, "utf8");
    const res = await call("video_localizations", {
      profile: "my-channel",
      video_id: "vidLoc",
      localizations: { es: { title: "Título es", description_file: desc } },
    });
    expect(res.isError).toBe(false);
    expect(res.data.languages).toEqual(["en", "es"]);
    expect(writes[0]!.query.get("part")).toBe("localizations");
    const sent = JSON.parse(writes[0]!.body);
    expect(sent.localizations).toEqual({ en: { title: "Old title", description: "Old" }, es: { title: "Título es", description: "Descripción" } });

    const same = await call("video_localizations", { profile: "my-channel", video_id: "vidLoc", localizations: { en: { title: "Old title" } } });
    expect(same.data.status).toBe("unchanged");
    const main = await call("video_localizations", { profile: "my-channel", video_id: "vidLoc", localizations: { "pt-BR": { title: "x" } } });
    expect(main.data.error).toContain("default language");
    const noLang = await call("video_localizations", { profile: "my-channel", video_id: "vidLong", localizations: { es: { title: "x" } } });
    expect(noLang.data.error).toContain("no default language");
  });

  it("uploads a caption file, refuses a duplicate and replaces it on request", async () => {
    await connect();
    await authorize("my-channel", "edit");
    const srt = join(home, "cc.srt");
    await writeFile(srt, "1\n00:00:00,000 --> 00:00:02,000\nOlá\n\n2\n00:00:02,000 --> 00:00:04,000\nMundo\n", "utf8");

    const first = await call("caption_upload", { profile: "my-channel", video_id: "vidLong", file: srt, language: "pt-BR" });
    expect(first.data.status).toBe("uploaded");
    expect(first.data.cues).toBe(2);
    const upload = writes.find((w) => w.path === "/upload/captions")!;
    expect(upload.body).toContain("00:00:02,000 --> 00:00:04,000");
    expect(upload.body).toContain('"isDraft":false');

    const again = await call("caption_upload", { profile: "my-channel", video_id: "vidLong", file: srt, language: "pt-BR" });
    expect(again.isError).toBe(true);
    expect(again.data.error).toContain("replace: true");

    const replaced = await call("caption_upload", { profile: "my-channel", video_id: "vidLong", file: srt, language: "pt-BR", replace: true });
    expect(replaced.data.status).toBe("replaced");
    const list = await call("captions_list", { profile: "my-channel", video_id: "vidLong" });
    expect(list.data.tracks.map((t: { kind: string }) => t.kind).sort()).toEqual(["asr", "standard"]);

    const saved = await call("caption_download", { profile: "my-channel", caption_id: "asr-1", output: join(home, "out", "asr.srt") });
    expect(saved.data.cues).toBe(1);
    expect(await readFile(join(home, "out", "asr.srt"), "utf8")).toContain("auto srt");

    const notCaption = join(home, "x.srt");
    await writeFile(notCaption, "hello", "utf8");
    const bad = await call("caption_upload", { profile: "my-channel", video_id: "vidLong", file: notCaption, language: "pt-BR" });
    expect(bad.data.error).toContain("does not look like");
  });

  it("creates a playlist once and adds videos in order, skipping the ones already there", async () => {
    await connect();
    await authorize("my-channel", "edit");
    const created = await call("playlist_save", { profile: "my-channel", title: "Série", description: "Tudo", default_language: "pt-BR" });
    expect(created.data.status).toBe("created");
    const id = created.data.playlist.id;
    expect(created.data.playlist.privacy).toBe("public");

    const dup = await call("playlist_save", { profile: "my-channel", title: "série" });
    expect(dup.isError).toBe(true);

    await call("playlist_add", { profile: "my-channel", playlist_id: id, video_ids: ["vidLong"] });
    const add = await call("playlist_add", { profile: "my-channel", playlist_id: id, video_ids: ["vidShort", "vidLong", "v3"] });
    expect(add.data.added).toEqual(["vidShort", "v3"]);
    expect(add.data.already_there).toEqual(["vidLong"]);
    await call("playlist_add", { profile: "my-channel", playlist_id: id, video_ids: ["v0"], position: 0 });

    const items = await call("playlists", { profile: "my-channel", playlist_id: id });
    expect(items.data.videos.map((v: { video_id: string }) => v.video_id)).toEqual(["v0", "vidLong", "vidShort", "v3"]);
    const all = await call("playlists", { profile: "my-channel" });
    expect(all.data.playlists[0].items).toBe(4);

    const renamed = await call("playlist_save", { profile: "my-channel", playlist_id: id, title: "Série nova" });
    expect(renamed.data.status).toBe("updated");
  });

  it("writes a snapshot file and returns only its path", async () => {
    await connect();
    await authorize();
    await call("reach_setup", { profile: "my-channel" });
    const out = join(home, "channel", "snapshots");
    analyticsCalls.length = 0;
    const res = await call("snapshot", { profile: "my-channel", output_dir: out });
    // Daily series start the day before publication (Pacific time), never at 2005.
    const dailyStarts = analyticsCalls
      .filter((p) => p.get("dimensions") === "day")
      .map((p) => [p.get("filters") ?? "channel", p.get("startDate")]);
    expect(dailyStarts).toContainEqual(["channel", "2026-09-30"]);
    expect(dailyStarts).toContainEqual(["video==vidLong", "2026-09-30"]);
    expect(res.isError).toBe(false);
    expect(res.data.videos).toBe(2);
    const [file] = await readdir(out);
    const snap = JSON.parse(await readFile(join(out, file!), "utf8"));
    expect(snap.format).toBe("mcp-youtube.snapshot/1");
    expect(snap.videos[0].analytics.retention.at_30s).toBe(0.6);
    expect(snap.videos[0].reach.impressions).toBe(1000);
    expect(snap.content_types).toHaveLength(2);

    const relative = await call("snapshot", { profile: "my-channel", output_dir: "relative/dir" });
    expect(relative.isError).toBe(true);
  });
});

describe("helpers", () => {
  it("parses quoted CSV and aggregates per day and video", () => {
    const table = parseCsv('date,video_id,video_thumbnail_impressions,video_thumbnail_impressions_ctr\r\n20261020,"a",10,0.1\r\n20261020,a,30,0.2\r\n');
    expect(aggregateReach(table)).toEqual([{ date: "2026-10-20", video_id: "a", impressions: 40, ctr: 0.175 }]);
  });

  it("interpolates the retention curve", () => {
    const points = [
      { ratio: 0, watch_ratio: 1 },
      { ratio: 0.1, watch_ratio: 0.5 },
    ];
    expect(retentionAt(points, 0.05)).toBe(0.75);
    expect(retentionAt(points, 2)).toBeUndefined();
  });

  it("reads the email from an id token", () => {
    expect(emailFromIdToken(ID_TOKEN)).toBe("owner@example.com");
    expect(emailFromIdToken("garbage")).toBeUndefined();
  });
});
