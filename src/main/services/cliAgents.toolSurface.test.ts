import assert from "node:assert/strict";
import test from "node:test";
import { MAX_AGENT_TOOL_SURFACE_JSON, normalizeAgentToolSurface } from "../../shared/agentToolSurface";
import type { Conversation } from "../../shared/types";
import { agentToolSurfaceByParticipant, saveLateToolSurface, updateParticipantToolSurface } from "./chat/members/toolSurfaces";
import { chatDependencies, chatParts } from "./chat/test/chatParts";
import { chatConversation, chatParticipant, testService } from "./chat/test/permissionFixtures";
import { ClaudeReplyFlow } from "./cliAgents/claude/claudeReplyFlow";
import { claudeToolSurface, newClaudeWarmReply, noteClaudeToolContext } from "./cliAgents/claude/replies";
import { followClaudePendingServers } from "./cliAgents/claude/pendingServers";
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
  // Saving and reading re-normalizes the shortened report: toolCount must survive.
  assert.deepEqual(normalizeAgentToolSurface(surface), surface);
});

test("every app connected in ChatGPT is reported while the report fits", () => {
  const apps = Array.from({ length: 130 }, (_, index) => ({ name: `App ${index}`, toolCount: 1 }));
  const surface = normalizeAgentToolSurface({ source: "codex-cli", updatedAt: "2026-12-22T09:00:00.000Z", mcpServers: [{ name: "codex_apps", status: "connected", toolCount: 130, apps }] });
  assert.equal(surface?.mcpServers[0]?.apps?.length, 130);
});

test("updateParticipantToolSurface keeps a near-limit report within MAX_AGENT_TOOL_SURFACE_JSON and rejects unbounded updatedAt", () => {
  assert.equal(normalizeAgentToolSurface({ source: "codex-cli", updatedAt: "x".repeat(9_000), mcpServers: [] }), undefined);
  const filler = Array.from({ length: 100 }, (_, index) => ({ name: `server-${String(index).padStart(2, "0")}-${"a".repeat(60)}`, status: "connected", toolCount: 1 }));
  // Start with a 1-char updatedAt so stamping a 24-char ISO timestamp grows the JSON past 8192 unless re-shortened.
  const tight = normalizeAgentToolSurface({ source: "codex-cli", updatedAt: "1", mcpServers: filler });
  assert.ok(tight);
  const conversation = { metadata: {} } as unknown as Conversation;
  updateParticipantToolSurface(conversation, "p-1", tight);
  const stored = (conversation.metadata.agentToolSurfaceByParticipant as Record<string, unknown>)["p-1"];
  assert.ok(stored);
  assert.ok(JSON.stringify(stored).length <= MAX_AGENT_TOOL_SURFACE_JSON);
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

test("Codex: a sign-in that ran out is not a failure, and codex_apps and plugin servers say what they are", async () => {
  const { tools, status } = codexTools((name) => name === "codex_apps"
    ? { data: [{ name, runtimeStatus: "connected", pluginId: null, tools: {
      a: { _meta: { connector_name: "Vercel" } }, b: { _meta: { connector_name: "Figma" } }, c: { _meta: { connector_name: "Vercel" } } } }] }
    : { data: [{ name, runtimeStatus: "connected", pluginId: "build-ios-apps@openai", tools: { a: {} } }] });
  status("codex_apps", "ready");
  status("xcodebuildmcp", "ready");
  tools.handleNotification({ method: "mcpServer/startupStatus/updated", params: { threadId: "t-1", name: "polar", status: "failed", failureReason: "reauthenticationRequired" } });
  status("webstorm", "failed");
  const result = await tools.withSurface({ participant: {} as never, ok: true, content: "", sessionId: "t-1" });
  assert.deepEqual(result.toolSurface?.mcpServers, [
    { name: "codex_apps", status: "connected", toolCount: 3, apps: [{ name: "Figma", toolCount: 1 }, { name: "Vercel", toolCount: 2 }] },
    { name: "polar", status: "authenticationRequired" },
    { name: "webstorm", status: "failed" },
    { name: "xcodebuildmcp", status: "connected", toolCount: 1, plugin: "build-ios-apps@openai" }
  ]);
});

test("Claude Code: servers pending at system/init are asked about until none is", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const toolContext: Parameters<typeof followClaudePendingServers>[0] = {};
  const answers = ["pending", "connected"];
  let asked = 0;
  const noteLine = followClaudePendingServers(toolContext, async () => {
    const status = answers[asked++];
    return { subtype: "success", response: { mcpServers: [{ name: "claude.ai Linear", status, ...(status === "connected" ? { tools: [{}, {}] } : {}) }] } };
  }, () => true);
  noteClaudeToolContext({ tools: ["Bash"], mcp_servers: [{ name: "claude.ai Linear", status: "pending" }] }, toolContext);
  noteLine();
  noteLine();
  for (let look = 0; look < 6; look += 1) {
    context.mock.timers.tick(20_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(asked, 2);
  assert.deepEqual(toolContext.toolSurface?.mcpServers, [{ name: "claude.ai Linear", status: "connected", toolCount: 2 }]);
});

test("Claude Code: an answer asked for before a new system/init does not touch the new report", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const toolContext: Parameters<typeof followClaudePendingServers>[0] = {};
  const waiting: Array<(status: string) => void> = [];
  const changed: string[] = [];
  const noteLine = followClaudePendingServers(toolContext, () => new Promise((resolve) => {
    waiting.push((status) => resolve({ subtype: "success", response: { mcpServers: [{ name: "slow", status }] } }));
  }), () => true, (surface) => changed.push(surface.mcpServers[0]?.status ?? ""));
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const start = () => { noteClaudeToolContext({ tools: [], mcp_servers: [{ name: "slow", status: "pending" }] }, toolContext); noteLine(); };
  start();
  context.mock.timers.tick(1_000);
  await settle();
  assert.equal(waiting.length, 1);
  start();
  // A reply that ended now holds this report; its turn has yet to save it.
  const held = toolContext.toolSurface;
  waiting[0]?.("failed");
  await settle();
  assert.equal(toolContext.toolSurface?.mcpServers[0]?.status, "pending");
  context.mock.timers.tick(1_000);
  await settle();
  assert.equal(waiting.length, 2, "one look at a time");
  waiting[1]?.("connected");
  await settle();
  assert.equal(held?.mcpServers[0]?.status, "connected");
  assert.deepEqual(changed, ["connected"]);
});

test("a report that changed after its reply is saved while the member runs that session, and is no activity in the chat", async () => {
  const member = chatParticipant("claude-code");
  const { service, storage } = testService({ conversation: chatConversation([member], { participantSessions: [{ participantId: member.id, sessionId: "s-2" }] }) });
  const updatedAt = storage.current.updatedAt;
  const save = async (sessionId: string, status: string) => {
    saveLateToolSurface(chatParts(service), chatDependencies(service), { conversationId: storage.current.id, participantId: member.id, sessionId },
      { source: "claude-code", updatedAt: "2026-12-22T09:00:00.000Z", mcpServers: [{ name: "slow", status }] });
    await chatParts(service).store.withSavedChat({ ...storage.current }, async () => undefined);
    await chatParts(service).store.waitForQueuedSave(storage.current.id);
    return agentToolSurfaceByParticipant(storage.current)[member.id]?.mcpServers[0]?.status;
  };
  assert.equal(await save("s-1", "failed"), undefined, "a session the member has left");
  assert.equal(await save("s-2", "connected"), "connected");
  assert.equal(storage.current.updatedAt, updatedAt);
});

test("Codex: a server that started again is read again, and an answer from before it did is dropped", async () => {
  const answers: Array<(app: string) => void> = [];
  const { tools, status } = codexTools(() => new Promise((resolve) => {
    answers.push((app) => resolve({ data: [{ name: "codex_apps", runtimeStatus: "connected", tools: { a: { _meta: { connector_name: app } } } }] }));
  }));
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const report = async () => (await tools.withSurface({ participant: {} as never, ok: true, content: "", sessionId: "t-1" })).toolSurface?.mcpServers;
  const apps = (name: string) => [{ name: "codex_apps", status: "connected", toolCount: 1, apps: [{ name, toolCount: 1 }] }];
  status("codex_apps", "ready");
  answers[0]?.("Figma");
  await settle();
  assert.deepEqual(await report(), apps("Figma"));
  status("codex_apps", "ready");
  assert.equal(answers.length, 1, "said again unchanged: nothing to ask");

  status("codex_apps", "starting");
  assert.deepEqual(await report(), [{ name: "codex_apps", status: "starting" }]);
  status("codex_apps", "ready");
  status("codex_apps", "starting");
  status("codex_apps", "ready");
  answers[1]?.("Figma");
  await settle();
  answers[2]?.("GitHub");
  await settle();
  assert.deepEqual(await report(), apps("GitHub"));
});

test("Codex: a plugin's server that fails is still the plugin's, and one not signed in needs a sign-in", async () => {
  const { tools, status } = codexTools((name) => ({ data: [name === "notion"
    ? { name, runtimeStatus: "failed", authStatus: "notLoggedIn", tools: {} }
    : { name, runtimeStatus: "connected", pluginId: "build-ios-apps@openai", tools: { a: {} } }] }));
  const report = async () => (await tools.withSurface({ participant: {} as never, ok: true, content: "", sessionId: "t-1" })).toolSurface?.mcpServers;
  status("notion", "ready");
  status("xcodebuildmcp", "ready");
  assert.deepEqual(await report(), [
    { name: "notion", status: "needs-auth" },
    { name: "xcodebuildmcp", status: "connected", toolCount: 1, plugin: "build-ios-apps@openai" }
  ]);
  status("xcodebuildmcp", "failed");
  assert.deepEqual((await report())?.[1], { name: "xcodebuildmcp", status: "failed", plugin: "build-ios-apps@openai" });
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

test("Codex: a child subagent thread's startup notifications do not clobber the main thread's tool surface", async () => {
  const asked: Array<Record<string, unknown>> = [];
  const tools = new AppServerTools({
    thread: { threadId: "t-main" },
    connection: {
      sendRequest: async (_method: string, params: unknown) => {
        asked.push(params as Record<string, unknown>);
        return NODE_REPL;
      }
    }
  } as never);
  tools.handleNotification({ method: "mcpServer/startupStatus/updated", params: { threadId: "t-main", name: "node_repl", status: "ready" } });
  const beforeSubagent = await tools.withSurface({ participant: {} as never, ok: true, content: "", sessionId: "t-main" });
  assert.deepEqual(beforeSubagent.toolSurface?.mcpServers, [{ name: "node_repl", status: "connected", toolCount: 4 }]);

  // Native subagent starts in a child thread on the same app-server process.
  tools.handleNotification({ method: "mcpServer/startupStatus/updated", params: { threadId: "t-subagent", name: "node_repl", status: "starting" } });
  tools.handleNotification({ method: "mcpServer/startupStatus/updated", params: { threadId: "t-subagent", name: "node_repl", status: "ready" } });

  const afterSubagent = await tools.withSurface({ participant: {} as never, ok: true, content: "", sessionId: "t-main" });
  assert.deepEqual(afterSubagent.toolSurface?.mcpServers, [{ name: "node_repl", status: "connected", toolCount: 4 }]);
  assert.deepEqual(asked.map((params) => params.threadId), ["t-main"]);
});

test("Codex: a status update arriving mid-read is not overwritten by the stale read, and a slow starting server still reports ready ones", async () => {
  let releaseFirstRead!: () => void;
  let calls = 0;
  const tools = new AppServerTools({
    connection: {
      sendRequest: async (_method: string, params: unknown) => {
        calls += 1;
        const name = (params as { serverName: string }).serverName;
        if (calls === 1) {
          await new Promise<void>((resolve) => { releaseFirstRead = resolve; });
        }
        return name === "node_repl" ? NODE_REPL : { data: [{ name, runtimeStatus: "connected", tools: {} }] };
      }
    }
  } as never);
  const status = (name: string, value: string) =>
    tools.handleNotification({ method: "mcpServer/startupStatus/updated", params: { threadId: "t-1", name, status: value } });

  status("node_repl", "ready");
  // While the first read for node_repl is in flight, clerk also becomes ready.
  status("clerk", "ready");
  const pending = tools.withSurface({ participant: {} as never, ok: true, content: "", sessionId: "t-1" });
  releaseFirstRead();
  const result = await pending;
  assert.deepEqual(result.toolSurface?.mcpServers, [
    { name: "clerk", status: "connected" },
    { name: "node_repl", status: "connected", toolCount: 4 }
  ]);

  // Separate thread with one slow server stuck in starting: turn end still reports what Codex sent.
  const slowAsked: unknown[] = [];
  const slowTools = new AppServerTools({
    connection: { sendRequest: async (_m: string, p: unknown) => { slowAsked.push(p); return NODE_REPL; } }
  } as never);
  slowTools.handleNotification({ method: "mcpServer/startupStatus/updated", params: { threadId: "t-2", name: "node_repl", status: "starting" } });
  slowTools.handleNotification({ method: "mcpServer/startupStatus/updated", params: { threadId: "t-2", name: "slow_mcp", status: "starting" } });
  slowTools.handleNotification({ method: "mcpServer/startupStatus/updated", params: { threadId: "t-2", name: "node_repl", status: "ready" } });
  const partial = await slowTools.withSurface({ participant: {} as never, ok: true, content: "", sessionId: "t-2" });
  assert.equal(slowAsked.length, 0);
  assert.deepEqual(partial.toolSurface?.mcpServers, [
    { name: "node_repl", status: "ready" },
    { name: "slow_mcp", status: "starting" }
  ]);
});

test("Claude warm step that errors after system/init still carries the reported tool surface", async () => {
  const flow = new ClaudeReplyFlow({
    claudeSettings: { withClaudePermissionDenialWarning: (result: unknown) => result },
    cliRuns: {
      failed: (participant: unknown, error: Error, durationMs: number) => ({ participant, ok: false, content: "", error: error.message, durationMs }),
      writeDebugLog: async () => undefined
    },
    sessionLogs: {}
  } as never);
  const participant = { id: "p-1", kind: "claude-code", label: "@claude" } as never;
  const toolContext = {};
  noteClaudeToolContext({
    type: "system", subtype: "init",
    tools: ["Bash", "mcp__chrome__navigate"],
    mcp_servers: [{ name: "chrome", status: "connected" }]
  }, toolContext);
  let resolved: { ok: boolean; toolSurface?: unknown } | undefined;
  const reply = newClaudeWarmReply({
    written: true,
    sessionId: "s-1",
    resolve: (result) => { resolved = result; },
    reject: (error) => { throw error; }
  });
  const state = {
    active: reply,
    replies: [reply],
    stepActive: true,
    toolContext,
    backgroundTasks: new Map(),
    backgroundTaskOrigins: new Map(),
    pendingNotices: [],
    cancelRequests: new Map()
  } as never;
  const hooks = { flush: () => undefined, settled: () => undefined, markUnusable: () => undefined, markUnusableIfIdle: () => undefined } as never;
  flow.finishClaudeWarmStep({ type: "result", is_error: true, result: "rate limit" }, { type: "result", is_error: true, result: "rate limit" }, state, participant, "s-1", hooks);
  assert.equal(resolved?.ok, false);
  assert.deepEqual((resolved?.toolSurface as { mcpServers?: unknown } | undefined)?.mcpServers, [{ name: "chrome", status: "connected", toolCount: 1 }]);
});
