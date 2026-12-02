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

This version is **read-only**: it asks Google only for read scopes and cannot change anything visible on a channel.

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
| `video_report` | One video's analytics, traffic sources, retention curve (with 30 s and 60 s) and daily series | No |
| `analytics_query` | Any Analytics API report not covered above | No |
| `reach_setup` | Starts the daily impressions and CTR files (run once per channel, as early as possible) | Creates reporting jobs, nothing visible |
| `reach_metrics` | Impressions and CTR per video from those files | Caches files locally |
| `snapshot` | Saves a JSON file with everything above for the whole channel | Writes one file |

All tools are free; they only use your project's daily API quota (10,000 units for the Data API).

## Good to know

- **Data lag:** Analytics data usually arrives 2 to 3 days late. A video published yesterday has no analytics yet.
- **Impressions and CTR start when you ask:** YouTube produces reach files only from the day `reach_setup` runs, roughly 2 days later, and older days may not be available.
- **History:** run `snapshot` once a day into a folder of the channel; the files become the channel's history for any analysis tool.
- **Daily series:** each video's series starts on its publication day, and the channel's series on its first video's (or the last `daily_days` days), so files don't fill up with empty days.
- **Shorts:** `likely_short` is a guess from duration. The snapshot's `content_types` uses Analytics' own split.

## Google Cloud setup

1. Create a project at <https://console.cloud.google.com>.
2. In **APIs & Services > Library**, enable **YouTube Data API v3**, **YouTube Analytics API** and **YouTube Reporting API**.
3. In **Google Auth Platform** (OAuth consent screen), choose **External**, fill in the app name and your email, and add the scopes `youtube.readonly` and `yt-analytics.readonly`.
4. Under **Audience**, add your Google accounts as test users, then click **Publish app** to move it to **In production**. In testing mode, sign-ins expire every 7 days. Unverified apps in production show a warning at sign-in, which is fine for your own use.
5. In **Clients**, create an OAuth client of type **Desktop app** and copy its client ID and secret into the configuration above.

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
