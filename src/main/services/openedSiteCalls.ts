import { browserAddress, browserSite } from "../../shared/browser";
import type { ChatOpenedSite } from "../../shared/types";
import { asRecord, stringField } from "./cliAgents/runs/records";
import { APP_MCP_SERVER, antigravityArgument } from "./cliToolActivity";

/** Tools of browser MCP servers that open a page: Claude in Chrome's
 *  `navigate`, Chrome DevTools' `navigate_page` and `new_page`, Playwright's
 *  `browser_navigate`. */
const NAVIGATION_TOOL = /^(?:browser_)?(?:navigate|navigate_page|new_page)$/;
/** Codex drives Chrome with code of its own (its `node_repl` server). */
const CODEX_BROWSER_SERVER = "node_repl";
const CODE_NAVIGATION = /\.goto\(\s*(["'`])(https?:\/\/[^"'`\s]+)\1/g;

function site(address: string | undefined, via: ChatOpenedSite["via"]): ChatOpenedSite[] {
  // "back" and "forward" open nothing new.
  const url = address && !/^(?:back|forward)$/i.test(address.trim()) ? browserAddress(address) : undefined;
  return url && browserSite(url) ? [{ url, via }] : [];
}

/** The sites one MCP call of a member opened. The app's own browser says so
 *  itself (BrowserTools): its calls give none here. */
export function sitesOpenedByMcpCall(server: string | undefined, tool: string | undefined, args: unknown): ChatOpenedSite[] {
  const input = asRecord(args);
  if (!server || !tool || !input || server === APP_MCP_SERVER) return [];
  if (server === CODEX_BROWSER_SERVER) {
    return [...(stringField(input, "code") ?? "").matchAll(CODE_NAVIGATION)].flatMap((match) => site(match[2], "chrome"));
  }
  if (tool === "browser_batch" && Array.isArray(input.actions)) {
    return input.actions.flatMap((action) => {
      const call = asRecord(action);
      return call ? sitesOpenedByMcpCall(server, stringField(call, "name"), call.input) : [];
    });
  }
  return NAVIGATION_TOOL.test(tool) ? site(stringField(input, "url"), /chrome/i.test(server) ? "chrome" : "browser") : [];
}

/** The same for a call of Antigravity's, whose own browser is Chrome. */
export function sitesOpenedByAntigravityCall(name: string, args: Record<string, unknown> | undefined): ChatOpenedSite[] {
  const text = (key: string): string | undefined => {
    const value = antigravityArgument(args, key);
    return typeof value === "string" ? value : undefined;
  };
  if (name === "open_browser_url") return site(text("Url") ?? text("url"), "chrome");
  return name === "call_mcp_tool" ? sitesOpenedByMcpCall(text("ServerName"), text("ToolName"), antigravityArgument(args, "Arguments")) : [];
}
