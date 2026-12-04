import assert from "node:assert/strict";
import test from "node:test";
import { MAX_AGENT_TOOL_SURFACE_JSON, normalizeAgentToolSurface } from "../../shared/agentToolSurface";
import { claudeToolSurface } from "./cliAgents/claude/replies";
import { AppServerTools } from "./cliAgents/codex/appServer/appServerTools";

test("Claude Code's system/init becomes its own tools and each MCP server with its state and tool count", () => {
  const surface = claudeToolSurface({
    type: "system", subtype: "init", cwd: "/work", session_id: "s-1",
    tools: ["Bash", "Read", "mcp__claude-in-chrome__navigate", "mcp__claude-in-chrome__computer", "mcp__claude_ai_Linear__get_issue", "mcp__claude_ai_Linear__list_issues"],
    mcp_servers: [{ name: "claude-in-chrome", status: "connected" }, { name: "claude.ai Linear", status: "connected" }, { name: "claude.ai Gmail", status: "needs-auth" }]
  }, "2026-12-04T09:00:00.000Z");
  assert.deepEqual(surface, {
    source: "claude-code", updatedAt: "2026-12-04T09:00:00.000Z", tools: ["Bash", "Read"],
    mcpServers: [
      { name: "claude-in-chrome", status: "connected", toolCount: 2 },
      { name: "claude.ai Linear", status: "connected", toolCount: 2 },
      { name: "claude.ai Gmail", status: "needs-auth" }
    ]
  });
});

test("a report too big to send is shortened, never dropped: own tool names to a count, then servers past what fits", () => {
  const tools = Array.from({ length: 300 }, (_, index) => `mcp__unknown_server_with_a_long_name__tool_number_${index}`);
  const mcpServers = Array.from({ length: 100 }, (_, index) => ({ name: `a server with a rather long name number ${index}`, status: "connected", toolCount: 40 }));
  const surface = normalizeAgentToolSurface({ source: "claude-code", updatedAt: "2026-12-04T09:00:00.000Z", tools, mcpServers });
  assert.ok(surface);
  assert.ok(JSON.stringify(surface).length <= MAX_AGENT_TOOL_SURFACE_JSON);
  assert.equal(surface.tools, undefined);
  assert.equal(surface.toolCount, 300);
  assert.equal(surface.mcpServers.length + (surface.moreServers ?? 0), 100);
});

function codexTools(answer: (serverName: string) => unknown) {
  const asked: Array<Record<string, unknown>> = [];
  const tools = new AppServerTools({ connection: { sendRequest: async (method: string, params: unknown) => {
    assert.equal(method, "mcpServerStatus/list");
    asked.push(params as Record<string, unknown>);
    return answer((params as { serverName: string }).serverName);
  } } } as never);
  const status = (name: string, value: string) => tools.handleNotification({ method: "mcpServer/startupStatus/updated", params: { threadId: "t-1", name, status: value } });
  return { tools, asked, status };
}

// Answers Codex 0.170.0 gave for these servers here.
const NODE_REPL = { data: [{ name: "node_repl", runtimeStatus: "connected", authStatus: "unsupported",
  tools: { js_reset: { name: "js_reset" }, js_add_node_module_dir: { name: "js_add_node_module_dir" }, turn_ended: { name: "turn_ended" }, js: { name: "js" } } }] };

test("Codex: the thread's servers as it started them, each ready one asked by its name only (never all servers at once)", async () => {
  const { tools, asked, status } = codexTools((name) => name === "node_repl" ? NODE_REPL : { data: [{ name, runtimeStatus: "connected", tools: {} }] });
  status("node_repl", "starting");
  status("clerk", "starting");
  status("webstorm", "starting");
  status("node_repl", "ready");
  status("webstorm", "failed");
  assert.equal(asked.length, 0, "read once no server is starting");
  status("clerk", "ready");
  const result = await tools.withSurface({ participant: {} as never, ok: true, content: "", sessionId: "t-1" });
  assert.deepEqual(asked.map((params) => [params.threadId, params.serverName, params.detail]), [["t-1", "clerk", "toolsAndAuthOnly"], ["t-1", "node_repl", "toolsAndAuthOnly"]]);
  assert.deepEqual(result.toolSurface?.mcpServers, [
    { name: "clerk", status: "connected" },
    { name: "node_repl", status: "connected", toolCount: 4 },
    { name: "webstorm", status: "failed" }
  ]);
  assert.equal((await tools.withSurface({ participant: {} as never, ok: true, content: "", sessionId: "other-thread" })).toolSurface, undefined);
});

test("Codex: a server it did not answer for is asked again with the next turn's end", async () => {
  let answered = false;
  const { tools, asked, status } = codexTools(() => answered ? NODE_REPL : undefined);
  status("node_repl", "starting");
  status("node_repl", "ready");
  const first = await tools.withSurface({ participant: {} as never, ok: true, content: "", sessionId: "t-1" });
  assert.deepEqual(first.toolSurface?.mcpServers, [{ name: "node_repl", status: "ready" }]);
  answered = true;
  const next = await tools.withSurface({ participant: {} as never, ok: true, content: "", sessionId: "t-1" });
  assert.equal(asked.length, 2);
  assert.deepEqual(next.toolSurface?.mcpServers, [{ name: "node_repl", status: "connected", toolCount: 4 }]);
});
