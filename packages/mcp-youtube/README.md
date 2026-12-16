🇺🇸 English | 🇧🇷 [Português](README.pt-BR.md)

# mcp-youtube

An MCP server that lets AI assistants read your YouTube channels through Google's official APIs: channel and video data, owner analytics (watch time, retention curve, traffic sources), and thumbnail impressions and click-through rate. One server works with any number of channels, each authorized once under a profile name.

> **Unofficial project:** not affiliated with Google or YouTube. Google does not publish an official YouTube MCP server.

## What it covers

| Google API | Used for |
| --- | --- |
| YouTube Data API v3 | Channel, uploads, titles, descriptions, tags, durations, public counters |
| YouTube Analytics API v2 | Owner analytics: views, watch time, average view duration and percentage, retention curve, traffic sources, subscribers, Shorts vs long videos |
| YouTube Reporting API | Daily reach files: thumbnail impressions and click-through rate |

By default a profile is **read-only**: it gets only read scopes and cannot change anything visible on a channel. A profile authorized with `access: "edit"` also gets one edit scope, used only by the edit tools: a video's details (title, description, tags, category, languages, privacy and schedule), caption files and playlists. Uploading or deleting videos is not part of this server.

## Requirements

- Node.js 20 or newer
- A Google Cloud project with the three APIs above enabled and an OAuth client of type **Desktop app** (see [Google Cloud setup](#google-cloud-setup))

## Installation

> **Status:** tested against a simulated Google API only. It is not on npm yet, so the `npx` commands below only work after publishing. To try it now, clone this repository, run `npm install` and `npm run build`, and set your client to `"command": "node"` with `"args": ["<repository path>/packages/mcp-youtube/dist/index.js"]`.

**Claude Code**

```bash
claude mcp add youtube --transport stdio --env YOUTUBE_CLIENT_ID=your-id --env YOUTUBE_CLIENT_SECRET=your-secret -- npx -y @rafaelltlins/mcp-youtube
```

**Claude Desktop, Cursor and other clients with JSON configuration**

```json
{
  "mcpServers": {
    "youtube": {
      "command": "npx",
      "args": ["-y", "@rafaelltlins/mcp-youtube"],
      "env": {
        "YOUTUBE_CLIENT_ID": "your-id.apps.googleusercontent.com",
        "YOUTUBE_CLIENT_SECRET": "your-secret"
      }
    }
  }
}
```

On Windows, if the client cannot start `npx`, use `"command": "cmd"` and put `"/c", "npx"` at the start of `args`.

## Configuration

| Variable | Required | Description |
| --- | --- | --- |
| `YOUTUBE_CLIENT_ID` | Yes | Client ID of your Desktop OAuth client |
| `YOUTUBE_CLIENT_SECRET` | Yes | Client secret of the same client |
| `YOUTUBE_MCP_HOME` | No | Folder for profiles and cached report files. Defaults to `%APPDATA%\mcp-youtube` on Windows and `~/.config/mcp-youtube` elsewhere |

## Profiles: one per channel

A profile is a name you choose, such as `my-channel`, bound to one Google account and one channel. `auth_start` opens Google's sign-in in the browser; you pick the account and, when it has several, the channel or brand account. The authorization is saved as `<YOUTUBE_MCP_HOME>/profiles/<profile>.json`, outside any project folder, and no tool ever returns the token.

Who should sign in: the account that owns the channel, or an owner or manager of its brand account. Access given only through YouTube Studio's channel permissions may not reach the Analytics API.

## Tools

| Tool | What it does | Changes anything? |
| --- | --- | --- |
| `auth_start` | Authorizes a channel under a profile name (browser sign-in) | Saves the profile locally |
| `auth_status` | Lists authorized profiles and pending sign-ins | No |
| `auth_remove` | Forgets a profile on this computer | Deletes the local profile |
| `channel_overview` | Channel id, handle, subscribers, views, video count | No |
| `list_videos` | Uploads with date, privacy, duration and counters | No |
| `video_details` | Title, description, tags and counters of up to 50 videos | No |
| `comments` | Public comments of a video or the whole channel, with replies, and which ones the owner has not answered yet (held-for-review comments are not included) | No |
| `video_report` | One video's analytics, traffic sources, retention curve (with 30 s and 60 s) and daily series | No |
| `analytics_query` | Any Analytics API report not covered above | No |
| `reach_setup` | Starts the daily impressions and CTR files (run once per channel, as early as possible) | Creates reporting jobs, nothing visible |
| `reach_metrics` | Impressions and CTR per video from those files | Caches files locally |
| `snapshot` | Saves a JSON file with everything above for the whole channel | Writes one file |
| `playlists` | The channel's playlists, or the videos of one in order | No |
| `video_update` | Title, description, tags, category, languages, privacy, schedule (`publish_at`) or declarations (AI-altered content, made for kids, paid promotion) of a video (fields left out are kept) | **Yes** (edit) |
| `video_localizations` | Title and description of a video in other languages (from text or from files); other languages are kept | **Yes** (edit) |
| `captions_list` | Caption tracks of a video | No (needs edit access) |
| `caption_download` | Saves a caption track (YouTube's automatic one too) to a file | No (needs edit access) |
| `caption_upload` | Sends an .srt/.vtt file as a caption track; replaces the owner's track only when asked | **Yes** (edit) |
| `playlist_save` | Creates a playlist, or changes one's title, description and privacy | **Yes** (edit) |
| `playlist_add` | Adds videos to a playlist in order, skipping those already there | **Yes** (edit) |

Every edit tool takes `dry_run: true` to show what would change without sending anything.

All tools are free; they only use your project's daily API quota (10,000 units for the Data API). A caption upload costs 400 units, other changes 50.

## Calling a tool from a script

`mcp-youtube-call` runs one tool without an MCP client, for scripts and automation tools on the same computer:

```bash
mcp-youtube-call --list
mcp-youtube-call video_details '{"profile": "my-channel", "video_ids": ["abc123"]}'
mcp-youtube-call video_update @args.json
```

It prints the tool's JSON and exits with 1 when the tool reports an error. It uses the profiles already authorized (sign in
once through an MCP client: `auth_start` waits for the browser). Credentials come from the environment or, when missing
there, from `credentials.env` in the profiles folder (`%APPDATA%\mcp-youtube` on Windows, `~/.config/mcp-youtube`
elsewhere), one `KEY=value` per line: `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` and, optionally, `YOUTUBE_API_KEY`.
Keep that file private: anyone who reads it and the profiles can act on the channel.

## Good to know

- **Data lag:** Analytics data usually arrives 2 to 3 days late. A video published yesterday has no analytics yet.
- **Impressions and CTR start when you ask:** YouTube produces reach files only from the day `reach_setup` runs, roughly 2 days later, and older days may not be available.
- **History:** run `snapshot` once a day into a folder of the channel; the files become the channel's history for any analysis tool.
- **Daily series:** each video's series starts on its publication day, and the channel's series on its first video's (or the last `daily_days` days), so files don't fill up with empty days.
- **Shorts:** `likely_short` is a guess from duration. The snapshot's `content_types` uses Analytics' own split.

## Google Cloud setup

In short: a Google Cloud project with the three APIs enabled, a published consent screen with the two read-only scopes, and a **Desktop app** OAuth client. The step-by-step guide, with the pitfalls and the fixes for common errors, is in **[GOOGLE_CLOUD.md](GOOGLE_CLOUD.md)**.

## Development

```bash
npm install
npm run build --workspace @rafaelltlins/mcp-youtube
npm test --workspace @rafaelltlins/mcp-youtube
```

The tests run against a simulated Google server: sign-in, token refresh, every API and the reach files.

## Privacy

See the [privacy policy](PRIVACY.md).

## License

[MIT](LICENSE)
