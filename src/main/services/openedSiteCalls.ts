import { browserPageAddress, browserSite, withoutSignIn } from "../../shared/browser";
import type { ChatOpenedSite } from "../../shared/types";
import { asRecord, stringField } from "./cliAgents/runs/records";
import { APP_MCP_SERVER, antigravityArgument, antigravityMcpCall } from "./cliToolActivity";

/** Tools of browser MCP servers that open a page: Claude in Chrome's
 *  `navigate`, Chrome DevTools' `navigate_page` and `new_page`, Playwright's
 *  `browser_navigate`. */
const NAVIGATION = "(?:browser_)?(?:navigate|navigate_page|new_page)";
const NAVIGATION_TOOL = new RegExp(`^${NAVIGATION}$`);
/** Codex drives Chrome with code of its own (its `node_repl` server). */
const CODEX_BROWSER_SERVER = "node_repl";
/** An address written whole: one the code puts together as it runs
 *  (`"https://a.dev/" + path`, a template's `${path}`) is not known here. */
const CODE_NAVIGATION = /\.goto\(\s*(?:(["'])(https?:\/\/[^"'`\s]+)\1|`(https?:\/\/(?:(?!\$\{)[^`\s])+)`)\s*[,)]/g;
/** Servers that drive the User's own Chrome: Claude in Chrome, Chrome
 *  DevTools, and Playwright through its extension, under the name Codex
 *  members add it (docs/chat-roles-and-participants.md, "Codex and Chrome"). */
const CHROME_SERVER = /chrome|playwright-extension/i;
/** A browser tool as Antigravity names one it loads up front:
 *  `mcp_<server>_<tool>`. A server's name may hold `_` too, so the tool is
 *  known by its own name. */
const ANTIGRAVITY_BROWSER_TOOL = new RegExp(`^mcp_(.+?)_(${NAVIGATION}|browser_batch|js)$`);

/** Words that are no address ("back", "forward", "reload") open nothing. */
function site(address: string | undefined, via: ChatOpenedSite["via"]): ChatOpenedSite[] {
  const url = address ? browserPageAddress(address) : undefined;
  return url && browserSite(url) ? [{ url: withoutSignIn(url), via }] : [];
}

/** The sites one MCP call of a member opened. The app's own browser says so
 *  itself (BrowserTools): its calls give none here. */
export function sitesOpenedByMcpCall(server: string | undefined, tool: string | undefined, args: unknown): ChatOpenedSite[] {
  const input = asRecord(args);
  if (!server || !tool || !input || server === APP_MCP_SERVER) return [];
  if (server === CODEX_BROWSER_SERVER) {
    return [...(stringField(input, "code") ?? "").matchAll(CODE_NAVIGATION)].flatMap((match) => site(match[2] ?? match[3], "chrome"));
  }
  if (tool === "browser_batch" && Array.isArray(input.actions)) {
    return input.actions.flatMap((action) => {
      const call = asRecord(action);
      return call ? sitesOpenedByMcpCall(server, stringField(call, "name"), call.input) : [];
    });
  }
  return NAVIGATION_TOOL.test(tool) ? site(stringField(input, "url"), CHROME_SERVER.test(server) ? "chrome" : "browser") : [];
}

/** The same for a call of Antigravity's, whose own browser is Chrome. */
export function sitesOpenedByAntigravityCall(name: string, args: Record<string, unknown> | undefined): ChatOpenedSite[] {
  if (name === "open_browser_url") {
    const url = antigravityArgument(args, "Url") ?? antigravityArgument(args, "url");
    return site(typeof url === "string" ? url : undefined, "chrome");
  }
  if (name === "call_mcp_tool") {
    const call = antigravityMcpCall(args);
    return sitesOpenedByMcpCall(call?.server, call?.tool, call?.input);
  }
  // The app's own `app_browser_navigate` ends as Playwright's tool does.
  if (name.startsWith(`mcp_${APP_MCP_SERVER}_`)) return [];
  const [, server, tool] = ANTIGRAVITY_BROWSER_TOOL.exec(name) ?? [];
  // Another tool's arguments may be whole files: they are not read.
  if (!server) return [];
  return sitesOpenedByMcpCall(server, tool, Object.fromEntries(Object.keys(args ?? {}).map((key) => [key, antigravityArgument(args, key)])));
}

/** The same for an MCP call of Grok's, named `server__tool` (grokMcpToolName). */
export function sitesOpenedByGrokCall(name: string | undefined, input: unknown): ChatOpenedSite[] {
  const [, server, tool] = /^(.+?)__(.+)$/.exec(name ?? "") ?? [];
  return sitesOpenedByMcpCall(server, tool, input);
}
