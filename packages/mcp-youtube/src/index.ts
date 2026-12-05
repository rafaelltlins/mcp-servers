#!/usr/bin/env node
import { spawn } from "node:child_process";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { defaultHome } from "./profiles.js";
import { createServer } from "./server.js";

/** Opens the sign-in page in the default browser. The URL is also returned to the assistant as a fallback. */
function openUrl(url: string): void {
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => console.error("Could not open the browser; the sign-in URL was returned instead."));
  child.unref();
}

const server = createServer({
  home: defaultHome(),
  clientId: process.env.YOUTUBE_CLIENT_ID,
  clientSecret: process.env.YOUTUBE_CLIENT_SECRET,
  apiKey: process.env.YOUTUBE_API_KEY || undefined,
  openUrl,
});

// stdout carries the protocol, so diagnostics must only go to stderr.
server.connect(new StdioServerTransport()).catch((error: unknown) => {
  console.error("Failed to start mcp-youtube:", error);
  process.exit(1);
});
