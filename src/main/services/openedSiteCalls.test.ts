import assert from "node:assert/strict";
import test from "node:test";
import type { ChatOpenedSite } from "../../shared/types";
import { applyAcpUpdate } from "./cliAgents/acp/acpUpdates";
import { claudeOpenedSites } from "./cliAgents/claude/replies";
import { AntigravityAcpProcess } from "./cliAgents/gemini/antigravityAcp";
import { grokToolActivity } from "./cliAgents/grok/grokAcpEvents";
import { geminiTranscriptStepReader } from "./geminiExec";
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
    // An address put together as the code runs is not known.
    ["node_repl", "js", { code: "await tab.goto(\"https://a.dev/\" + path); await tab.goto(`https://b.dev/${id}`)" }, []],
    ["node_repl", "js", { code: "await tab.goto(`https://a.dev/x`, { timeout: 5 })" }, [chrome("https://a.dev/x")]],
    // Playwright in the User's own Chrome, through its extension.
    ["playwright-extension", "browser_navigate", { url: "https://a.dev/" }, [chrome("https://a.dev/")]],
    // Words are no address: no card for a web search nobody made.
    ["claude-in-chrome", "navigate", { url: "reload" }, []],
    ["playwright", "browser_navigate", { url: "the pricing page" }, []],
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
  assert.deepEqual(sitesOpenedByAntigravityCall("call_mcp_tool", { server: "playwright", tool: "browser_navigate", arguments: { url: "https://a.dev/" } }), [{ url: "https://a.dev/", via: "browser" }]);
  // A tool loaded up front goes by its own name, its arguments as JSON text.
  assert.deepEqual(sitesOpenedByAntigravityCall("mcp_chrome-devtools_navigate_page", { url: "\"https://a.dev/\"" }), [chrome("https://a.dev/")]);
  assert.deepEqual(sitesOpenedByAntigravityCall("mcp_accord_agents_app_browser_navigate", { url: "https://a.dev/" }), []);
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

test("Antigravity's and Grok's site counts once its call completes, though that update has no arguments, and never when it failed", () => {
  const antigravity = (update: Record<string, unknown>, previous: Parameters<typeof grokToolActivity>[1]) =>
    AntigravityAcpProcess.prototype["toolActivity"].call({ launch: { repoPath: "/repo" } } as never, update, previous);
  const agy = { name: "mcp_playwright-extension_browser_navigate" };
  const grok = { title: "Open a page", rawInput: { variant: "UseTool", tool_name: "chrome-devtools__new_page", tool_input: { url: "https://a.dev/" } } };
  for (const [toolActivity, start, end] of [
    [antigravity, { ...agy, rawInput: { url: "https://a.dev/" } }, agy],
    [grokToolActivity, grok, { title: "Open a page" }]
  ] as const) {
    for (const [status, sites] of [["completed", [chrome("https://a.dev/")]], ["failed", []]] as const) {
      const opened: ChatOpenedSite[] = [];
      const turn = { text: "", activity: new Map(), onOutput: (event: { openedSite?: ChatOpenedSite }) => { if (event.openedSite) opened.push(event.openedSite); } } as never;
      applyAcpUpdate(turn, "tool_call", { toolCallId: "c", status: "in_progress", ...start }, toolActivity);
      assert.deepEqual(opened, []);
      applyAcpUpdate(turn, "tool_call_update", { toolCallId: "c", status, ...end }, toolActivity);
      assert.deepEqual(opened, sites);
    }
  }
});

test("Antigravity's print mode names the site a call opened once its executed step says it ran", () => {
  const read = geminiTranscriptStepReader("c", "/repo");
  const open = (step: number, url: string) =>
    read(JSON.stringify({ step_index: step, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "open_browser_url", args: { Url: JSON.stringify(url) } }] }));
  assert.equal(open(1, "https://a.dev/").some((update) => "openedSites" in update), false);
  assert.deepEqual(read(JSON.stringify({ step_index: 2, type: "GENERIC", status: "DONE" })), [{ openedSites: [chrome("https://a.dev/")] }]);
  open(3, "https://b.dev/");
  assert.equal(read(JSON.stringify({ step_index: 4, type: "GENERIC", status: "ERROR", error: "no browser" })).some((update) => "openedSites" in update), false);
});
