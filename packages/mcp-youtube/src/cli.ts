#!/usr/bin/env node
/**
 * Calls one tool of this server from a terminal or a script, without an MCP client:
 *
 *   mcp-youtube-call <tool> [json | @file.json]
 *   mcp-youtube-call --list
 *
 * The answer is the tool's JSON on stdout; the exit code is 1 when the tool reports an error.
 * Credentials come from the environment (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_API_KEY) or,
 * when missing there, from `credentials.env` in the profiles folder (one KEY=value per line), so a script
 * run by another program can use the profiles already authorized without copying secrets into it.
 * Signing in (auth_start) still needs an MCP client: it waits for the browser.
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { openUrl } from "./browser.js";
import { parseEnvFile } from "./envfile.js";
import { defaultHome } from "./profiles.js";
import { createServer } from "./server.js";

const KEYS = ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_API_KEY"] as const;

function credentials(home: string): Record<string, string | undefined> {
  const file = join(home, "credentials.env");
  const fromFile = existsSync(file) ? parseEnvFile(readFileSync(file, "utf8")) : {};
  const out: Record<string, string | undefined> = {};
  for (const key of KEYS) out[key] = process.env[key]?.trim() || fromFile[key] || undefined;
  return out;
}

function readArgs(arg: string | undefined): Record<string, unknown> {
  if (!arg) return {};
  const text = arg.startsWith("@") ? readFileSync(arg.slice(1), "utf8") : arg;
  const parsed: unknown = JSON.parse(text.replace(/^﻿/, ""));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The arguments must be a JSON object.");
  return parsed as Record<string, unknown>;
}

function textOf(result: Record<string, unknown>): string {
  const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
  return content.filter((p) => p.type === "text" && p.text !== undefined).map((p) => p.text).join("\n");
}

function isPending(text: string): boolean {
  try {
    return (JSON.parse(text) as { status?: string }).status === "pending";
  } catch {
    return false;
  }
}

async function main(argv: string[]): Promise<number> {
  const [tool, arg] = argv;
  if (!tool || tool === "--help" || tool === "-h") {
    console.error("Usage: mcp-youtube-call <tool> [json | @file.json]   |   mcp-youtube-call --list");
    return 2;
  }
  const home = defaultHome();
  const creds = credentials(home);
  const server = createServer({
    home,
    clientId: creds.YOUTUBE_CLIENT_ID,
    clientSecret: creds.YOUTUBE_CLIENT_SECRET,
    apiKey: creds.YOUTUBE_API_KEY,
    // Only a sign-in opens the browser; the link also goes to stderr in case no tab opens.
    openUrl: (url: string) => {
      console.error(`Sign-in page: ${url}`);
      openUrl(url);
    },
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "mcp-youtube-call", version: "1" });
  await client.connect(clientSide);
  try {
    if (tool === "--list") {
      const { tools } = await client.listTools();
      for (const t of tools) console.log(t.name);
      return 0;
    }
    const args = readArgs(arg);
    const result = await client.callTool({ name: tool, arguments: args });
    const text = textOf(result);
    if (tool === "auth_start" && !result.isError && isPending(text)) {
      // The sign-in listens on this process: keep it alive until the browser finishes (the window lasts 10 minutes).
      console.error("Waiting for the sign-in in the browser (up to 10 minutes)...");
      const until = Date.now() + 10 * 60 * 1000;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 3000));
        const status = await client.callTool({ name: "auth_status", arguments: { profile: args.profile } });
        const parsed = JSON.parse(textOf(status)) as { profiles?: unknown[]; pending?: unknown[] };
        if (!parsed.pending?.length) {
          console.log(textOf(status));
          return parsed.profiles?.length ? 0 : 1;
        }
      }
      console.error("The sign-in window expired. Run auth_start again.");
      return 1;
    }
    console.log(text);
    return result.isError ? 1 : 0;
  } finally {
    await client.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  },
);
