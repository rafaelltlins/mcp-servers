import { spawn } from "node:child_process";

/** Opens the sign-in page in the default browser. The URL is also returned to the assistant as a fallback. */
export function openUrl(url: string): void {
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
