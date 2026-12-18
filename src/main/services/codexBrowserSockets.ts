import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

/** Where the ChatGPT for Chrome extension's host listens on macOS and Linux
 *  (ChatGPT.app's browser plugin 26.1215; a named pipe on Windows). */
const BROWSER_SOCKET_FOLDER = "/tmp/codex-browser-use";
const ALLOWED_SOCKETS_KEY = "NODE_REPL_SANDBOX_ALLOWED_UNIX_SOCKETS";

/**
 * The `-c` that lets a Codex member reach Chrome. ChatGPT.app writes a
 * `node_repl` server into config.toml whose browser service talks to the
 * extension through its sockets; Codex runs it in its sandbox with the
 * network off, which shuts them, and node_repl's own variable lets them
 * through (`--allow-unix-socket`). ChatGPT.app's `cua_repl` reaches Chrome
 * only inside that app, which hands its own Codex a signed browser access.
 * Codex 0.177.4, ChatGPT.app 26.1215: Chrome found with it, none without.
 * Only when her config has that server (a `-c` into a server it lacks stops
 * Codex: "invalid transport") and does not name the variable itself; a
 * dotted `-c` adds the key and keeps the table's other entries.
 */
export function codexBrowserSocketOverrides(config: string, platform: NodeJS.Platform): string[] {
  const hasNodeRepl = /^\s*\[\s*mcp_servers\s*\.\s*(["']?)node_repl\1\s*\]/m.test(config);
  return platform !== "win32" && hasNodeRepl && !config.includes(ALLOWED_SOCKETS_KEY)
    ? [`mcp_servers.node_repl.env.${ALLOWED_SOCKETS_KEY}="${BROWSER_SOCKET_FOLDER}"`]
    : [];
}

/** The `-c` overrides every launch of this computer's Codex takes, from the
 *  config.toml the process reads (`CODEX_HOME` of its environment). */
export async function codexLaunchConfigOverrides(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<string[]> {
  const codexHome = env.CODEX_HOME?.trim() || path.join(env.HOME?.trim() || homedir(), ".codex");
  const config = await readFile(path.join(codexHome, "config.toml"), "utf8").catch(() => "");
  return codexBrowserSocketOverrides(config, platform);
}
