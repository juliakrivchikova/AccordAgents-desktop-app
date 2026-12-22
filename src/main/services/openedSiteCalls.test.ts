import assert from "node:assert/strict";
import test from "node:test";
import type { ChatOpenedSite } from "../../shared/types";
import { claudeOpenedSites } from "./cliAgents/claude/replies";
import { sitesOpenedByAntigravityCall, sitesOpenedByMcpCall } from "./openedSiteCalls";

const chrome = (url: string): ChatOpenedSite => ({ url, via: "chrome" });

test("the browser calls of each CLI's own tools name the sites they open; no other call does", () => {
  const calls: Array<[server: string, tool: string, args: unknown, sites: ChatOpenedSite[]]> = [
    ["claude-in-chrome", "navigate", { url: "linear.app/team", tabId: 1 }, [chrome("https://linear.app/team")]],
    ["claude-in-chrome", "navigate", { url: "back" }, []],
    ["claude-in-chrome", "browser_batch", { actions: [{ name: "navigate", input: { url: "https://a.dev/" } }, { name: "computer", input: { action: "screenshot" } }, null, { name: "navigate", input: { url: "https://b.dev/" } }] }, [chrome("https://a.dev/"), chrome("https://b.dev/")]],
    ["chrome-devtools", "new_page", { url: "https://a.dev/" }, [chrome("https://a.dev/")]],
    ["chrome-devtools", "navigate_page", { type: "reload" }, []],
    ["playwright", "browser_navigate", { url: "https://a.dev/" }, [{ url: "https://a.dev/", via: "browser" }]],
    ["playwright", "browser_navigate_back", {}, []],
    ["node_repl", "js", { code: "await tab.goto(\"https://a.dev/x\"); await tab.goto('https://b.dev')" }, [chrome("https://a.dev/x"), chrome("https://b.dev/")]],
    ["node_repl", "js", { code: "await tab.goto(url)" }, []],
    // The app's browser says itself what it opened.
    ["accord_agents", "browser_navigate", { url: "https://a.dev/" }, []],
    ["claude-in-chrome", "navigate", { url: "javascript:alert(1)" }, []],
    ["claude-in-chrome", "navigate", undefined, []],
    ["linear", "get_issue", { url: "https://linear.app/x" }, []]
  ];
  for (const [server, tool, args, sites] of calls) assert.deepEqual(sitesOpenedByMcpCall(server, tool, args), sites, `${server} ${tool} ${JSON.stringify(args)}`);
  assert.deepEqual(sitesOpenedByAntigravityCall("open_browser_url", { Url: "https://a.dev/" }), [chrome("https://a.dev/")]);
  assert.deepEqual(sitesOpenedByAntigravityCall("call_mcp_tool", { ServerName: "chrome-devtools", ToolName: "new_page", Arguments: { url: "https://a.dev/" } }), [chrome("https://a.dev/")]);
  assert.deepEqual(sitesOpenedByAntigravityCall("read_url_content", { Url: "https://a.dev/" }), []);
});

test("Claude's site counts once its call has answered, and never when the call failed", () => {
  const context: Parameters<typeof claudeOpenedSites>[1] = {};
  const call = (id: string, url: string) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "mcp__claude-in-chrome__navigate", input: { url } }] } });
  const answer = (id: string, is_error?: boolean) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error }] } });
  assert.deepEqual(claudeOpenedSites(call("1", "https://a.dev/"), context), []);
  assert.deepEqual(claudeOpenedSites(call("2", "https://b.dev/"), context), []);
  assert.deepEqual(claudeOpenedSites(answer("2", true), context), []);
  assert.deepEqual(claudeOpenedSites(answer("1"), context), [chrome("https://a.dev/")]);
  assert.deepEqual(claudeOpenedSites(answer("1"), context), []);
});
