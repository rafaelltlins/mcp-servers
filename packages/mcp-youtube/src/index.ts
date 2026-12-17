#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { openUrl } from "./browser.js";
import { defaultHome } from "./profiles.js";
import { createServer } from "./server.js";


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
