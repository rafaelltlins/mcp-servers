🇺🇸 English | 🇧🇷 [Português](PRIVACY.pt-BR.md)

# Privacy policy: mcp-youtube

mcp-youtube is open-source software that runs on your own computer. It has no server, no account and no analytics of its own.

## What it accesses

When you authorize a profile, you allow it to read, through Google's official APIs and with read-only permissions (`youtube.readonly`, `yt-analytics.readonly`, plus your email to label the profile):

- your channel's public data and your videos' data (titles, descriptions, durations, counters);
- your channel's YouTube Analytics and reach reports (views, watch time, retention, traffic sources, impressions, click-through rate).

With that authorization it cannot change anything on your channel. Only if you authorize a profile with edit access (`youtube.force-ssl`) can the edit tools change, when you ask them to, a video's title, description, tags, category and languages, its caption tracks and your playlists. It never uploads or deletes videos.

## Where the data goes

- Data travels only between Google's APIs and your computer. Nothing is sent to the author of this software or to anyone else.
- Your authorization (refresh token) is stored only on your computer, in your user's configuration folder (`%APPDATA%\mcp-youtube` on Windows, `~/.config/mcp-youtube` elsewhere, or the folder set in `YOUTUBE_MCP_HOME`).
- Reports and snapshots are written only to folders you choose on your computer.
- The AI assistant you connect it to receives the data you ask for, under that assistant's own terms.

## Removing access

- Remove a profile with the `auth_remove` tool, or delete its file from the folder above.
- Revoke the authorization at any time at <https://myaccount.google.com/permissions>.

## Google and YouTube

This software uses YouTube API Services. By using it you also agree to the [YouTube Terms of Service](https://www.youtube.com/t/terms), and Google handles your data under the [Google Privacy Policy](https://policies.google.com/privacy). Its use of information received from Google APIs follows the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

## Contact

Open an issue at <https://github.com/rafaelltlins/mcp-servers/issues>.
