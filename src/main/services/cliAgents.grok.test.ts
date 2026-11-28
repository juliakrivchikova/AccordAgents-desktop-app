import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ParticipantConfig } from "../../shared/types";
import { defaultChatAgentPermissions } from "../../shared/agentPermissions";
import { applyChatAccessOptionById, chatAccessOptions, selectedChatAccessOption } from "../../shared/chatAccessModes";
import { classifyGrokAuth } from "./cliReadiness";
import { prepareCodexApproval, codexApprovalCancellationResult } from "./codexApprovals";
import { grokLaunchArgs, grokMcpServers } from "./cliAgents/grok/grokLaunch";
import { grokModelCatalog, grokStartAccess, parseGrokModelList } from "./cliAgents/grok/grokModels";
import { GrokAcpProcess } from "./cliAgents/grok/grokAcpProcess";
import type { CliAgentRunOptions, WarmAgentEntry } from "./cliAgents/types";

const participant: ParticipantConfig = { id: "grok-1", label: "Grok", kind: "grok-cli", enabled: true } as ParticipantConfig;

function access(id: string, extra: Partial<ReturnType<typeof defaultChatAgentPermissions>> = {}): CliAgentRunOptions {
  const applied = applyChatAccessOptionById("grok-cli", id, { ...defaultChatAgentPermissions(), ...extra });
  return { agentMode: applied.agentMode, permissions: applied.permissions };
}

test("Grok's own modes launch grok agent with its own flags", () => {
  assert.deepEqual(chatAccessOptions("grok-cli").map((option) => option.label), ["Normal", "Plan", "Auto-review", "Always-approve"]);
  assert.deepEqual(grokLaunchArgs("chat", access("default")), ["--permission-mode", "default", "agent", "stdio"]);
  assert.deepEqual(grokLaunchArgs("chat", access("plan")), ["--permission-mode", "plan", "agent", "stdio"]);
  assert.deepEqual(grokLaunchArgs("chat", access("auto-review")), ["--permission-mode", "auto", "agent", "stdio"]);
  assert.deepEqual(grokLaunchArgs("chat", access("always-approve")), ["agent", "--always-approve", "stdio"]);
  // Always-approve is kept for Grok (not lowered to Auto as for Claude Code).
  const always = access("always-approve");
  assert.equal(selectedChatAccessOption("grok-cli", always.agentMode, always.permissions)?.id, "always-approve");
});

test("Grok's own modes keep deny rules as hard stops and allow only pre-authorized app tools", () => {
  const options: CliAgentRunOptions = {
    ...access("default", { shell: { enabled: true, rules: [{ action: "deny", match: "prefix", pattern: "rm" }, { action: "allow", match: "exact", pattern: "npm test" }] } }),
    appMcp: { url: "http://127.0.0.1:1/mcp", token: "t", toolNames: ["app_chat_get_context", "app_chat_export_attachment"], autoPreauthorizedToolNames: ["app_chat_get_context"] }
  };
  const args = grokLaunchArgs("chat", options);
  assert.deepEqual(args, [
    "--permission-mode", "default",
    "--allow", "Bash(npm test)",
    "--allow", "MCPTool(accord_agents__app_chat_get_context)",
    "--deny", "Bash(rm:*)",
    "agent", "stdio"
  ]);
});

test("without its own mode Grok refuses what the member was not granted (dontAsk)", () => {
  const readOnly: CliAgentRunOptions = { agentMode: "default", permissions: defaultChatAgentPermissions() };
  assert.deepEqual(grokLaunchArgs("chat", readOnly), ["--permission-mode", "dontAsk", "--disable-web-search", "agent", "stdio"]);
  const granted: CliAgentRunOptions = {
    agentMode: "default",
    permissions: { ...defaultChatAgentPermissions(), workspaceWrite: true, webAccess: true, shell: { enabled: true, rules: [] } },
    appMcp: { url: "http://127.0.0.1:1/mcp", token: "t", toolNames: ["app_chat_get_context"] }
  };
  assert.deepEqual(grokLaunchArgs("chat", granted), [
    "--permission-mode", "dontAsk",
    "--allow", "Edit", "--allow", "Write", "--allow", "WebFetch", "--allow", "Bash",
    "--allow", "MCPTool(accord_agents__app_chat_get_context)",
    "agent", "stdio"
  ]);
});

test("the app's MCP server goes to Grok in the ACP session, with its token in a header", () => {
  assert.deepEqual(grokMcpServers({ appMcp: { url: "http://127.0.0.1:9/mcp", token: "secret", toolNames: [] } }), [
    { type: "http", name: "accord_agents", url: "http://127.0.0.1:9/mcp", headers: [{ name: "Authorization", value: "Bearer secret" }] }
  ]);
  assert.deepEqual(grokMcpServers({ isolated: true, appMcp: { url: "u", token: "t", toolNames: [] } }), []);
  // The token never goes on the command line.
  assert.ok(!grokLaunchArgs("chat", { appMcp: { url: "u", token: "secret", toolNames: ["x"] }, ...access("default") }).join(" ").includes("secret"));
});

test("grok models gives the sign-in, the default model and the list", () => {
  const out = "You are logged in with grok.com.\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.5\n";
  const parsed = parseGrokModelList(out);
  assert.equal(parsed.defaultModel, "grok-4.7");
  assert.deepEqual(parsed.models.map((model) => [model.id, model.label, model.recommended === true]), [["grok-4.7", "Grok 4.7", true], ["grok-4.5", "Grok 4.5", false]]);
  assert.deepEqual(parsed.models[0]?.supportedReasoningEfforts?.map((effort) => effort.id), ["low", "medium", "high", "xhigh"]);
  const catalog = grokModelCatalog(out, "2026-11-28T00:00:00.000Z", "always-approve");
  assert.deepEqual(catalog.startDefaults, { access: "always-approve", model: "grok-4.7", modelLabel: "Grok 4.7" });
  assert.throws(() => grokModelCatalog("You are not authenticated.\n", "x", undefined), /no models/);
});

test("Grok's start mode comes from [ui] permission_mode in its config", () => {
  assert.equal(grokStartAccess("[ui]\npermission_mode = \"always-approve\"\n"), "always-approve");
  assert.equal(grokStartAccess("[ui]\npermission_mode = \"auto\""), "auto-review");
  assert.equal(grokStartAccess("[ui]\npermission_mode = \"ask\""), "default");
  assert.equal(grokStartAccess("[cli]\npermission_mode = \"auto\"\n[ui]\ntheme = \"x\""), undefined);
  assert.equal(grokStartAccess(""), undefined);
});

test("Grok's sign-in is read from grok models' words, or an xAI API key", () => {
  const result = (stdout: string) => ({ ok: true, stdout, stderr: "", exitCode: 0, timedOut: false });
  assert.equal(classifyGrokAuth(result("You are logged in with grok.com.\n")).authentication, "ready");
  assert.equal(classifyGrokAuth(result("You are not authenticated.\n")).authentication, "required");
  assert.equal(classifyGrokAuth(result("You are not authenticated.\n"), { XAI_API_KEY: "xai-key" }).authentication, "ready");
  assert.equal(classifyGrokAuth({ ...result(""), timedOut: true }).authentication, "unknown");
});

test("Grok's permission prompt becomes a card with its own choices", () => {
  const prepared = prepareCodexApproval({
    id: 7,
    method: "grok/session/request_permission",
    params: {
      sessionId: "s",
      toolCall: { toolCallId: "call-1", kind: "edit", title: "Write `/w/a.txt`", rawInput: { file_path: "/w/a.txt", content: "hi" }, _meta: { "x.ai/tool": { namespace: "grok_build", name: "write" } } },
      options: [
        { optionId: "allow-edits-session", name: "Yes, allow edits in w/ for this session", kind: "allow_always" },
        { optionId: "allow-once", name: "Yes", kind: "allow_once" },
        { optionId: "reject-once", name: "No, and tell Grok what to do differently", kind: "reject_once" }
      ]
    }
  });
  assert.equal(prepared.request.action, "fileChange");
  assert.equal(prepared.request.title, "Write `/w/a.txt`");
  assert.deepEqual(prepared.request.fileChanges, [{ path: "/w/a.txt", change: "update" }]);
  assert.deepEqual(prepared.request.options.map((option) => [option.label, option.outcome]), [
    ["Yes, allow edits in w/ for this session", "approve"], ["Yes", "approve"], ["No, and tell Grok what to do differently", "deny"]
  ]);
  assert.deepEqual(prepared.responseByOptionId.get("allow-once"), { outcome: { outcome: "selected", optionId: "allow-once" } });
  assert.deepEqual(codexApprovalCancellationResult("grok/session/request_permission"), { outcome: { outcome: "cancelled" } });
  const plan = prepareCodexApproval({ id: 8, method: "grok/exit_plan_mode", params: { sessionId: "s", toolCallId: "c", planContent: "# Plan\n1. do it" } });
  assert.equal(plan.request.action, "plan");
  assert.equal(plan.request.plan, "# Plan\n1. do it");
  assert.deepEqual(plan.request.options.map((option) => option.label), ["Approve", "Request changes", "Quit"]);
  assert.deepEqual(plan.responseByOptionId.get("approve"), { outcome: "approved" });
});

// A small ACP agent in place of `grok agent stdio`: it answers initialize,
// session/new and session/resume, streams a reply, asks once for a write,
// and honours session/cancel. What it was sent goes to a log file.
const FAKE_AGENT = String.raw`
const fs = require("node:fs");
const log = process.argv[2];
const knownSessions = new Set(["known-session"]);
let buffer = "";
let pending = null;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const note = (entry) => fs.appendFileSync(log, JSON.stringify(entry) + "\n");
const update = (sessionId, update, meta) => send({ method: "session/update", params: { sessionId, update, ...(meta ? { _meta: meta } : {}) } });
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    note(message);
    if (message.method === "initialize") send({ id: message.id, result: { protocolVersion: 1, _meta: { modelState: { currentModelId: "grok-4.7", availableModels: [{ modelId: "grok-4.7", _meta: { totalContextTokens: 256000 } }] } } } });
    else if (message.method === "session/new") { knownSessions.add("new-session"); send({ id: message.id, result: { sessionId: "new-session", configOptions: [{ id: "model", currentValue: "grok-4.7" }, { id: "reasoning_effort", currentValue: "high" }] } }); }
    else if (message.method === "session/resume") {
      if (knownSessions.has(message.params.sessionId)) send({ id: message.id, result: { configOptions: [{ id: "model", currentValue: "grok-4.7" }, { id: "reasoning_effort", currentValue: "high" }] } });
      else send({ id: message.id, error: { code: -32002, message: "Session not found: " + message.params.sessionId } });
    }
    else if (message.method === "session/set_config_option") send({ id: message.id, result: { configOptions: [] } });
    else if (message.method === "session/prompt") {
      const sid = message.params.sessionId;
      const text = message.params.prompt.map((block) => block.text || "").join("");
      pending = { id: message.id, sid };
      if (text.includes("SLOW")) { update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "working" } }); continue; }
      if (text.includes("/compact")) {
        send({ method: "_x.ai/session_notification", params: { sessionId: sid, update: { sessionUpdate: "auto_compact_completed", tokens_before: 90000, tokens_after: 12000 } } });
        send({ id: message.id, result: { stopReason: "end_turn", _meta: { totalTokens: 0 } } }); pending = null; continue;
      }
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } }, { totalTokens: 40100 });
      if (text.includes("WRITE")) {
        update(sid, { sessionUpdate: "tool_call", toolCallId: "call-1", title: "write", rawInput: { file_path: "/w/a.txt" }, _meta: { "x.ai/tool": { name: "write", kind: "write", label: "Write" } } });
        send({ id: 900, method: "session/request_permission", params: { sessionId: sid, toolCall: { toolCallId: "call-1", kind: "edit", title: "Write a.txt", rawInput: { file_path: "/w/a.txt" } }, options: [{ optionId: "allow-once", name: "Yes", kind: "allow_once" }, { optionId: "reject-once", name: "No", kind: "reject_once" }] } });
        continue;
      }
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: " there" } }, { totalTokens: 40200 });
      send({ id: message.id, result: { stopReason: "end_turn", _meta: { totalTokens: 40250 } } }); pending = null;
    }
    else if (message.id === 900 && pending) {
      const chosen = message.result && message.result.outcome && message.result.outcome.optionId;
      update(pending.sid, { sessionUpdate: "tool_call_update", toolCallId: "call-1", kind: "edit", title: "Write \x60/w/a.txt\x60", status: chosen === "allow-once" ? "completed" : "failed" });
      update(pending.sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chosen === "allow-once" ? "Wrote it." : "Not written." } });
      send({ id: pending.id, result: { stopReason: "end_turn" } }); pending = null;
    }
    else if (message.method === "session/cancel" && pending) {
      if (process.env.FAKE_IGNORE_CANCEL) continue;
      send({ id: pending.id, result: { stopReason: "cancelled" } }); pending = null;
    }
  }
});
`;

async function withFakeGrok<T>(work: (start: (options: CliAgentRunOptions, env?: NodeJS.ProcessEnv) => { entry: WarmAgentEntry; log: () => Promise<Array<Record<string, any>>> }) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "grok-acp-test-"));
  const script = path.join(dir, "agent.js");
  await writeFile(script, FAKE_AGENT, "utf8");
  const entries: WarmAgentEntry[] = [];
  try {
    return await work((options, env) => {
      const logFile = path.join(dir, `log-${entries.length}.jsonl`);
      const child = spawn(process.execPath, [script, logFile], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env } });
      const entry = new GrokAcpProcess({
        cli: { cliRuns: { runTimeoutMs: 60_000 } as never, warmAgentClose: {} as never },
        debugLogs: undefined,
        child,
        key: "k",
        scopeKey: "s",
        participant,
        repoPath: dir,
        kind: "chat",
        options
      }).start();
      entries.push(entry);
      const log = async () => (await readFile(logFile, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
      return { entry, log };
    });
  } finally {
    for (const entry of entries) entry.process.kill();
    await rm(dir, { recursive: true, force: true });
  }
}

test("a Grok turn streams its text, asks for a write through the approval callback and resolves with the answer", async () => {
  await withFakeGrok(async (start) => {
    const { entry, log } = start({ ...access("default"), appMcp: { url: "http://127.0.0.1:9/mcp", token: "tok", toolNames: [] } });
    const sessions: string[] = [];
    const texts: string[] = [];
    const tools: string[] = [];
    let asked: { method: string; options: unknown } | undefined;
    const result = await entry.run("please WRITE", undefined, (event) => {
      if (event.kind === "text") texts.push(event.text);
      else tools.push(`${event.activityStatus}:${event.text.trim()}`);
    }, (id) => sessions.push(id), undefined, undefined, async (request) => {
      asked = { method: request.method, options: (request.params as { options: unknown }).options };
      const delivered = await Promise.race([request.responseDelivered.then(() => "early"), Promise.resolve("not yet")]);
      assert.equal(delivered, "not yet");
      return { outcome: { outcome: "selected", optionId: "allow-once" } };
    });
    assert.equal(result.ok, true);
    assert.equal(result.content, "Hello\n\nWrote it.");
    assert.equal(result.sessionId, "new-session");
    assert.deepEqual(sessions, ["new-session"]);
    assert.equal(asked?.method, "grok/session/request_permission");
    assert.deepEqual(tools, ["started:Write", "completed:Write `/w/a.txt`"]);
    assert.equal(result.contextUsage?.usedTokens, 40100);
    assert.equal(result.contextUsage?.contextWindowTokens, 256000);
    const sent = await log();
    const created = sent.find((message) => message.method === "session/new");
    assert.deepEqual(created?.params.mcpServers, [{ type: "http", name: "accord_agents", url: "http://127.0.0.1:9/mcp", headers: [{ name: "Authorization", value: "Bearer tok" }] }]);
    assert.deepEqual(sent.find((message) => message.id === 900)?.result, { outcome: { outcome: "selected", optionId: "allow-once" } });
  });
});

test("Stop cancels the Grok turn as Ctrl+C does and the session goes on", async () => {
  await withFakeGrok(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const controller = new AbortController();
    const running = entry.run("SLOW", controller.signal, undefined, undefined, undefined, undefined, undefined);
    await new Promise((resolve) => setTimeout(resolve, 200));
    controller.abort();
    await assert.rejects(running, /cancelled/);
    const next = await entry.run("again", undefined, undefined, undefined, undefined, undefined, undefined);
    assert.equal(next.ok, true);
    assert.equal(next.content, "Hello there");
    const sent = await log();
    const cancel = sent.find((message) => message.method === "session/cancel");
    assert.deepEqual(cancel?.params, { sessionId: "known-session", _meta: { cancelTrigger: "ctrl_c" } });
    assert.equal(sent.filter((message) => message.method === "session/resume").length, 1);
    assert.equal(sent.some((message) => message.method === "session/new"), false);
    assert.equal(entry.unusable, undefined);
  });
});

test("a Stop Grok never answers leaves the process unusable for the next turn", async () => {
  await withFakeGrok(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" }, { FAKE_IGNORE_CANCEL: "1" });
    const controller = new AbortController();
    const running = entry.run("SLOW", controller.signal, undefined, undefined, undefined, undefined, undefined);
    await new Promise((resolve) => setTimeout(resolve, 200));
    controller.abort();
    await assert.rejects(running, /cancelled/);
    assert.equal(entry.unusable, true);
  });
});

test("a session Grok cannot find starts a new one, told as restarted; a must-resume one fails", async () => {
  await withFakeGrok(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "gone-session", resumeFallbackPrompt: "FALLBACK" });
    const result = await entry.run("hi", undefined, undefined, undefined, undefined, undefined, undefined);
    assert.equal(result.ok, true);
    assert.equal(result.sessionId, "new-session");
    assert.equal(result.sessionRestarted, true);
    const strict = start({ ...access("default"), sessionId: "gone-session", resumeOnly: true }).entry;
    await assert.rejects(strict.run("hi", undefined, undefined, undefined, undefined, undefined, undefined), /Could not continue the Grok session/);
  });
});

test("a new Grok session hears the member's instructions with its first message", async () => {
  await withFakeGrok(async (start) => {
    const { entry, log } = start({ ...access("default"), role: { name: "r", description: "d", instructions: "i", promptFallbackPrompt: "ROLE + hi" } });
    const result = await entry.run("hi", undefined, undefined, undefined, undefined, undefined, undefined);
    assert.equal(result.roleRuntime, "prompt-fallback");
    const prompt = (await log()).find((message) => message.method === "session/prompt");
    assert.equal(prompt?.params.prompt[0].text, "ROLE + hi");
  });
});

test("Grok compaction runs its /compact and reports the context after it", async () => {
  await withFakeGrok(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const result = await entry.compact!("keep the plan", undefined, undefined);
    assert.equal(result.ok, true);
    assert.equal(result.contextUsage?.usedTokens, 12000);
    const prompt = (await log()).find((message) => message.method === "session/prompt");
    assert.equal(prompt?.params.prompt[0].text, "/compact keep the plan");
  });
});

test("a Grok process that exits mid-turn fails the turn with what it said", async () => {
  await withFakeGrok(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    const running = entry.run("SLOW", undefined, undefined, undefined, undefined, undefined, undefined);
    await new Promise((resolve) => setTimeout(resolve, 200));
    entry.process.kill("SIGKILL");
    await assert.rejects(running, /grok agent process exited/);
  });
});
