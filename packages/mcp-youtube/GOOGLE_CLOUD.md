🇺🇸 English | 🇧🇷 [Português](GOOGLE_CLOUD.pt-BR.md)

# Google Cloud setup

Done **once**, it serves all your channels. It takes about 15 minutes. At the end you have a *client ID* and a *client secret* that mcp-youtube uses to ask Google for read access to your channels. It costs nothing: the YouTube APIs are free within the daily quota, and no step asks for a card.

Each person creates their own project and client. Don't share your secret.

Menu names may vary slightly with the console's language and updates.

## Before you start

- **Account for the Cloud project:** any Google account of yours. It only owns the project and doesn't need to own the channels.
- **Account for each channel's sign-in (later, in `auth_start`):** the account that owns the channel, or an owner or manager of its brand account.

## Part 1 — Create the project

1. Open <https://console.cloud.google.com> and sign in with the chosen account. Accept the terms on first access.
2. In the project picker (top, next to the logo), click **New project**.
3. Name: something like `youtube-analytics`. Organization: "No organization". Click **Create**.
4. Make sure the new project is selected at the top before going on.

## Part 2 — Enable the three APIs

Menu ☰ → **APIs & Services** → **Library**. Search each one, open it and click **Enable**:

1. **YouTube Data API v3**
2. **YouTube Analytics API**
3. **YouTube Reporting API**

Watch out for similar names. To check: **APIs & Services** → **Enabled APIs & services**.

## Part 3 — Consent screen (Google Auth Platform)

Menu ☰ → **APIs & Services** → **OAuth consent screen** (or **Google Auth Platform**). If you see **Get started**, click it:

1. **App information:** a name (e.g. `YouTube Analytics`) and your support email.
2. **Audience:** **External**. ("Internal" only exists for Google Workspace accounts.)
3. **Contact information:** your email.
4. Agree to the user data policy and click **Create**.

Then, under **Data access** → **Add or remove scopes**, tick (use the filter):

- `https://www.googleapis.com/auth/youtube.readonly`
- `https://www.googleapis.com/auth/yt-analytics.readonly`

Click **Update**, then **Save**. The console may list one as "sensitive" and the other as "non-sensitive"; that's fine. Don't tick the versions without `.readonly` or the monetary one. The **restricted** scopes table must stay empty.

## Part 4 — Branding and publishing

To publish the app, Google requires a home page and a privacy policy. Under **Branding**:

- **App logo:** leave it **empty**. Uploading a logo forces the app through Google's verification.
- **Application home page:** `https://github.com/rafaelltlins/mcp-servers/tree/main/packages/mcp-youtube`
- **Privacy policy link:** `https://github.com/rafaelltlins/mcp-servers/blob/main/packages/mcp-youtube/PRIVACY.md`
- **Terms of service:** optional, may stay empty.
- **Authorized domains:** `github.com`
- **Developer contact information:** your email. Save.

Under **Audience**:

1. Under **Test users**, add the emails of the accounts that will sign in to the channels.
2. Click **Publish app** and **Confirm**. The notice says apps with sensitive scopes need verification: confirm anyway and do **not** submit for verification. The status becomes **In production**, with a "Your app needs to be verified" banner you can ignore.

**Why publish:** in testing mode Google invalidates the sign-in every 7 days. In production without verification the sign-in lasts until revoked. The cost is a warning at sign-in, **"Google hasn't verified this app"** (click **Advanced** → **Go to ...**), and a 100-user cap, which doesn't matter for your own use.

## Part 5 — Create the OAuth client

Under **Clients** → **Create client**:

1. **Application type:** **Desktop app**.
2. **Name:** `mcp-youtube`.
3. **"Use this client for an AI-powered agent": leave it unticked.** That option is for MCP tools hosted by Google itself. mcp-youtube runs on your computer and uses the standard desktop-app sign-in.
4. Click **Create**, then **Download JSON**. Keep the file somewhere safe, outside project folders. The **Client ID** ends in `.apps.googleusercontent.com`.

The settings can take from a few minutes to a few hours to apply. If the first sign-in fails with `invalid_client`, wait and try again.

## Part 6 — Install in your MCP client

Until the package is on npm, run it from a clone of this repository:

```bash
git clone https://github.com/rafaelltlins/mcp-servers.git
cd mcp-servers
npm install
npm run build --workspace @rafaelltlins/mcp-youtube
```

Add the server **at user level**, so the secret never lands in a project folder. In Claude Code, put the server name **right after `add`** (`--env` takes several values and would swallow the name if it came later):

```bash
claude mcp add youtube --scope user --transport stdio --env YOUTUBE_CLIENT_ID=<id> --env YOUTUBE_CLIENT_SECRET=<secret> -- node "<clone path>/packages/mcp-youtube/dist/index.js"
```

Your shell keeps the command in its history. In PowerShell, to clear it: `Clear-History; Remove-Item (Get-PSReadLineOption).HistorySavePath`.

In clients with JSON configuration (Claude Desktop and others):

```json
{
  "mcpServers": {
    "youtube": {
      "command": "node",
      "args": ["<clone path>/packages/mcp-youtube/dist/index.js"],
      "env": { "YOUTUBE_CLIENT_ID": "<id>", "YOUTUBE_CLIENT_SECRET": "<secret>" }
    }
  }
}
```

Check with `claude mcp list` (it should show `youtube: ... ✔ Connected`) and open a **new** session: the tools only appear in sessions started after the install.

## Part 7 — First channel

In a new session, ask the assistant to:

1. `auth_start` with a profile name (e.g. `my-channel`). The browser opens: pick the account that owns the channel and, if it has several, the right channel. Get past the unverified-app warning.
2. `channel_overview` to confirm it's the right channel.
3. `reach_setup` **on the first day**: YouTube produces impressions and CTR only from then on, about 2 days late, and earlier days may not come (one channel got about 30 days back, but don't count on it).
4. `snapshot` once a day into a folder of yours, to build the history.

## Part 8 — API key for reading comments (optional)

The `comments` tool needs an API key. The channel sign-in is read-only, and Google only lets a sign-in list comments with the scope that can also delete and moderate them. The key reads only what is public (published comments) and has no power over the channel.

1. In the same project: **APIs & Services → Credentials → Create credentials → API key**.
2. On the new key, **Edit key → API restrictions → Restrict key** and tick only **YouTube Data API v3**. Save.
3. Add `YOUTUBE_API_KEY` to the server's `env`, next to the id and secret, at user level. In Claude Code, edit the `"youtube"` block in `~/.claude.json` (on Windows, `%USERPROFILE%\.claude.json`):

   ```json
   "env": { "YOUTUBE_CLIENT_ID": "<id>", "YOUTUBE_CLIENT_SECRET": "<secret>", "YOUTUBE_API_KEY": "<key>" }
   ```

   or remove and add it again: `claude mcp remove youtube --scope user`, then part 6's `claude mcp add` with an extra `--env YOUTUBE_API_KEY=<key>`.
4. Open a **new** session. Each read costs 1 quota unit per 100 comments.

Comments held for review in Studio are not returned this way.

## Part 9 — Edit access (optional)

Only if you want the edit tools (`video_update`, `caption_upload`, `playlist_save`, `playlist_add`, `captions_list`, `caption_download`):

1. **OAuth consent screen → Data access → Add or remove scopes**, tick `https://www.googleapis.com/auth/youtube.force-ssl` (use the filter), **Update** and **Save**. It is listed as "sensitive"; the app stays published and unverified, with the same warning at sign-in.
2. Ask the assistant for `auth_start` with the same profile and `access: "edit"`. On Google's page keep every box checked. `auth_status` should show `access: "edit"`.

Profiles authorized before keep working read-only. Uploading videos is not covered: Google keeps videos uploaded through an unverified project private until an audit passes.

## Common problems

| Symptom | Cause and fix |
| --- | --- |
| "Publish app" disabled | Home page and privacy policy missing under **Branding** (part 4) |
| `access_denied` or "app in testing" at sign-in | The account isn't a **Test user** and the app isn't published (part 4) |
| Sign-in asked again every week | App in testing mode: publish it and sign the profile in again |
| `invalid_client` right after creating the client | Settings haven't propagated yet: wait a few minutes |
| `redirect_uri_mismatch` | The client isn't a **Desktop app**: create another (part 5) |
| `Invalid environment variable format: youtube` | Server name after the `--env` options: put it right after `add` |
| 403 "API not enabled" | One of the three APIs isn't enabled (part 2) |
| 403 on Analytics while the Data API works | The signed-in account doesn't own the channel or manage its brand account |
| "authorized read-only" after `access: "edit"` | The consent screen does not list `youtube.force-ssl`, or its box was unchecked at sign-in (part 9) |
| `quotaExceeded` | Daily quota used up (10,000 units on the Data API); resets the next day, Pacific time |

## Security

- The secret lives only in the MCP client's user-level configuration.
- Each channel's authorization lives in `%APPDATA%\mcp-youtube\profiles\` on Windows (`~/.config/mcp-youtube/profiles/` elsewhere), and no tool returns it.
- To cut access: <https://myaccount.google.com/permissions> → remove the app; or reset the client secret in the console.
