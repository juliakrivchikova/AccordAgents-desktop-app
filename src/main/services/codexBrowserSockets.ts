import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { commandEnvironment } from "./command";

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
 *  config.toml the process reads (`CODEX_HOME` of its environment, built from
 *  the run's extra environment). */
export async function codexLaunchConfigOverrides(extraEnv: NodeJS.ProcessEnv | undefined, platform: NodeJS.Platform = process.platform): Promise<string[]> {
  const env = commandEnvironment(extraEnv);
  const codexHome = env.CODEX_HOME?.trim() || path.join(env.HOME?.trim() || homedir(), ".codex");
  const config = await readFile(path.join(codexHome, "config.toml"), "utf8").catch(() => "");
  return codexBrowserSocketOverrides(config, platform);
}

/** How a Codex member reaches Chrome (the User chose this path, 2026-12-19):
 *  ChatGPT.app's `cua_repl` works only inside ChatGPT.app, which hands its own
 *  Codex a signed browser access; the `node_repl` server ChatGPT.app writes into
 *  config.toml reaches the extension once the app lets its sockets through
 *  (codexBrowserSocketOverrides). The plugin's folder changes with every
 *  ChatGPT.app update, so the member reads it from config.toml each time.
 *  Without it the member offers Playwright, never another member (the User,
 *  2026-12-19: Claude is not everyone's). */
export function codexBrowserInstructions(): string[] {
  return [
    "Chrome (Codex in AccordAgents):",
    "- `cua_repl` cannot reach Chrome outside ChatGPT.app; drive Chrome with the `js` tool of your `node_repl` MCP server. The `browser` entry of `NODE_REPL_TRUSTED_SERVICES` in `[mcp_servers.node_repl.env]` of your Codex `config.toml` (`$CODEX_HOME`, by default `~/.codex`) is a file in the browser plugin's `scripts` folder; `browser-client.mjs` is next to it. In `js`: `const { setupBrowserRuntime } = await import(\"<that folder>/browser-client.mjs\"); const agent = await setupBrowserRuntime(); const chrome = await agent.browsers.get(\"chrome\"); nodeRepl.write(await chrome.documentation());`, read that documentation whole, then work in tabs you open (`chrome.tabs.new()`).",
    "- No `node_repl` server, no such entry, or no Chrome (`agent.browsers.list()` is empty): tell User plainly that her Chrome is not reachable through ChatGPT here, and offer her both Playwright ways to choose from (never another member): a) if you have a Playwright MCP server, at once, in its own browser window without her site logins; b) her own Chrome with her logins: she installs the Playwright Extension once (https://chromewebstore.google.com/detail/mmlmfjhmonkocbjadbfplnigmagldckm); once she says yes, you run `codex mcp add playwright-extension -- npx @playwright/mcp@latest --extension`, she restarts you (Restart in AccordAgents) and approves each connection in Chrome."
  ];
}
