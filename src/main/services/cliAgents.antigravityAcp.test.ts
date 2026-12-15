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
import { buildAntigravityCompactPrompt } from "./cliAgents/gemini/antigravityCompaction";
import { withoutGoalMarker } from "./cliAgents/gemini/geminiRuns";
import { acpAutoAnswer } from "./cliAgents/acp/acpRights";
import type { CliAgentRunOptions, WarmAgentEntry } from "./cliAgents/types";
import { CliAgentRunner } from "./cliAgents";
import { cliParts } from "./cliAgents/test/cliParts";
import type { ParticipantRunResult } from "./providers";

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
let pending = null; let late = null; // a /compact's CHECKPOINT agy writes only after it answered
// What answers one message goes out in one write when it takes over a running
// prompt: that prompt's answer and the new one's output arrive in one read.
let batch = null;
const flush = () => { if (batch) { const out = batch.join(""); batch = null; process.stdout.write(out); } };
const send = (message) => {
  const line = JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n";
  if (batch) batch.push(line); else process.stdout.write(line);
};
const update = (sessionId, update) => send({ method: "session/update", params: { sessionId, update } });
// agy's record of a compaction: a CHECKPOINT step in the session's transcript
// under HOME (only where a test gave it a HOME of its own).
const checkpoint = (sessionId, at = new Date()) => {
  if (!process.env.FAKE_AGY_TRANSCRIPTS) return;
  const dir = require("node:path").join(process.env.HOME, ".gemini", "antigravity-cli", "brain", sessionId, ".system_generated", "logs");
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(require("node:path").join(dir, "transcript.jsonl"), JSON.stringify({ type: "CHECKPOINT", source: "SYSTEM", created_at: at.toISOString().slice(0, 19) + "Z" }) + "\n");
};
const opened = (sessionId) => ({ sessionId, models: { currentModelId: "gemini-4-neon-high" }, modes: { currentModeId: "accept-edits" } });
const asks = { WRITE: ${JSON.stringify(WRITE)}, SHELL: ${JSON.stringify(LS)}, APPTOOL: ${JSON.stringify(APP_TOOL)}, LAZYAPP: ${JSON.stringify(LAZY_APP_TOOL)}, LAZYOTHER: ${JSON.stringify(LAZY_OTHER_MCP)} };
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    flush();
    const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    fs.appendFileSync(log, JSON.stringify(message) + "\n");
    const sid = message.params && message.params.sessionId;
    if (message.method === "initialize") setTimeout(() => send({ id: message.id, result: { protocolVersion: 1,
      ...(process.env.FAKE_SYSTEM_PROMPT ? { agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } } } : {}) } }), process.env.FAKE_SLOW_START ? 600 : 0);
    else if (message.method === "session/new" && message.params._meta && process.env.FAKE_SYSTEM_PROMPT === "refuse") send({ id: message.id, error: { code: -32602, message: "Invalid params" } });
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
      const text = message.params.prompt.map((block) => block.text || "").join(""); if (late) { checkpoint(late.sid, late.at); late = null; }
      // A turn that ended on agy's ask_question: this prompt answers it.
      if (pending && pending.question) { global.lastQuestion = pending.question; pending = null; }
      // agy 1.5.22 with a prompt running: one waiting on an answer refuses
      // the new message; otherwise the running prompt comes back at once and
      // the work goes on as the new one's.
      // A running prompt agy holds new messages behind (its own queue): they
      // run once it ends; LATEREFUSE refuses one after a while instead.
      if (pending && pending.holdJoin) {
        const held = { id: message.id, sid, text };
        if (pending.lateRefuse) {
          setTimeout(() => send({ id: held.id, error: { code: -32603, message: "Can't add this prompt to session " + sid + ": the running prompt is waiting for a permission or question answer" } }), 5300);
        } else pending.queued.push(held);
        continue;
      }
      if (pending && (pending.ask || pending.held)) {
        send({ id: message.id, error: { code: -32603, message: "Can't add this prompt to session " + sid + ": the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again" } });
        continue;
      }
      if (pending) { batch = []; send({ id: pending.id, result: { stopReason: "end_turn" } }); }
      pending = { id: message.id, sid };
      if (text.includes("HOLDJOIN")) {
        const running = pending;
        running.holdJoin = true; running.queued = []; running.lateRefuse = text.includes("LATEREFUSE");
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "holding" } });
        const ms = Number((text.match(/HOLDJOIN(\d+)/) || [])[1] || 700);
        running.timer = setTimeout(() => {
          if (pending !== running) return;
          send({ id: running.id, result: { stopReason: "end_turn" } }); pending = null;
          for (const held of running.queued) { update(held.sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Joined" } }); send({ id: held.id, result: { stopReason: "end_turn" } }); }
        }, ms);
        continue;
      }
      if (text.includes("LATER")) {
        const later = pending;
        setTimeout(() => { update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Late" } }); send({ id: later.id, result: { stopReason: "end_turn" } }); if (pending === later) pending = null; }, 600);
        continue;
      }
      if (text.includes("HELD")) { update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Which file?" } }); pending.held = true; continue; }
      update(sid, { sessionUpdate: "usage_update", used: 0, size: 1048576 });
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
      if (text.includes("STEPS")) {
        // agy 1.5.25's update_steps over ACP (probed 2026-12-06): a tool_call, then the update that completes it.
        const steps = (id, list) => ({ toolCallId: id, name: "update_steps", kind: "other", title: "Run update_steps", args: { steps: list }, rawInput: { steps: list } });
        const first = steps("call_s1", [{ status: "in_progress", title: "Read a.txt" }, { status: "pending", title: "Say done" }]);
        update(sid, { sessionUpdate: "tool_call", status: "in_progress", ...first });
        update(sid, { sessionUpdate: "tool_call_update", toolCallId: "call_s1", status: "completed" });
        const read = { toolCallId: "call_r", name: "read_file", kind: "read", title: "File a.txt", rawInput: { Path: "/w/a.txt" } };
        update(sid, { sessionUpdate: "tool_call", status: "in_progress", ...read });
        update(sid, { sessionUpdate: "tool_call_update", status: "completed", ...read });
        const refused = steps("call_s2", [{ status: "done", title: "Never taken" }]);
        update(sid, { sessionUpdate: "tool_call", status: "in_progress", ...refused });
        update(sid, { sessionUpdate: "tool_call_update", status: "failed", ...refused });
        update(sid, { sessionUpdate: "tool_call", toolCallId: "call_s3", name: "update_steps", kind: "other", title: "Run update_steps", status: "pending", rawInput: {} });
        update(sid, { sessionUpdate: "tool_call_update", status: "completed", ...steps("call_s3", [{ status: "done", title: "Read a.txt" }, { status: "done", title: "Say done" }, { status: "skipped", title: "Extra" }]) });
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
        send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue;
      }
      if (text.includes("TAKEN_FAIL")) { update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Start" } }); send({ id: message.id, error: { code: -32603, message: "agent executor error: model overloaded" } }); pending = null; continue; }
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
      if (text.startsWith("/compact") && text.includes("RUNAWAY_SHRINK")) {
        update(sid, { sessionUpdate: "usage_update", used: 326000, size: 1048576 }); update(sid, { sessionUpdate: "usage_update", used: 56000, size: 1048576 });
        update(sid, { sessionUpdate: "tool_call", toolCallId: "call_1", status: "in_progress", ...asks.WRITE });
        send({ id: "1", method: "session/request_permission", params: { sessionId: sid, toolCall: { sessionUpdate: "tool_call", toolCallId: "call_1", status: "pending", ...asks.WRITE }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } });
        pending.ask = asks.WRITE; continue;
      }
      if (text.startsWith("/compact") && text.includes("STALE_LARGE")) { update(sid, { sessionUpdate: "usage_update", used: 326100, size: 1048576 }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.startsWith("/compact") && text.includes("HANG_SHRINK")) { update(sid, { sessionUpdate: "usage_update", used: 326000, size: 1048576 }); update(sid, { sessionUpdate: "usage_update", used: 56000, size: 1048576 }); pending.ignoreCancel = true; continue; }
      if (text.startsWith("/compact") && text.includes("HANG_NO_SHRINK")) { pending.ignoreCancel = true; continue; }
      if (text.startsWith("/compact") && text.includes("REFUSED")) { update(sid, { sessionUpdate: "usage_update", used: 22382, size: 1048576 }); send({ id: message.id, result: { stopReason: "refusal" } }); pending = null; continue; }
      if (text.startsWith("/compact") && text.includes("CHECKPOINT_TOOL")) { checkpoint(sid); update(sid, { sessionUpdate: "tool_call", toolCallId: "call_1", status: "in_progress", ...asks.WRITE }); continue; }
      if (text.startsWith("/compact") && text.includes("LATE_CHECKPOINT")) { late = { sid, at: new Date(Date.now() - 2000) }; send({ id: message.id, result: { stopReason: text.includes("REFUSE") ? "refusal" : "end_turn" } }); pending = null; continue; }
      if (text.startsWith("/compact") && text.includes("CHECKPOINT_ONLY")) { checkpoint(sid); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.startsWith("/compact") && text.includes("STEPS")) { update(sid, { sessionUpdate: "tool_call", toolCallId: "call_st", name: "update_steps", kind: "other", title: "Run update_steps", status: "pending", rawInput: {} }); continue; }
      if (text.startsWith("/compact")) { checkpoint(sid); update(sid, { sessionUpdate: "usage_update", used: 22382, size: 1048576 }); send({ id: message.id, result: { stopReason: "end_turn", usage: { totalTokens: 22382 } } }); pending = null; continue; }
      if (text.includes("LARGE_TURN")) { update(sid, { sessionUpdate: "usage_update", used: 326000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Big." } }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.includes("SMALL_TURN")) { update(sid, { sessionUpdate: "usage_update", used: 56000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Small." } }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.includes("STEER_COMPACT")) { update(sid, { sessionUpdate: "usage_update", used: 512000, size: 1048576 }); if (!text.includes("LATE")) update(sid, { sessionUpdate: "usage_update", used: 60000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "holding" } }); continue; }
      if (text.includes("STEER_AFTER")) { update(sid, { sessionUpdate: "usage_update", used: 65000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Joined." } }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.includes("AUTOCOMPACT")) { update(sid, { sessionUpdate: "usage_update", used: 512000, size: 1048576 }); checkpoint(sid); update(sid, { sessionUpdate: "usage_update", used: 60000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.includes("DROP_ONLY")) { update(sid, { sessionUpdate: "usage_update", used: 512000, size: 1048576 }); update(sid, { sessionUpdate: "usage_update", used: 60000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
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
      if (pending.ignoreCancel) continue;
      if (pending.timer) clearTimeout(pending.timer);
      send({ id: pending.id, result: { stopReason: "cancelled" } });
      // What it held behind the cancelled prompt is cancelled with it.
      for (const held of pending.queued || []) send({ id: held.id, result: { stopReason: "cancelled" } });
      pending = null;
    }
  }
  flush();
});
`;

async function withFakeAgy<T>(work: (start: (options: CliAgentRunOptions, member?: ParticipantConfig, env?: NodeJS.ProcessEnv, onCompact?: (scopeKey: string) => void) => { entry: WarmAgentEntry; log: () => Promise<Array<Record<string, any>>> }) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "agy-acp-test-"));
  const script = path.join(dir, "agy.js");
  await writeFile(script, FAKE_AGY, "utf8");
  const entries: WarmAgentEntry[] = [];
  try {
    return await work((options, member = participant, env, onCompact) => {
      const logFile = path.join(dir, `log-${entries.length}.jsonl`);
      const child = spawn(process.execPath, [script, logFile], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env } });
      const entry = new AntigravityAcpProcess({
        cli: { cliRuns: { runTimeoutMs: 60_000 } as never, warmAgentClose: {} as never, warmAgents: { noteMemberCompaction: onCompact ?? (() => undefined) } },
        debugLogs: undefined, child, key: "k", scopeKey: "s", participant: member, repoPath: "/w", kind: "chat", options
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

const run = (entry: WarmAgentEntry, prompt: string, onRequest?: Parameters<WarmAgentEntry["run"]>[6], onSessionId?: (id: string) => void, signal?: AbortSignal) =>
  entry.run(prompt, signal, undefined, onSessionId, undefined, undefined, onRequest, undefined, undefined);

test("in its Default mode agy asks the User for a write on a card, and the turn goes on with her answer", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" }, { ...participant, model: "gemini-4-carbon-low\tGemini 4 Carbon (Low)" });
    const rows: string[] = [];
    const edited: string[] = [];
    let asked: string | undefined;
    const result = await entry.run("please WRITE", undefined, (event) => {
      if (event.fileEdit) edited.push(`${event.fileEdit.edit.kind}:${event.fileEdit.path}`);
      else if (event.kind === "tool") rows.push(`${event.activityStatus}:${event.text.trim()}`);
    }, undefined, undefined, undefined, async (request) => {
      asked = request.method;
      return { outcome: { outcome: "selected", optionId: "allow" } };
    }, undefined, undefined);
    assert.equal(asked, "antigravity/session/request_permission");
    assert.equal(result.ok, true);
    assert.equal(result.content, "Hello\n\nDone.");
    assert.equal(result.sessionId, "known-session");
    assert.deepEqual(rows, ["started:Writing hello.txt", "completed:Writing hello.txt"]);
    // The write it asked about counts as the reply's change once it completed.
    assert.equal(edited.length, 1);
    assert.match(edited[0]!, /^create:.*hello\.txt$/);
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

test("agy that declares its session instructions takes the member's at session/new: the first message is the message alone; one that refuses them or declares none hears them with its first message", async () => {
  await withFakeAgy(async (start) => {
    const role = { name: "r", description: "d", instructions: "MEMBER INSTRUCTIONS", promptFallbackPrompt: "ROLE + hi" };
    const took = start({ ...access("default"), role }, participant, { FAKE_SYSTEM_PROMPT: "take" });
    const result = await run(took.entry, "hi");
    assert.equal(result.roleRuntime, undefined);
    const sent = await took.log();
    assert.deepEqual(sent.find((message) => message.method === "session/new")?.params._meta, { antigravity: { systemPrompt: { append: "MEMBER INSTRUCTIONS" } } });
    assert.equal(sent.find((message) => message.method === "session/prompt")?.params.prompt[0].text, "hi");
    // A resumed session has them: they are not given again.
    const resumed = start({ ...access("default"), role, sessionId: "known-session" }, participant, { FAKE_SYSTEM_PROMPT: "take" });
    await run(resumed.entry, "next");
    assert.equal(JSON.stringify((await resumed.log()).find((message) => message.method === "session/resume")?.params).includes("MEMBER INSTRUCTIONS"), false);

    // Refused as params: made again without them, and the first message carries them.
    const refused = start({ ...access("default"), role }, participant, { FAKE_SYSTEM_PROMPT: "refuse" });
    assert.equal((await run(refused.entry, "hi")).roleRuntime, "prompt-fallback");
    const refusedSent = await refused.log();
    assert.deepEqual(refusedSent.filter((message) => message.method === "session/new").map((message) => Boolean(message.params._meta)), [true, false]);
    assert.equal(refusedSent.find((message) => message.method === "session/prompt")?.params.prompt[0].text, "ROLE + hi");

    // Its first message taken with them, then the turn failed: reported, and the failure says the session holds them.
    const reported: string[] = [];
    const failure = await start({ ...access("default"), role: { ...role, promptFallbackPrompt: "ROLE + TAKEN_FAIL" } }, participant, { FAKE_SYSTEM_PROMPT: "refuse" }).entry
      .run("TAKEN_FAIL", undefined, undefined, (id) => reported.push(id), undefined, undefined, undefined, undefined, undefined).then(() => undefined, (error: unknown) => error as { roleRuntime?: string });
    assert.deepEqual([/model overloaded/.test(String(failure)), reported.length, failure?.roleRuntime], [true, 1, "prompt-fallback"]);

    const none = start({ ...access("default"), role });
    assert.equal((await run(none.entry, "hi")).roleRuntime, "prompt-fallback");
    const noneSent = await none.log();
    assert.equal(noneSent.find((message) => message.method === "session/new")?.params._meta, undefined);
    assert.equal(noneSent.find((message) => message.method === "session/prompt")?.params.prompt[0].text, "ROLE + hi");

    // A process launched for another purpose (a compaction's role has no
    // prompt): the turn that runs in it brings its own instructions.
    const reused = start({ ...access("default"), role: { ...role, promptFallbackPrompt: "" } });
    reused.entry.setTurnOptions?.({ ...access("default"), role });
    await run(reused.entry, "hi");
    assert.equal((await reused.log()).find((message) => message.method === "session/prompt")?.params.prompt[0].text, "ROLE + hi");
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
    assert.equal(
      sent.filter((message) => message.method === "session/prompt").at(-1)?.params.prompt[0].text,
      "/compact Summarize the conversation only. Do not call any tools, do not edit files, and do not start the next step; reply briefly once compacted.\n\nFocus to keep:\nkeep the plan"
    );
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

test("agy's own step list (update_steps) is the member's plan once its call completed, never a tool row; its other calls keep their rows", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    const plans: unknown[] = [];
    const rows: string[] = [];
    const result = await entry.run("do STEPS", undefined, (event) => {
      if (event.planOp) plans.push(event.planOp);
      else if (event.kind === "tool") rows.push(event.text.trim());
    }, undefined, undefined, undefined, undefined, undefined, undefined);
    assert.equal(result.content.trim(), "Done.");
    // Each list once its call completed (the update may carry only the id); a call that failed changes nothing.
    assert.deepEqual(plans, [
      { replace: [{ text: "Read a.txt", status: "in_progress" }, { text: "Say done", status: "pending" }] },
      { replace: [{ text: "Read a.txt", status: "completed" }, { text: "Say done", status: "completed" }, { text: "Extra", status: "pending" }] }
    ]);
    assert.ok(rows.some((row) => row.includes("a.txt")), `the read keeps its row: ${JSON.stringify(rows)}`);
    assert.ok(!rows.some((row) => /update_steps|Run update/i.test(row)), `no row for the step list: ${JSON.stringify(rows)}`);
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

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const steer = (entry: WarmAgentEntry, prompt: string, signal?: AbortSignal, onTaken?: () => void) =>
  entry.steer!(prompt, signal, undefined, undefined, undefined, undefined, undefined, onTaken);
/** A turn that has begun in agy (its first output came): a message sent now
 *  meets it running. */
async function working(entry: WarmAgentEntry, prompt: string, signal?: AbortSignal, onRequest?: Parameters<WarmAgentEntry["run"]>[6]): Promise<{ reply: Promise<ParticipantRunResult> }> {
  let began!: () => void;
  const begun = new Promise<void>((resolve) => { began = resolve; });
  const reply = entry.run(prompt, signal, () => began(), undefined, undefined, undefined, onRequest, undefined, undefined);
  reply.catch(() => undefined);
  await Promise.race([begun, reply.then(() => undefined, () => undefined)]);
  return { reply };
}
/** The reply of a message the CLI took into its turn. */
const joinedReply = async (taken: ReturnType<typeof steer>): Promise<ParticipantRunResult> => {
  const outcome = await taken;
  assert.equal(typeof outcome, "object", "taken into the running turn");
  return (outcome as { reply: Promise<ParticipantRunResult> }).reply;
};

test("a message sent while agy works joins its running turn, as agy's own send-now: the reply so far goes on, the rest is the message's, nothing is cancelled", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const first = (await working(entry, "SLOW")).reply;
    let taken = 0;
    const [before, after] = await Promise.all([first, joinedReply(steer(entry, "Take this now", undefined, () => { taken += 1; }))]);
    assert.deepEqual([before.ok, before.content, before.turnContinues], [true, "working", true]);
    assert.deepEqual([after.ok, after.content, after.sessionId, after.turnContinues], [true, "Hello", "known-session", undefined]);
    assert.equal(taken, 1, "told as soon as agy took it");
    const sent = await log();
    assert.deepEqual(sent.filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text), ["SLOW", "Take this now"]);
    assert.equal(sent.some((message) => message.method === "session/cancel"), false);
    // The session goes on as usual afterwards.
    assert.equal((await run(entry, "again")).content, "Hello");
  });
});

test("agy does not take a message while its turn waits on a card or a question: the card goes first and the message after that turn, or the caller runs it itself", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    // A card the app shows: not sent at all.
    let answer!: (value: unknown) => void;
    const card = new Promise((resolve) => { answer = resolve; });
    let shown!: () => void;
    const cardShown = new Promise<void>((resolve) => { shown = resolve; });
    const writing = run(entry, "WRITE", () => { shown(); return card as never; });
    await cardShown;
    assert.equal(await steer(entry, "Take this now"), "after-turn");
    answer({ outcome: { outcome: "selected", optionId: "deny" } });
    assert.equal((await writing).content, "Hello\n\nIt was denied.");
    // A question agy holds that the app does not know of: agy refuses it.
    const asking = (await working(entry, "HELD")).reply;
    assert.equal(await steer(entry, "Take this now"), "after-turn");
    const prompts = (await log()).filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text);
    assert.deepEqual(prompts, ["WRITE", "HELD", "Take this now"]);
    // With no turn running there is nothing to join.
    const controller = new AbortController();
    controller.abort();
    assert.equal(await steer(entry, "late", controller.signal), undefined);
    void asking.catch(() => undefined);
  });
});

test("Stop of a message that joined agy's turn stops the work it took over", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const first = (await working(entry, "SLOW")).reply;
    const controller = new AbortController();
    const joined = joinedReply(steer(entry, "SLOW too", controller.signal));
    assert.equal((await first).turnContinues, true);
    await pause(100);
    controller.abort();
    await assert.rejects(joined, /agy turn was cancelled/);
    assert.equal((await log()).filter((message) => message.method === "session/cancel").length, 1);
    assert.equal((await run(entry, "again")).content, "Hello");
  });
});

/** The runner's own path for a request delivered now to an agy member:
 *  `steerIntoRunningTurn` is told how it went, as for Codex. */
async function withAgyRunner<T>(
  work: (
    run: (prompt: string, extra?: CliAgentRunOptions) => Promise<ParticipantRunResult>,
    log: () => Promise<Array<Record<string, any>>>,
    runner: CliAgentRunner,
    /** The member's ACP runs themselves (no MCP config written). */
    runAcp: (prompt: string, extra?: CliAgentRunOptions, signal?: AbortSignal) => Promise<ParticipantRunResult>
  ) => Promise<T>,
  idleTimeoutMs = 60_000
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "agy-acp-runner-"));
  const script = path.join(dir, "agy.js");
  const logFile = path.join(dir, "log.jsonl");
  await writeFile(script, FAKE_AGY, "utf8");
  await writeFile(path.join(dir, "agy"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "${logFile}"\n`, { mode: 0o755 });
  const runner = new CliAgentRunner();
  // Only this fake: never an agy found on the machine.
  cliParts(runner).cliRuns.providerExecutableForRun = async () => path.join(dir, "agy");
  const warm = { conversationId: "chat-agy", participantId: participant.id, contextKey: "context-agy", idleTimeoutMs };
  const run = (prompt: string, extra: CliAgentRunOptions = {}) => runner.run(participant, prompt, dir, undefined, "chat", undefined, {
    ...access("default"), sessionId: "known-session", warm, ...extra
  });
  const log = async () => (await readFile(logFile, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
  try {
    const runAcp = (prompt: string, extra: CliAgentRunOptions = {}, signal?: AbortSignal) => (cliParts(runner).geminiRuns as any).acp.run(participant, prompt, dir, "chat", signal, {
      ...access("default"), sessionId: "known-session", warm, ...extra
    }) as Promise<ParticipantRunResult>;
    const result = await work(run, log, runner, runAcp);
    assert.equal((await log()).some((message) => message.method === "initialize"), true, "the fake agy ran");
    return result;
  } finally {
    await runner.shutdownWarmAgents().catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
}

test("a request delivered now to an agy member goes into its running turn through the runner; while a card waits it runs right after that turn", async () => {
  await withAgyRunner(async (run, log) => {
    let streamed!: () => void;
    const working = new Promise<void>((resolve) => { streamed = resolve; });
    const first = run("SLOW", { onOutput: () => streamed() });
    await working;
    const outcomes: string[] = [];
    const second = await run("Correction", { steerIntoRunningTurn: (outcome) => outcomes.push(outcome) });
    assert.deepEqual([(await first).turnContinues, second.content, outcomes], [true, "Hello", ["steered"]]);
    // A card the turn waits on: answered first (by RunCancel), then the request runs.
    let answer!: (value: unknown) => void;
    let asked!: () => void;
    const cardShown = new Promise<void>((resolve) => { asked = resolve; });
    const writing = run("WRITE", { onCodexServerRequest: () => { asked(); return new Promise((resolve) => { answer = resolve; }) as never; } });
    await cardShown;
    const after: string[] = [];
    const request = run("Correction after the card", { steerIntoRunningTurn: (outcome) => { after.push(outcome); answer({ outcome: { outcome: "selected", optionId: "deny" } }); } });
    assert.equal((await writing).content, "Hello\n\nIt was denied.");
    assert.deepEqual([(await request).content, after], ["Hello", ["after-turn"]]);
    const prompts = (await log()).filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text);
    assert.equal(prompts.filter((text: string) => text.includes("Correction after the card")).length, 1, "sent once, after the card's turn");
    assert.equal((await log()).some((message) => message.method === "session/cancel"), false, "nothing was cut");
  });
});

test("the idle timer the reply that was taken over arms never closes agy while the message that joined it still works; it does once that ends", async () => {
  await withAgyRunner(async (run, _log, runner) => {
    let streamed!: () => void;
    const working = new Promise<void>((resolve) => { streamed = resolve; });
    const first = run("SLOW", { onOutput: () => streamed() });
    await working;
    const second = run("LATER please", { steerIntoRunningTurn: () => undefined });
    assert.equal((await first).turnContinues, true);
    // The first reply's run armed the 150 ms idle timer; the message still works.
    await pause(400);
    assert.equal(cliParts(runner).warmAgents.entries.size, 1, "not closed under the running message");
    assert.equal((await second).content, "Late");
    for (let tries = 0; tries < 50 && cliParts(runner).warmAgents.entries.size > 0; tries += 1) await pause(20);
    assert.equal(cliParts(runner).warmAgents.entries.size, 0, "closed by the timer its end armed");
  }, 150);
});

test("a reply that finds the app's tools missing retires agy only after the message taken into its turn has ended", async () => {
  await withAgyRunner(async (_run, _log, runner, runAcp) => {
    const status = { ok: false };
    const appMcp = {
      url: "http://127.0.0.1:9/mcp", token: "t", toolNames: ["app_chat_get_context"], clientGenerationId: "g",
      clientStatus: () => status.ok ? { initialized: true, listedTools: true, requiredToolsPresent: true, errored: false, missingToolNames: [] } : undefined
    };
    let streamed!: () => void;
    const working = new Promise<void>((resolve) => { streamed = resolve; });
    const first = runAcp("SLOW", { appMcp, onOutput: () => streamed() });
    await working;
    const second = runAcp("LATER please", { appMcp, steerIntoRunningTurn: () => undefined });
    const before = await first;
    assert.deepEqual([before.turnContinues, before.appMcpClientFailed], [true, true]);
    status.ok = true;
    assert.equal(cliParts(runner).warmAgents.entries.size, 1, "still the process of the message that joined");
    const after = await second;
    assert.deepEqual([after.ok, after.content], [true, "Late"]);
    for (let tries = 0; tries < 50 && cliParts(runner).warmAgents.entries.size > 0; tries += 1) await pause(20);
    assert.equal(cliParts(runner).warmAgents.entries.size, 0, "retired once that message ended");
  });
});

test("a second message while the first is still on its way into agy's turn waits for that turn instead of cutting it", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const first = (await working(entry, "HOLDJOIN700")).reply;
    const joining = steer(entry, "First correction");
    await pause(50);
    assert.equal(await steer(entry, "Second correction"), "after-turn", "nothing is cut for it");
    assert.equal((await first).turnContinues, true);
    assert.equal((await joinedReply(joining)).content, "Joined");
    assert.equal((await log()).some((message) => message.method === "session/cancel"), false);
  });
});

test("a message agy holds and refuses later runs right after the turn it was to join, nothing cut", { timeout: 20_000 }, async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const first = (await working(entry, "HOLDJOIN6000 LATEREFUSE")).reply;
    // agy holds it, then refuses it while its turn waits on an answer: the
    // card is answered first (RunCancel), and the message runs after the turn.
    assert.equal(await steer(entry, "Late correction"), "after-turn");
    assert.equal((await first).turnContinues, undefined, "the turn was not taken over");
    const sent = await log();
    assert.equal(sent.filter((message) => message.method === "session/prompt" && message.params.prompt[0].text === "Late correction").length, 1);
    assert.equal(sent.some((message) => message.method === "session/cancel"), false);
  });
});

test("Stop of agy's turn while a message waits to join it ends that message with it, as a stopped turn's queue does", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    const controller = new AbortController();
    const first = (await working(entry, "HOLDJOIN5000", controller.signal)).reply;
    const joining = steer(entry, "Correction");
    await pause(50);
    controller.abort();
    await assert.rejects(first, /agy turn was cancelled/);
    await assert.rejects(joinedReply(joining), /agy turn was cancelled/);
    // The session goes on with the next message.
    assert.equal((await run(entry, "again")).content, "Hello");
  });
});

test("a turn that ends here before agy answered it (its time ran out) never hands what is left of it to the message waiting to join", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    let working!: () => void;
    const holding = new Promise<void>((resolve) => { working = resolve; });
    // Its time (1.5 s) runs from its prompt: the message is sent as agy works on it.
    const first = entry.run("HOLDJOIN5000", undefined, () => working(), undefined, 1_500, undefined, undefined, undefined, undefined);
    await holding;
    const joining = steer(entry, "Correction");
    await assert.rejects(first, /timed out/);
    await assert.rejects(joinedReply(joining), /ended before the message could join it/);
  });
});

test("Stop of a message agy holds behind its turn ends it at once; agy's work on it is cancelled once the turn ends, and that turn was not taken over", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const first = (await working(entry, "HOLDJOIN700")).reply;
    const controller = new AbortController();
    let taken = false;
    const joining = steer(entry, "Correction", controller.signal, () => { taken = true; });
    await pause(50);
    const stoppedAt = Date.now();
    controller.abort();
    await assert.rejects(joinedReply(joining), /agy turn was cancelled/);
    assert.equal(taken, false, "taking back a waiting message never acknowledges delivery");
    assert.ok(Date.now() - stoppedAt < 500, "ended at once, not when the held turn ended");
    assert.equal((await first).turnContinues, undefined, "nothing took the turn over");
    await pause(100);
    assert.equal((await log()).filter((message) => message.method === "session/cancel").length, 1, "its prompt was cancelled as agy went on with it");
  });
});

test("Stop of the turn a request delivered now was joining is a stop for that request: agy's process stays for the next message", async () => {
  await withAgyRunner(async (_run, log, runner, runAcp) => {
    const controller = new AbortController();
    let began!: () => void;
    const begun = new Promise<void>((resolve) => { began = resolve; });
    const first = runAcp("HOLDJOIN5000", { onOutput: () => began() }, controller.signal);
    await begun;
    const outcomes: string[] = [];
    let sent = false;
    const request = runAcp("Correction", { steerIntoRunningTurn: (outcome) => outcomes.push(outcome), onPromptSent: () => { sent = true; } });
    await pause(100);
    controller.abort();
    assert.equal((await first).ok, false);
    const stopped = await request;
    assert.deepEqual([stopped.ok, outcomes], [false, ["steered"]]);
    assert.equal(sent, false, "the failed join is not replayed or reported as delivered");
    assert.equal(cliParts(runner).warmAgents.entries.size, 1, "a stop, not a broken process: it stays");
    assert.equal((await runAcp("again")).content, "Hello");
    assert.equal((await log()).filter((message) => message.method === "initialize").length, 1, "the same process answered");
  });
});

test("agy /compact: bare without a focus; with one, the frame and the focus exactly as given", () => {
  assert.equal(buildAntigravityCompactPrompt(undefined), "/compact");
  assert.equal(buildAntigravityCompactPrompt("  "), "/compact");
  const frame = "/compact Summarize the conversation only. Do not call any tools, do not edit files, and do not start the next step; reply briefly once compacted.\n\nFocus to keep:\n";
  // What the summary is asked to keep goes through untouched: next steps, plans, decisions, any language.
  for (const focus of [
    "Done: repro written. Next step: run the e2e repro and fix cancelRun.",
    "Next step: do not deploy without approval.",
    "Keep the migration plan. Next steps: 1) move storage to sqlite 2) add the index on chat_id. Branch feat/storage.",
    "**Next steps:** run tests. User's decisions: never touch billing.",
    "Следующий шаг: запустить тесты.\nProchaine étape : déployer.\n下一步：运行测试"
  ]) {
    assert.equal(buildAntigravityCompactPrompt(`  ${focus}\n`), `${frame}${focus}`);
  }
});

test("agy /compact succeeds only when agy ends it normally; a stopped, refused or timed-out one fails and says whether the context was compacted", async () => {
  await withFakeAgy(async (start) => {
    const compacted = (error: unknown) => {
      const failure = error as { contextCompacted?: boolean; contextUsage?: { usedTokens: number } };
      return [failure.contextCompacted ?? false, failure.contextUsage?.usedTokens];
    };
    // A tool call after the context shrank: stopped, refused, and a failure.
    // A smaller figure is no record that agy compacted (its CHECKPOINT is).
    const shrunk = start({ ...access("default"), sessionId: "known-session" });
    const runaway = await shrunk.entry.compact!("RUNAWAY_SHRINK", undefined, undefined).then(() => undefined, (error: unknown) => error);
    assert.match(String(runaway), /compaction tried to call a tool \(write_file\) and was stopped/);
    assert.deepEqual(compacted(runaway), [false, undefined]);
    let sent = await shrunk.log(); for (let i = 0; i < 100 && !sent.some((m) => m.id === "1"); i += 1) sent = await pause(20).then(() => shrunk.log()); // its answer may come after
    assert.deepEqual([sent.some((m) => m.method === "session/cancel"), sent.find((m) => m.id === "1")?.result?.outcome?.optionId], [true, "deny"]);
    // agy's own step list is a tool call too: stopped.
    const steps = await start({ ...access("default"), sessionId: "known-session" }).entry.compact!("STEPS", undefined, undefined).then(() => undefined, (error: unknown) => error);
    assert.match(String(steps), /compaction tried to call a tool \(update_steps\) and was stopped/);
    // A refusal (or a limit) ends it early: a failure, whatever its figure.
    await assert.rejects(start({ ...access("default"), sessionId: "known-session" }).entry.compact!("REFUSED", undefined, undefined), /compaction ended early \(refusal\)/);
    // A pending ask_question completes on /compact and does not stop it.
    const withQ = start({ ...access("default"), sessionId: "known-session" });
    assert.ok((await run(withQ.entry, "ASKQ")).askedUserQuestion);
    assert.equal((await withQ.entry.compact!("keep plan", undefined, undefined)).ok, true);
    // A timeout is a failure even after the context shrank; its process is retired.
    const timedOutShrunk = start({ ...access("default"), sessionId: "known-session", timeoutMs: 120 });
    const timedOut = await timedOutShrunk.entry.compact!("HANG_SHRINK", undefined, undefined).then(() => undefined, (error: unknown) => error);
    assert.match(String(timedOut), /timed out/);
    assert.deepEqual([...compacted(timedOut), timedOutShrunk.entry.unusable], [false, undefined, true]);
    const hung = await start({ ...access("default"), sessionId: "known-session", timeoutMs: 120 }).entry.compact!("HANG_NO_SHRINK", undefined, undefined).then(() => undefined, (error: unknown) => error);
    assert.match(String(hung), /timed out/);
    assert.deepEqual(compacted(hung), [false, undefined]);
    // A compaction that gave no smaller figure tells the meter none.
    const stale = start({ ...access("default"), sessionId: "known-session" });
    await run(stale.entry, "LARGE_TURN");
    assert.equal((await stale.entry.compact!("STALE_LARGE", undefined, undefined)).contextUsage, undefined);
  });
});

test("agy's own compaction is read from its transcript (its CHECKPOINT step), not guessed from its figures", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "agy-acp-home-"));
  const realHome = process.env.HOME;
  process.env.HOME = home;
  try {
    await withFakeAgy(async (start) => {
      const env = { FAKE_AGY_TRANSCRIPTS: "1", HOME: home };
      type Row = { text: string; detail?: string };
      const rows = (events: Row[]) => (event: { kind: string; text: string; activityDetail?: string }) => { if (event.kind === "tool") events.push({ text: event.text.trim(), detail: event.activityDetail }); };
      const counted: string[] = [];
      const member = start({ ...access("default"), sessionId: "known-session" }, participant, env, (scopeKey) => counted.push(scopeKey));
      const turn = (word: string, events: Row[]) => member.entry.run(word, undefined, rows(events), undefined, undefined, undefined, undefined, undefined, undefined);
      const failure = (word: string) => member.entry.compact!(word, undefined, undefined).then(() => undefined, (error: unknown) => error as { contextCompacted?: boolean });
      // A drop in its figures with no CHECKPOINT: no row, nothing counted.
      const dropped: Row[] = []; await turn("DROP_ONLY", dropped);
      assert.deepEqual([dropped, counted], [[], []]);
      // Its automatic compaction (a CHECKPOINT during a turn): one row, counted once.
      const auto: Row[] = [];
      assert.deepEqual([(await turn("AUTOCOMPACT", auto)).ok, auto, counted], [true, [{ text: "Conversation compacted", detail: "Automatic" }], ["s"]]);
      // The next turn reads only what was written since: no second row.
      const after: Row[] = []; await turn("SMALL_TURN", after);
      assert.deepEqual([after, counted.length], [[], 1]);
      // /compact's own CHECKPOINT is the command's result, not an automatic one (told at once, for a restart).
      const recorded = await member.entry.compact!("CHECKPOINT_ONLY", undefined, undefined);
      assert.deepEqual([recorded.ok, recorded.contextUsage, counted.length], [true, undefined, 2]);
      // One agy writes after its /compact answered is that /compact's: no row in the next turn, no record of a /compact refused next.
      await member.entry.compact!("LATE_CHECKPOINT", undefined, undefined); await turn("SMALL_TURN", after);
      await member.entry.compact!("LATE_CHECKPOINT", undefined, undefined);
      const refused = await failure("REFUSED");
      assert.deepEqual([after, counted.length, String(refused).includes("refusal"), refused?.contextCompacted], [[], 2, true, undefined]);
      // One that failed with no record and wrote it after it answered compacted after all: counted, no row.
      assert.match(String(await failure("LATE_CHECKPOINT REFUSE")), /refusal/);
      await turn("SMALL_TURN", after);
      assert.deepEqual([after, counted.length], [[], 3]);
      // One that wrote its CHECKPOINT and then tried a tool failed, with its context compacted.
      const runaway = await failure("CHECKPOINT_TOOL");
      assert.deepEqual([/tried to call a tool/.test(String(runaway)), runaway?.contextCompacted], [true, true]);
    });
  } finally {
    if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
    await rm(home, { recursive: true, force: true });
  }
});
