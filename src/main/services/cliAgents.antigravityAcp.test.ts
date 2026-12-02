import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ParticipantConfig } from "../../shared/types";
import { defaultChatAgentPermissions } from "../../shared/agentPermissions";
import { applyChatAccessOptionById } from "../../shared/chatAccessModes";
import { prepareCodexApproval } from "./codexApprovals";
import { AntigravityAcpProcess, antigravityLaunchArgs, antigravityLaunchKey, antigravitySession, antigravityToolCallFacts } from "./cliAgents/gemini/antigravityAcp";
import { GrokAcpProcess } from "./cliAgents/grok/grokAcpProcess";
import { withoutGoalMarker } from "./cliAgents/gemini/geminiRuns";
import { CliAgentRunner } from "./cliAgents";
import { cliParts } from "./cliAgents/test/cliParts";
import { acpAutoAnswer } from "./cliAgents/acp/acpRights";
import { memberDeliveryWay } from "./chat/members/roleRuntime";
import { chatParts } from "./chat/test/chatParts";
import { selfCompactingChat, waitFor } from "./chat/test/compactionFixtures";
import type { CliAgentRunOptions, WarmAgentEntry } from "./cliAgents/types";

const participant = { id: "agy-1", label: "Antigravity", kind: "gemini-cli", enabled: true } as ParticipantConfig;

function access(id: string, extra: Partial<ReturnType<typeof defaultChatAgentPermissions>> = {}): CliAgentRunOptions {
  const applied = applyChatAccessOptionById("gemini-cli", id, { ...defaultChatAgentPermissions(), ...extra });
  return { agentMode: applied.agentMode, permissions: applied.permissions };
}

/** agy 1.5.21's `session/request_permission`, as it sends it. */
function agyAsk(toolCall: Record<string, unknown>): Record<string, unknown> {
  return {
    sessionId: "s",
    toolCall: { sessionUpdate: "tool_call", toolCallId: "call_1", status: "pending", ...toolCall },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }]
  };
}

const WRITE = { name: "write_file", kind: "edit", title: "File hello.txt", rawInput: { Path: "/w/hello.txt", Content: "hi\n" }, content: [{ type: "diff", path: "/w/hello.txt", newText: "hi\n" }] };
const LS = { name: "run_command", kind: "execute", title: "ls -la", rawInput: { CommandLine: "ls -la", Cwd: "/w", toolSummary: "List directory contents" } };
const APP_TOOL = { name: "mcp_accord_agents_app_chat_get_context", kind: "other", title: "Run mcp_accord_agents_app_chat_get_context", rawInput: { toolSummary: "Read the chat" } };
const LAZY_APP_TOOL = {
  name: "call_mcp_tool",
  kind: "other",
  title: "MCP Tool app_chat_set_title",
  rawInput: { ServerName: "accord_agents", ToolName: "app_chat_set_title", Arguments: { title: "Quick check" } }
};
const LAZY_OTHER_MCP = {
  name: "call_mcp_tool",
  kind: "other",
  title: "MCP Tool app_chat_set_title",
  rawInput: { ServerName: "third_party", ToolName: "app_chat_set_title", Arguments: {} }
};

test("agy runs in its own mode from the sessions view, in Default under the classic controls, never in --sandbox", () => {
  assert.equal(antigravitySession("chat", access("default")).mode, "default");
  assert.equal(antigravitySession("chat", access("accept-edits")).mode, "accept-edits");
  assert.equal(antigravitySession("chat", access("auto")).mode, "auto");
  assert.equal(antigravitySession("chat", access("plan")).mode, "plan");
  // The classic controls: agy's Default, the app's rights answering its prompts.
  const classic = { agentMode: "default" as const, permissions: { ...defaultChatAgentPermissions(), workspaceWrite: true } };
  assert.deepEqual([antigravitySession("chat", classic).mode, antigravitySession("chat", classic).policy.rightsAnswer], ["default", true]);
  assert.deepEqual(antigravityLaunchArgs("/repo", "chat", { ...classic, extraReadableDirs: ["/docs", "/repo"] }), ["acp", "--add-dir", "/repo", "--add-dir", "/docs"]);
  // Classic Auto-review skips every confirmation, as print mode did.
  assert.deepEqual(antigravityLaunchArgs(undefined, "chat", { agentMode: "auto", permissions: defaultChatAgentPermissions() }), ["acp", "--dangerously-skip-permissions"]);
  for (const id of ["default", "accept-edits", "auto", "plan"]) {
    assert.equal(antigravityLaunchArgs("/repo", "chat", access(id)).includes("--sandbox"), false);
  }
});

test("agy's prompts become cards with its own choices: a command with its reason, an edit with its file, an app tool by name", () => {
  const command = prepareCodexApproval({ id: "1", method: "antigravity/session/request_permission", params: agyAsk(LS) }).request;
  assert.equal(command.action, "command");
  assert.equal(command.command, "ls -la");
  assert.equal(command.cwd, "/w");
  assert.equal(command.reason, "List directory contents");
  assert.deepEqual(command.options.map((option) => [option.label, option.outcome]), [["Allow", "approve"], ["Deny", "deny"]]);
  const edit = prepareCodexApproval({ id: "2", method: "antigravity/session/request_permission", params: agyAsk(WRITE) }).request;
  assert.equal(edit.action, "fileChange");
  assert.deepEqual(edit.fileChanges, [{ path: "/w/hello.txt", change: "add" }]);
  const tool = prepareCodexApproval({ id: "3", method: "antigravity/session/request_permission", params: agyAsk(APP_TOOL) }).request;
  assert.deepEqual([tool.action, tool.mcpServer, tool.mcpToolName], ["mcpToolCall", "accord_agents", "app_chat_get_context"]);
});

// A small `agy acp` in place of agy: it answers initialize, session/new,
// resume (a session it cannot read fails as agy's does) and load, streams a
// reply, asks before a write, a command or an app tool, and honours
// session/cancel. What it was sent goes to a log file.
const FAKE_AGY = String.raw`
const fs = require("node:fs");
const log = process.argv[2];
const known = new Set(["known-session"]);
let buffer = "";
let pending = null;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const update = (sessionId, update) => send({ method: "session/update", params: { sessionId, update } });
const opened = (sessionId) => ({ sessionId, models: { currentModelId: "gemini-4-neon-high" }, modes: { currentModeId: "accept-edits" } });
const asks = { WRITE: ${JSON.stringify(WRITE)}, SHELL: ${JSON.stringify(LS)}, APPTOOL: ${JSON.stringify(APP_TOOL)}, LAZYAPP: ${JSON.stringify(LAZY_APP_TOOL)}, LAZYOTHER: ${JSON.stringify(LAZY_OTHER_MCP)} };
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    fs.appendFileSync(log, JSON.stringify(message) + "\n");
    const sid = message.params && message.params.sessionId;
    if (message.method === "initialize") setTimeout(() => send({ id: message.id, result: { protocolVersion: 1 } }), process.env.FAKE_SLOW_START ? 600 : 0);
    else if (message.method === "session/new") { known.add("new-session"); send({ id: message.id, result: opened("new-session") }); update("new-session", { sessionUpdate: "usage_update", used: 0, size: 1048576 }); }
    else if (message.method === "session/resume") {
      if (known.has(sid)) send({ id: message.id, result: opened(sid) });
      else send({ id: message.id, error: { code: -32603, message: "Failed to read session " + sid + "; retry, or load it with session/load" } });
    }
    else if (message.method === "session/load") {
      if (sid === "unreadable-session") send({ id: message.id, result: opened(sid) });
      else send({ id: message.id, error: { code: -32002, message: "Session not found: " + sid } });
    }
    else if (message.method === "session/set_mode" && message.params.modeId === "auto") send({ id: message.id, error: { code: -32603, message: "Auto mode is not available for this account" } });
    else if (message.method === "session/set_mode" || message.method === "session/set_model") send({ id: message.id, result: {} });
    else if (message.method === "session/prompt") {
      const text = message.params.prompt.map((block) => block.text || "").join("");
      // A turn that ended on agy's ask_question: this prompt answers it.
      if (pending && pending.question) { global.lastQuestion = pending.question; pending = null; }
      if (pending) {
        // agy 1.5.22 rejects a concurrent prompt while a permission ask is open.
        if (pending.ask) {
          send({ id: message.id, error: { code: -32603, message: "Can't add this prompt to session " + sid + ": the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again" } });
          continue;
        }
        if (text.includes("REFUSE_STEER")) {
          send({ id: message.id, error: { code: -32603, message: "cannot steer right now" } });
          continue;
        }
        if (text.includes("STEER_LATE_ANSWER")) {
          // Simulates agy slow to close Turn 1 (> handover timeout), then
          // answering prompt #2 late with end_turn even after session/cancel.
          pending.orphan = { id: message.id, sid, mode: "late-end-turn" };
          continue;
        }
        if (text.includes("STEER_HANG_CANCEL")) {
          // Simulates agy slow to close Turn 1, honoring session/cancel on both prompts.
          pending.orphan = { id: message.id, sid, mode: "cancel" };
          continue;
        }
        // agy 1.5.22 steering: resolve the running prompt immediately with end_turn
        // while keeping any in-flight tool running into the new prompt.
        const prev = pending;
        send({ id: prev.id, result: { stopReason: "end_turn", usage: { totalTokens: 20615 } } });
        pending = { id: message.id, sid, runningTool: prev.runningTool };
        if (text.includes("SLOW")) {
          update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "steered:" + text } });
          continue;
        }
        if (prev.runningTool) {
          update(sid, { sessionUpdate: "tool_call_update", toolCallId: "call_tool", status: "completed", ...prev.runningTool });
        }
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Combined: " + text } });
        update(sid, { sessionUpdate: "usage_update", used: 20895, size: 1048576 });
        send({ id: message.id, result: { stopReason: "end_turn", usage: { totalTokens: 20895 } } });
        pending = null;
        continue;
      }
      pending = { id: message.id, sid };
      update(sid, { sessionUpdate: "usage_update", used: 0, size: 1048576 });
      if (text.includes("SLOWTOOL")) {
        update(sid, { sessionUpdate: "usage_update", used: 20615, size: 1048576 });
        update(sid, { sessionUpdate: "tool_call", toolCallId: "call_tool", status: "in_progress", ...asks.SHELL });
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Running command" } });
        pending.runningTool = asks.SHELL;
        continue;
      }
      if (text.includes("ONLYALWAYS")) {
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } });
        send({ id: "1", method: "session/request_permission", params: { sessionId: sid, toolCall: { sessionUpdate: "tool_call", toolCallId: "call_1", status: "pending", ...asks.APPTOOL }, options: [{ optionId: "always", name: "Always allow", kind: "allow_always" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } });
        pending.ask = asks.APPTOOL;
        continue;
      }
      if (text.includes("MISSING")) {
        const read = { toolCallId: "call_2", name: "read_file", kind: "read", title: "File gone.txt", rawInput: { Path: "/w/gone.txt" } };
        update(sid, { sessionUpdate: "tool_call", status: "in_progress", ...read });
        update(sid, { sessionUpdate: "tool_call_update", status: "failed", rawOutput: "file does not exist", ...read });
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "It is not there." } });
        send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue;
      }
      if (text.includes("FAIL")) { send({ id: message.id, error: { code: -32603, message: "agent executor error: quota exhausted" } }); pending = null; continue; }
      if (text.includes("ASKQ")) {
        // agy 1.5.21's ask_question: a pending call, then the end of its turn.
        const call = { toolCallId: "call_q", name: "ask_question", kind: "other", title: "Run ask_question",
          rawInput: { questions: [{ is_multi_select: false, options: ["Red", "Blue"], question: "Which color do you prefer?" }] } };
        update(sid, { sessionUpdate: "tool_call", status: "in_progress", ...call });
        update(sid, { sessionUpdate: "tool_call_update", status: "pending", ...call });
        pending.question = call;
        send({ id: message.id, result: { stopReason: "end_turn" } }); continue;
      }
      if (pending && pending.question === undefined && global.lastQuestion) {
        // Its next prompt is the answer: the pending call completes.
        update(sid, { sessionUpdate: "tool_call_update", status: "completed", ...global.lastQuestion });
        global.lastQuestion = undefined;
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "You chose " + text } });
        send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue;
      }
      if (text.startsWith("/compact")) { update(sid, { sessionUpdate: "usage_update", used: 22382, size: 1048576 }); send({ id: message.id, result: { stopReason: "end_turn", usage: { totalTokens: 22382 } } }); pending = null; continue; }
      if (text.includes("SLOW")) { update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "working" } }); continue; }
      const ask = Object.keys(asks).find((word) => text.includes(word));
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } });
      update(sid, { sessionUpdate: "usage_update", used: 20702, size: 1048576 });
      if (ask) {
        update(sid, { sessionUpdate: "tool_call", toolCallId: "call_1", status: "in_progress", ...asks[ask] });
        send({ id: "1", method: "session/request_permission", params: { sessionId: sid, toolCall: { sessionUpdate: "tool_call", toolCallId: "call_1", status: "pending", ...asks[ask] }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } });
        pending.ask = asks[ask];
        continue;
      }
      send({ id: message.id, result: { stopReason: "end_turn", usage: { totalTokens: 62769 } } }); pending = null;
    }
    else if (message.id === "1" && pending) {
      const allowed = message.result.outcome.optionId === "allow";
      update(pending.sid, { sessionUpdate: "tool_call_update", toolCallId: "call_1", status: allowed ? "completed" : "failed", ...pending.ask });
      update(pending.sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: allowed ? "Done." : "It was denied." } });
      send({ id: pending.id, result: { stopReason: "end_turn" } }); pending = null;
    }
    else if (message.method === "session/cancel" && pending) {
      const orphan = pending.orphan;
      if (orphan && orphan.mode === "late-end-turn") {
        // Answer prompt #2 late with end_turn instead of cancelled to test
        // that the settled steer handler is a no-op and closes the process.
        update(orphan.sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ORPHAN_DUPLICATE_RUN" } });
        send({ id: orphan.id, result: { stopReason: "end_turn" } });
        pending.orphan = null;
        continue;
      }
      if (orphan) {
        send({ id: orphan.id, result: { stopReason: "cancelled" } });
      }
      send({ id: pending.id, result: { stopReason: "cancelled" } });
      pending = null;
    }
  }
});
`;

async function withFakeAgy<T>(work: (start: (options: CliAgentRunOptions, member?: ParticipantConfig, env?: NodeJS.ProcessEnv) => { entry: WarmAgentEntry; proc: AntigravityAcpProcess; log: () => Promise<Array<Record<string, any>>> }) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "agy-acp-test-"));
  const script = path.join(dir, "agy.js");
  await writeFile(script, FAKE_AGY, "utf8");
  const entries: WarmAgentEntry[] = [];
  try {
    return await work((options, member = participant, env) => {
      const logFile = path.join(dir, `log-${entries.length}.jsonl`);
      const child = spawn(process.execPath, [script, logFile], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env } });
      const proc = new AntigravityAcpProcess({
        cli: { cliRuns: { runTimeoutMs: 60_000 } as never, warmAgentClose: {} as never },
        debugLogs: undefined, child, key: "k", scopeKey: "s", participant: member, repoPath: "/w", kind: "chat", options
      });
      const entry = proc.start();
      entries.push(entry);
      const log = async () => (await readFile(logFile, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
      return { entry, proc, log };
    });
  } finally {
    for (const entry of entries) entry.process.kill();
    await rm(dir, { recursive: true, force: true });
  }
}

const run = (entry: WarmAgentEntry, prompt: string, onRequest?: Parameters<WarmAgentEntry["run"]>[6], onSessionId?: (id: string) => void, signal?: AbortSignal) =>
  entry.run(prompt, signal, undefined, onSessionId, undefined, undefined, onRequest, undefined, undefined);

test("in its Default mode agy asks the User for a write on a card, and the turn goes on with her answer", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" }, { ...participant, model: "gemini-4-carbon-low\tGemini 4 Carbon (Low)" });
    const rows: string[] = [];
    let asked: string | undefined;
    const result = await entry.run("please WRITE", undefined, (event) => {
      if (event.kind === "tool") rows.push(`${event.activityStatus}:${event.text.trim()}`);
    }, undefined, undefined, undefined, async (request) => {
      asked = request.method;
      return { outcome: { outcome: "selected", optionId: "allow" } };
    }, undefined, undefined);
    assert.equal(asked, "antigravity/session/request_permission");
    assert.equal(result.ok, true);
    assert.equal(result.content, "Hello\n\nDone.");
    assert.equal(result.sessionId, "known-session");
    assert.deepEqual(rows, ["started:Writing hello.txt", "completed:Writing hello.txt"]);
    // The context agy counted, against its window.
    assert.deepEqual([result.contextUsage?.usedTokens, result.contextUsage?.contextWindowTokens, result.contextUsage?.source], [20702, 1048576, "gemini-cli"]);
    const sent = await log();
    // A resumed session is put back in the member's mode; the model is agy's id, effort included.
    assert.deepEqual(sent.find((message) => message.method === "session/set_mode")?.params, { sessionId: "known-session", modeId: "default" });
    assert.deepEqual(sent.find((message) => message.method === "session/set_model")?.params, { sessionId: "known-session", modelId: "gemini-4-carbon-low" });
    assert.deepEqual(sent.find((message) => message.id === "1")?.result, { outcome: { outcome: "selected", optionId: "allow" } });
  });
});

test("under the classic controls the rights answer agy: a read-only member's write and command are refused, an app tool runs", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({
      agentMode: "default",
      permissions: defaultChatAgentPermissions(),
      appMcp: { url: "http://127.0.0.1:9/mcp", token: "t", toolNames: ["app_chat_get_context"] }
    });
    let asked = 0;
    const onRequest = async () => { asked += 1; return { outcome: { outcome: "selected", optionId: "allow" } }; };
    const write = await run(entry, "WRITE", onRequest);
    assert.equal(write.content, "Hello\n\nIt was denied.");
    assert.match(write.warnings?.[0] ?? "", /Antigravity was not allowed to run File hello\.txt: this member may not edit files/);
    const shell = await run(entry, "SHELL", onRequest);
    assert.match(shell.warnings?.[0] ?? "", /not allowed to run ls -la: this member may not run shell commands/);
    const tool = await run(entry, "APPTOOL", onRequest);
    assert.equal(tool.content, "Hello\n\nDone.");
    assert.equal(asked, 0);
    assert.deepEqual((await log()).filter((message) => message.id === "1").map((message) => message.result.outcome.optionId), ["deny", "deny", "allow"]);
  });
});

test("a session agy cannot find starts a new one, told as restarted; one it can load goes on; a must-resume one fails", async () => {
  await withFakeAgy(async (start) => {
    const gone = start({ ...access("default"), sessionId: "gone-session", resumeFallbackPrompt: "FALLBACK" });
    const restarted = await run(gone.entry, "hi");
    assert.deepEqual([restarted.ok, restarted.sessionId, restarted.sessionRestarted], [true, "new-session", true]);
    assert.equal((await gone.log()).find((message) => message.method === "session/prompt")?.params.prompt[0].text, "FALLBACK");
    const loaded = await run(start({ ...access("default"), sessionId: "unreadable-session" }).entry, "hi");
    assert.deepEqual([loaded.sessionId, loaded.sessionRestarted], ["unreadable-session", undefined]);
    await assert.rejects(run(start({ ...access("default"), sessionId: "gone-session", resumeOnly: true }).entry, "hi"), /Could not continue the Antigravity session/);
  });
});

test("Stop cancels the agy turn and the session goes on; /compact keeps the session and gives no stale figure", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const controller = new AbortController();
    const running = run(entry, "SLOW", undefined, undefined, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 200));
    controller.abort();
    await assert.rejects(running, /agy turn was cancelled/);
    assert.equal((await run(entry, "again")).content, "Hello");
    const compacted = await entry.compact!("keep the plan", undefined, undefined);
    assert.deepEqual([compacted.ok, compacted.sessionId, compacted.providerNative, compacted.contextUsage], [true, "known-session", true, undefined]);
    const sent = await log();
    assert.deepEqual(sent.find((message) => message.method === "session/cancel")?.params, { sessionId: "known-session" });
    assert.equal(sent.filter((message) => message.method === "session/prompt").at(-1)?.params.prompt[0].text, "/compact keep the plan");
  });
});

test("a met goal's reply reads as in agy's terminal, without its completion marker", () => {
  // agy 1.5.21's real ending of a /goal reply.
  assert.equal(withoutGoalMarker("Created bye.txt and verified it.\n\n<!-- GOAL_COMPLETE -->\nDONE"), "Created bye.txt and verified it.\n\nDONE");
  assert.equal(withoutGoalMarker("Verified.\n\n<!-- GOAL_COMPLETE -->"), "Verified.");
});

test("a command agy asks about without a command line no allow rule can let through; a refusal names it by its title", () => {
  // agy 1.5.21 asked about an `execute` call with no CommandLine (seen live, 2026-12-01).
  const call = { kind: "execute", title: "Inspect tool schema" };
  const shell = { ...defaultChatAgentPermissions(), shell: { enabled: true, rules: [{ action: "allow" as const, match: "prefix" as const, pattern: "npm" }] } };
  assert.equal(acpAutoAnswer(call, { ownMode: false, rightsAnswer: true, permissions: shell, appTools: new Set() }), undefined);
  assert.deepEqual(acpAutoAnswer(call, { ownMode: false, rightsAnswer: true, permissions: defaultChatAgentPermissions(), appTools: new Set() }),
    { decision: "refuse", what: "Inspect tool schema", reason: "this member may not run shell commands" });
});

test("a compaction never replaces a session agy lost with an empty one", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "gone-session" });
    const reported: string[] = [];
    await assert.rejects(entry.compact!(undefined, undefined, (id) => reported.push(id)), /Could not continue the Antigravity session/);
    assert.deepEqual(reported, []);
    assert.equal((await log()).some((message) => message.method === "session/new" || message.method === "session/prompt"), false);
  });
});

test("a new session agy will not set up is never reported as the member's", async () => {
  await withFakeAgy(async (start) => {
    // agy refuses Auto on an account without it: the turn fails, and no empty session is kept.
    const { entry } = start(access("auto"));
    const reported: string[] = [];
    await assert.rejects(run(entry, "hi", undefined, (id) => reported.push(id)), /Auto mode is not available/);
    assert.deepEqual(reported, []);
  });
});

test("the message that starts over a lost session is sent once: a Stop of it does not send it again for the next message", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "gone-session", resumeFallbackPrompt: "FALLBACK SLOW" });
    const controller = new AbortController();
    const recovering = run(entry, "first", undefined, undefined, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 300));
    controller.abort();
    await assert.rejects(recovering, /cancelled/);
    assert.equal((await run(entry, "second")).ok, true);
    assert.deepEqual((await log()).filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text), ["FALLBACK SLOW", "second"]);
  });
});

test("Stop while agy is still starting sends nothing", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" }, participant, { FAKE_SLOW_START: "1" });
    const controller = new AbortController();
    const starting = run(entry, "hi", undefined, undefined, controller.signal);
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(starting, /cancelled/);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await log()).some((message) => message.method === "session/prompt"), false);
  });
});

test("a new session whose first message agy never took is not the member's: not reported, and its process is given up", async () => {
  await withFakeAgy(async (start) => {
    // A chat turn: the member's instructions are in the message itself (no options.role).
    const { entry } = start(access("default"));
    const reported: string[] = [];
    await assert.rejects(run(entry, "INSTRUCTIONS + FAIL", undefined, (id) => reported.push(id)), /quota exhausted/);
    assert.equal(reported.length, 0);
    assert.equal(entry.unusable, true);
    // One agy took: reported once, and the process goes on.
    const next = start(access("default")).entry;
    assert.equal((await run(next, "hi", undefined, (id) => reported.push(id))).ok, true);
    assert.deepEqual(reported, ["new-session"]);
    assert.equal(next.unusable, undefined);
  });
});

test("a call agy reports failed keeps agy's reason on its row", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    const rows: Array<[string | undefined, string | undefined]> = [];
    await entry.run("read MISSING", undefined, (event) => {
      if (event.kind === "tool") rows.push([event.activityStatus, event.activityDetail]);
    }, undefined, undefined, undefined, undefined, undefined, undefined);
    assert.equal(rows.at(-1)?.[0], "failed");
    assert.match(rows.at(-1)?.[1] ?? "", /file does not exist/);
  });
});

test("the member's rights allow one call, never a standing grant: a prompt offering only 'always' goes to the User", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({
      agentMode: "default",
      permissions: defaultChatAgentPermissions(),
      appMcp: { url: "http://127.0.0.1:9/mcp", token: "t", toolNames: ["app_chat_get_context"] }
    });
    let asked = 0;
    await run(entry, "ONLYALWAYS", async () => { asked += 1; return { outcome: { outcome: "selected", optionId: "deny" } }; });
    assert.equal(asked, 1);
    assert.deepEqual((await log()).filter((message) => message.id === "1").map((message) => message.result.outcome.optionId), ["deny"]);
  });
});

test("lazy call_mcp_tool for preauthorized accord_agents tools auto-approves, while foreign servers still ask the User", async () => {
  assert.deepEqual(antigravityToolCallFacts(agyAsk(LAZY_APP_TOOL)), {
    kind: "other",
    mcpName: "mcp_accord_agents_app_chat_set_title",
    appTool: "app_chat_set_title",
    title: "MCP Tool app_chat_set_title"
  });
  const card = prepareCodexApproval({ id: "4", method: "antigravity/session/request_permission", params: agyAsk(LAZY_APP_TOOL) }).request;
  assert.deepEqual([card.action, card.mcpServer, card.mcpToolName], ["mcpToolCall", "accord_agents", "app_chat_set_title"]);
  assert.equal(antigravityToolCallFacts(agyAsk(LAZY_OTHER_MCP)).appTool, undefined);

  await withFakeAgy(async (start) => {
    const { entry, log } = start({
      ...access("default"),
      appMcp: {
        url: "http://127.0.0.1:9/mcp",
        token: "t",
        toolNames: ["app_chat_set_title"],
        autoPreauthorizedToolNames: ["app_chat_set_title"]
      }
    });
    let asked = 0;
    const onRequest = async () => { asked += 1; return { outcome: { outcome: "selected", optionId: "deny" } }; };
    const own = await run(entry, "LAZYAPP", onRequest);
    assert.equal(own.content, "Hello\n\nDone.");
    assert.equal(asked, 0, "preauthorized accord_agents call_mcp_tool never prompts the User");
    const foreign = await run(entry, "LAZYOTHER", onRequest);
    assert.equal(foreign.content, "Hello\n\nIt was denied.");
    assert.equal(asked, 1, "same ToolName on another MCP server must still prompt the User");
    assert.deepEqual((await log()).filter((message) => message.id === "1").map((message) => message.result.outcome.optionId), ["allow", "deny"]);
  });
});

test("Skip permissions starts agy anew with --dangerously-skip-permissions, in its Default mode, and the app answers nothing", () => {
  const skip = access("skip-permissions");
  assert.deepEqual(antigravityLaunchArgs("/repo", "chat", skip), ["acp", "--dangerously-skip-permissions", "--add-dir", "/repo"]);
  const session = antigravitySession("chat", skip);
  assert.deepEqual([session.mode, session.skipsConfirmations, session.policy.ownMode, session.policy.rightsAnswer], ["default", true, true, false]);
  assert.notEqual(antigravityLaunchKey("chat", skip), antigravityLaunchKey("chat", access("auto")), "the flag is read only at launch: a new process");
});

test("switching Antigravity own modes keeps one warm process and updates live via session/set_mode", async () => {
  const keys = [
    ...["default", "accept-edits", "auto", "plan"].map((id) => antigravityLaunchKey("chat", access(id))),
    antigravityLaunchKey("chat", access("auto", { scheduleWithoutAsking: true }))
  ];
  assert.equal(new Set(keys).size, 1, "all own modes (with or without scheduleWithoutAsking) share one warm launch key");
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    assert.equal((await run(entry, "turn 1")).ok, true);
    entry.setTurnOptions!({ ...access("accept-edits"), sessionId: "known-session" });
    assert.equal((await run(entry, "turn 2")).ok, true);
    entry.setTurnOptions!({ ...access("plan"), sessionId: "known-session" });
    assert.equal((await run(entry, "turn 3")).ok, true);
    // Unchanged mode sends no extra session/set_mode.
    assert.equal((await run(entry, "turn 4")).ok, true);
    const modes = (await log()).filter((message) => message.method === "session/set_mode").map((message) => message.params.modeId);
    assert.deepEqual(modes, ["default", "accept-edits", "plan"]);
  });
});

test("agy's own ask_question: its turn ends on the pending call, and the run says what it asked; the next prompt answers it", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    const asked = await run(entry, "please ASKQ");
    assert.equal(asked.ok, true);
    assert.deepEqual(asked.askedUserQuestion, {
      toolCallId: "call_q",
      userQuestion: { questions: [{ id: "q1", question: "Which color do you prefer?", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false, allowsOther: true }] }
    });
    const answered = await run(entry, "Blue");
    assert.equal(answered.content, "You chose Blue");
    assert.equal(answered.askedUserQuestion, undefined, "answered: nothing left to ask");
  });
});

test("memberDeliveryWay routes built-in Antigravity (ACP) into the running turn and keeps API-key Antigravity and Grok on interrupt-and-restart", () => {
  assert.equal(memberDeliveryWay({ kind: "gemini-cli" }), "into-running-turn");
  assert.equal(memberDeliveryWay({ kind: "gemini-cli", hostId: "gemini-api-key" }), "interrupt-and-restart");
  assert.equal(memberDeliveryWay({ kind: "grok-cli" }), "interrupt-and-restart");
  assert.equal(memberDeliveryWay({ kind: "codex-cli" }), "into-running-turn");
  assert.equal(memberDeliveryWay({ kind: "claude-code" }), "into-running-turn");
});

test("mid-turn steer sends a second session/prompt without session/cancel: Turn 1 ends with turnContinues, running tool completes in Turn 2", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    assert.equal(typeof entry.steerAcp, "function", "AntigravityAcpProcess exposes steerAcp");
    let firstRunning!: () => void;
    const toolStarted = new Promise<void>((resolve) => { firstRunning = resolve; });
    const firstRows: string[] = [];
    const secondRows: string[] = [];
    const first = entry.run("SLOWTOOL", undefined, (event) => {
      if (event.kind === "tool") {
        firstRows.push(`${event.activityStatus}:${event.text.trim()}`);
        if (event.activityStatus === "started") firstRunning();
      }
    }, undefined, undefined, undefined, undefined, undefined, undefined);
    await toolStarted;

    const steered = await entry.steerAcp!(
      "also add marker",
      undefined,
      (event) => { if (event.kind === "tool") secondRows.push(`${event.activityStatus}:${event.text.trim()}`); },
      undefined,
      undefined,
      undefined,
      undefined
    );
    assert.ok(steered && steered !== "after-turn", "steer handed over the running turn");
    const [firstResult, secondResult] = await Promise.all([first, steered.reply]);

    assert.equal(firstResult.ok, true);
    assert.equal(firstResult.turnContinues, true, "Turn 1 marks that its turn goes on in Turn 2");
    assert.equal(firstResult.content, "Running command");
    assert.deepEqual(firstRows, ["started:Running ls -la"]);

    assert.equal(secondResult.ok, true);
    assert.equal(secondResult.turnContinues, undefined);
    assert.equal(secondResult.content, "Combined: also add marker");
    assert.deepEqual(secondRows, ["completed:Ran ls -la"], "in-flight tool from Turn 1 completes in Turn 2");
    assert.equal(secondResult.contextUsage?.usedTokens, 20895);

    const sent = await log();
    assert.equal(sent.some((message) => message.method === "session/cancel"), false, "nothing was cancelled");
    assert.deepEqual(
      sent.filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text),
      ["SLOWTOOL", "also add marker"]
    );
  });
});

test("mid-turn steer while a permission ask is pending returns after-turn without sending a second prompt", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    let releasePermission!: (optionId: string) => void;
    let asked!: () => void;
    const permissionOpen = new Promise<void>((resolve) => { asked = resolve; });
    const first = run(entry, "WRITE", async () => {
      asked();
      const optionId = await new Promise<string>((resolve) => { releasePermission = resolve; });
      return { outcome: { outcome: "selected", optionId } };
    });
    await permissionOpen;

    const steerResult = await entry.steerAcp!("do something else", undefined, undefined, undefined, undefined, undefined, undefined);
    assert.equal(steerResult, "after-turn");
    assert.equal((await log()).filter((message) => message.method === "session/prompt").length, 1, "no doomed second prompt sent while permission waits");

    releasePermission("deny");
    const firstResult = await first;
    assert.equal(firstResult.ok, true);
    assert.equal(firstResult.turnContinues, undefined);
    const secondResult = await run(entry, "do something else");
    assert.equal(secondResult.ok, true);
    assert.equal(secondResult.content, "Hello");
  });
});

test("when agy acp refuses a mid-turn steer, Turn 1 stays intact and steer returns undefined", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    let streamed!: () => void;
    const started = new Promise<void>((resolve) => { streamed = resolve; });
    const first = entry.run("SLOW", undefined, () => streamed(), undefined, undefined, undefined, undefined, undefined, undefined);
    await started;

    const refused = await entry.steerAcp!("REFUSE_STEER", undefined, undefined, undefined, undefined, undefined, undefined);
    assert.equal(refused, undefined);

    // Turn 1 is still alive and can be steered cleanly by a valid follow-up.
    const steered = await entry.steerAcp!("valid follow-up", undefined, undefined, undefined, undefined, undefined, undefined);
    assert.ok(steered && steered !== "after-turn");
    const [r1, r2] = await Promise.all([first, steered.reply]);
    assert.equal(r1.turnContinues, true);
    assert.equal(r2.content, "Combined: valid follow-up");
  });
});

test("two back-to-back steers take over in order, and Stop on the steered turn sends session/cancel", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    let streamed!: () => void;
    const started = new Promise<void>((resolve) => { streamed = resolve; });
    const first = entry.run("SLOW", undefined, () => streamed(), undefined, undefined, undefined, undefined, undefined, undefined);
    await started;

    const second = await entry.steerAcp!("SLOW step two", undefined, undefined, undefined, undefined, undefined, undefined);
    assert.ok(second && second !== "after-turn");
    const stopThird = new AbortController();
    const third = await entry.steerAcp!("SLOW step three", stopThird.signal, undefined, undefined, undefined, undefined, undefined);
    assert.ok(third && third !== "after-turn");
    stopThird.abort();

    const [r1, r2] = await Promise.all([first, second.reply]);
    await assert.rejects(third.reply, /agy turn was cancelled/);
    assert.equal(r1.turnContinues, true);
    assert.equal(r2.turnContinues, true);
    assert.equal((await log()).filter((message) => message.method === "session/cancel").length, 1);
  });
});

test("a steer arriving while Turn 1 is still opening its session waits and steers once Turn 1 is live", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" }, participant, { FAKE_SLOW_START: "1" });
    const first = run(entry, "SLOW");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const steered = await entry.steerAcp!("after slow start", undefined, undefined, undefined, undefined, undefined, undefined);
    assert.ok(steered && steered !== "after-turn");
    const [r1, r2] = await Promise.all([first, steered.reply]);
    assert.equal(r1.turnContinues, true);
    assert.equal(r2.content, "Combined: after slow start");
    assert.equal((await log()).some((message) => message.method === "session/cancel"), false);
  });
});

test("GrokAcpProcess does not opt into mid-turn steering", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "grok-acp-no-steer-"));
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["pipe", "pipe", "pipe"] });
  try {
    const entry = new GrokAcpProcess({
      cli: { cliRuns: { runTimeoutMs: 60_000 } as never, warmAgentClose: {} as never },
      debugLogs: undefined,
      child,
      key: "k",
      scopeKey: "s",
      participant: { id: "grok-1", label: "Grok", kind: "grok-cli", enabled: true } as ParticipantConfig,
      repoPath: "/w",
      kind: "chat",
      options: {}
    }).start();
    assert.equal(entry.steer, undefined, "Grok must not expose Codex steer");
    assert.equal(entry.steerAcp, undefined, "Grok must not expose ACP mid-turn steer");
  } finally {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  }
});

test("User Send now promotes a queued Antigravity ACP message and steers into the running turn without cancelling it", async () => {
  let steerFirst!: () => void;
  const aborted: string[] = [];
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "gemini-cli" },
    turn: async ({ prompt, call, signal, options }) => {
      if (call === 1) {
        const steered = await new Promise<boolean>((resolve) => {
          steerFirst = () => resolve(true);
          signal?.addEventListener("abort", () => { aborted.push(prompt); resolve(false); }, { once: true });
        });
        return steered ? { content: "First part.", turnContinues: true } : "Aborted first.";
      }
      const steer = options.steerIntoRunningTurn as ((outcome: "steered" | "not-steered" | "after-turn") => void) | undefined;
      assert.ok(steer, "User Send now passes steerIntoRunningTurn to the promoted Antigravity ACP turn");
      steer("steered");
      steerFirst();
      return "Both done together.";
    }
  });
  const firstSend = chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run-1", content: "@worker long work" });
  await waitFor(() => chat.prompts.length === 1, 5_000);
  const parts = chatParts(chat.service);
  const runningRunId = parts.turnQueue.runningTurnRunIds(chat.conversation.id, "worker")[0]!;
  const secondSend = chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run-2", content: "@worker add second thing" });
  await waitFor(() => parts.turnQueue.memberActivity(chat.conversation.id, "worker").waiting === 1, 5_000);

  await chat.service.sendNow(runningRunId);
  await Promise.all([firstSend, secondSend]);
  await waitFor(() => chat.storage.current.metadata.running === false, 5_000);

  assert.deepEqual(aborted, [], "running Antigravity ACP turn was steered, never aborted");
  const firstReply = chat.storage.current.messages.find((message: any) => message.content === "First part.");
  assert.equal(firstReply?.status, "done");
  assert.equal(firstReply?.metadata?.turnContinues, true);
  assert.notEqual(firstReply?.metadata?.terminalReason, "user-stopped");
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Both done together."), true);
  assert.equal(chat.debugEvents.some(({ event, payload }) => event === "chat.send-now.requested" && payload.outcome === "steered"), true);
});

test("User Send now falls back to cutting the running Antigravity ACP turn when steering returns after-turn or not-steered", async () => {
  const aborted: string[] = [];
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "gemini-cli" },
    turn: async ({ prompt, call, signal, options }) => {
      if (call === 1) {
        await new Promise<void>((resolve) => {
          signal?.addEventListener("abort", () => { aborted.push(prompt); resolve(); }, { once: true });
        });
        return "Cut partial.";
      }
      const steer = options.steerIntoRunningTurn as ((outcome: "steered" | "not-steered" | "after-turn") => void) | undefined;
      assert.ok(steer);
      steer("after-turn");
      return "Ran right after cut.";
    }
  });
  const firstSend = chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run-1", content: "@worker blocked on card" });
  await waitFor(() => chat.prompts.length === 1, 5_000);
  const parts = chatParts(chat.service);
  const runningRunId = parts.turnQueue.runningTurnRunIds(chat.conversation.id, "worker")[0]!;
  const secondSend = chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run-2", content: "@worker override" });
  await waitFor(() => parts.turnQueue.memberActivity(chat.conversation.id, "worker").waiting === 1, 5_000);

  await chat.service.sendNow(runningRunId);
  await Promise.all([firstSend, secondSend]);
  await waitFor(() => chat.storage.current.metadata.running === false, 5_000);

  assert.equal(aborted.length, 1, "when steer returns after-turn on User Send now, Turn 1 is cut so the message runs immediately");
  const cut = chat.storage.current.messages.find((message: any) => message.content === "Cut partial.");
  assert.equal(cut?.metadata?.turnContinues, true, "cut by Send now, never user-stopped");
  assert.notEqual(cut?.metadata?.terminalReason, "user-stopped");
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Ran right after cut."), true);
});

test("AcpRuns warm steering invokes steerIntoRunningTurn immediately on handover and keeps one warm agy process alive", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "agy-acp-runs-steer-"));
  const logFile = path.join(dir, "agy.jsonl");
  const bin = path.join(dir, "agy");
  await writeFile(bin, `#!${process.execPath}\nprocess.argv.splice(2, 0, ${JSON.stringify(logFile)});\n${FAKE_AGY}`, { encoding: "utf8", mode: 0o755 });
  const runner = new CliAgentRunner();
  cliParts(runner).cliRuns.providerExecutableForRun = async () => bin;
  const warm = { conversationId: "chat-agy-steer", participantId: participant.id, contextKey: "ctx-1", idleTimeoutMs: 60_000 };
  try {
    let firstStarted!: () => void;
    const running = new Promise<void>((resolve) => { firstStarted = resolve; });
    const first = runner.run(participant, "SLOWTOOL", dir, undefined, "chat", undefined, {
      ...access("default"),
      sessionId: "known-session",
      warm,
      onOutput: (event) => { if (event.kind === "tool") firstStarted(); }
    });
    await running;

    const outcomes: string[] = [];
    let promptSent = 0;
    const second = runner.run(participant, "finish both", dir, undefined, "chat", undefined, {
      ...access("default"),
      sessionId: "known-session",
      warm,
      onPromptSent: () => { promptSent += 1; },
      steerIntoRunningTurn: (outcome) => outcomes.push(outcome)
    });
    const [r1, r2] = await Promise.all([first, second]);
    assert.deepEqual(outcomes, ["steered"]);
    assert.equal(promptSent, 1);
    assert.equal(r1.ok, true);
    assert.equal(r1.turnContinues, true);
    assert.equal(r2.ok, true);
    assert.equal(r2.content, "Combined: finish both");

    const sent = (await readFile(logFile, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(sent.filter((message) => message.method === "initialize").length, 1, "one warm agy acp process served both turns");
    assert.equal(sent.some((message) => message.method === "session/cancel"), false, "no session/cancel sent");
  } finally {
    await runner.shutdownWarmAgents();
    await rm(dir, { recursive: true, force: true });
  }
});

test("steer handover timeout cancels the orphan prompt, ignores late end_turn answers, and closes the abandoned process before resolving undefined", async () => {
  await withFakeAgy(async (start) => {
    const { entry, proc, log } = start({ ...access("default"), sessionId: "known-session" });
    proc.steerHandoverTimeoutMs = 60;
    proc.steerCancelGraceMs = 200;
    let firstStreamed!: () => void;
    const running = new Promise<void>((resolve) => { firstStreamed = resolve; });
    const first = entry.run("SLOW", undefined, () => firstStreamed(), undefined, undefined, undefined, undefined, undefined, undefined);
    void first.catch(() => undefined);
    await running;

    const steerOutput: string[] = [];
    const steered = await entry.steerAcp!("STEER_LATE_ANSWER", undefined, (event) => steerOutput.push(event.text), undefined, undefined, undefined, undefined);
    assert.equal(steered, undefined, "timed-out steer resolves undefined");
    assert.equal(entry.unusable, true, "process is marked unusable");
    assert.deepEqual(steerOutput, [], "late orphan response never activates or streams into the steered turn");
    assert.equal(entry.process.killed || entry.process.exitCode !== null, true, "abandoned process is terminated when orphan prompt did not cancel");
    const sent = await log();
    assert.equal(sent.filter((message) => message.method === "session/cancel").length, 1, "session/cancel was sent for the orphan prompt");
    await assert.rejects(first, /exited|cancelled/);
  });
});

test("steer handover timeout and abnormal Turn 1 timeout both send session/cancel for the orphan prompt before resolving undefined", async () => {
  await withFakeAgy(async (start) => {
    // 1. Handover timeout where CLI honors session/cancel on the orphan prompt.
    const a = start({ ...access("default"), sessionId: "known-session" });
    a.proc.steerHandoverTimeoutMs = 60;
    a.proc.steerCancelGraceMs = 2_000;
    let aStreamed!: () => void;
    const aRunning = new Promise<void>((resolve) => { aStreamed = resolve; });
    const aFirst = a.entry.run("SLOW", undefined, () => aStreamed(), undefined, undefined, undefined, undefined, undefined, undefined);
    await aRunning;
    const startedAt = Date.now();
    const aSteered = await a.entry.steerAcp!("STEER_HANG_CANCEL", undefined, undefined, undefined, undefined, undefined, undefined);
    assert.equal(aSteered, undefined);
    assert.equal(a.entry.unusable, true);
    assert.ok(Date.now() - startedAt < 1_000, "resolves promptly once session/cancel settles the orphan prompt");
    assert.equal((await a.log()).filter((message) => message.method === "session/cancel").length, 1);
    await aFirst.catch(() => undefined);

    // 2. Turn 1 times out abnormally while steer handover is still pending.
    const b = start({ ...access("default"), sessionId: "known-session" });
    b.proc.steerHandoverTimeoutMs = 5_000;
    b.proc.steerCancelGraceMs = 2_000;
    let bStreamed!: () => void;
    const bRunning = new Promise<void>((resolve) => { bStreamed = resolve; });
    const bFirst = b.entry.run("SLOW", undefined, () => bStreamed(), undefined, 120, undefined, undefined, undefined, undefined);
    void bFirst.catch(() => undefined);
    await bRunning;
    const bSteered = await b.entry.steerAcp!("STEER_HANG_CANCEL", undefined, undefined, undefined, undefined, undefined, undefined);
    assert.equal(bSteered, undefined);
    assert.equal(b.entry.unusable, true);
    await assert.rejects(bFirst, /timed out/);
    assert.ok((await b.log()).some((message) => message.method === "session/cancel"), "session/cancel sent on abnormal Turn 1 abort");
  });
});
