import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CliTranscriptMark, ParticipantConfig } from "../../../../shared/types";
import { defaultChatAgentPermissions } from "../../../../shared/agentPermissions";
import { applyChatAccessOptionById } from "../../../../shared/chatAccessModes";
import { AntigravityAcpProcess } from "../gemini/antigravityAcp";
import { withTempDir } from "../runs/records";
import type { CliAgentRunOptions, WarmAgentEntry } from "../types";

// The Antigravity member's tests share a small agy (FAKE_AGY) and how they start it.
export const participant = { id: "agy-1", label: "Antigravity", kind: "gemini-cli", enabled: true } as ParticipantConfig;

export function access(id: string, extra: Partial<ReturnType<typeof defaultChatAgentPermissions>> = {}): CliAgentRunOptions {
  const applied = applyChatAccessOptionById("gemini-cli", id, { ...defaultChatAgentPermissions(), ...extra });
  return { agentMode: applied.agentMode, permissions: applied.permissions };
}

export const WRITE = { name: "write_file", kind: "edit", title: "File hello.txt", rawInput: { Path: "/w/hello.txt", Content: "hi\n" }, content: [{ type: "diff", path: "/w/hello.txt", newText: "hi\n" }] };
export const LS = { name: "run_command", kind: "execute", title: "ls -la", rawInput: { CommandLine: "ls -la", Cwd: "/w", toolSummary: "List directory contents" } };
export const APP_TOOL = { name: "mcp_accord_agents_app_chat_get_context", kind: "other", title: "Run mcp_accord_agents_app_chat_get_context", rawInput: { toolSummary: "Read the chat" } };
export const LAZY_APP_TOOL = {
  name: "call_mcp_tool",
  kind: "other",
  title: "MCP Tool app_chat_set_title",
  rawInput: { ServerName: "accord_agents", ToolName: "app_chat_set_title", Arguments: { title: "Quick check" } }
};
export const LAZY_OTHER_MCP = {
  name: "call_mcp_tool",
  kind: "other",
  title: "MCP Tool app_chat_set_title",
  rawInput: { ServerName: "third_party", ToolName: "app_chat_set_title", Arguments: {} }
};

// A small `agy acp` in place of agy: it answers initialize, session/new,
// resume (a session it cannot read fails as agy's does) and load, streams a
// reply, asks before a write, a command or an app tool, and honours
// session/cancel. What it was sent goes to a log file.
export const FAKE_AGY = String.raw`
const fs = require("node:fs");
const log = process.argv[2];
const known = new Set(["known-session"]);
let buffer = "";
let pending = null; let late = null; // a /compact's CHECKPOINT written after it answered: at the next prompt, or as it exits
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
const step = (sessionId, type, at = new Date()) => {
  if (!process.env.FAKE_AGY_TRANSCRIPTS) return;
  const dir = require("node:path").join(process.env.HOME, ".gemini", "antigravity-cli", "brain", sessionId, ".system_generated", "logs");
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(require("node:path").join(dir, "transcript.jsonl"), JSON.stringify({ type, source: "SYSTEM", created_at: at.toISOString().slice(0, 19) + "Z" }) + "\n");
};
const checkpoint = (sessionId, at) => step(sessionId, "CHECKPOINT", at);
process.on("SIGTERM", () => { if (late) checkpoint(late.sid, late.at || undefined); process.exit(0); });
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
      agentCapabilities: {
        ...(process.env.FAKE_NO_FORK ? {} : { sessionCapabilities: { fork: {} } }),
        ...(process.env.FAKE_SYSTEM_PROMPT ? { _meta: { antigravity: { systemPrompt: { append: true } } } } : {})
      } } }), process.env.FAKE_SLOW_START ? 600 : 0);
    else if (message.method === "session/fork") {
      const msgId = message.params._meta && message.params._meta.jetbrains && message.params._meta.jetbrains.air && message.params._meta.jetbrains.air.fork && message.params._meta.jetbrains.air.fork.messageId;
      if (!known.has(sid) && sid !== "earlier-session") send({ id: message.id, error: { code: -32002, message: "Session not found: " + sid } });
      else if (msgId === "step-99999") send({ id: message.id, error: { code: -32602, message: "Failed to fork session " + sid + ": invalid_argument: conversation " + sid + " has no step 99999 to fork at" } });
      else if (msgId === "bad") send({ id: message.id, error: { code: -32602, message: 'fork point message "bad" is not a message of this agent' } });
      else { const nextId = process.env.FAKE_FORK_SELF_ID ? sid : "forked-session"; known.add(nextId); send({ id: message.id, result: opened(nextId) }); }
    }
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
      const text = message.params.prompt.map((block) => block.text || "").join(""); if (late) { checkpoint(late.sid, late.at || undefined); late = null; } step(sid, "USER_INPUT");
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
        update(sid, { sessionUpdate: "agent_message_chunk", messageId: "step-1", content: { type: "text", text: "Hello" } });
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
      if (text.includes("OTHER_ASK")) { send({ id: "1", method: "session/request_permission", params: { sessionId: "other-session", toolCall: { toolCallId: "call_1", ...asks.WRITE }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] } }); send({ id: message.id, error: { code: -32603, message: "agent executor error: quota exhausted" } }); pending = null; continue; }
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
      if (text.startsWith("/compact") && text.includes("FIRST_FIGURE")) { update(sid, { sessionUpdate: "usage_update", used: 56000, size: 1048576 }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.startsWith("/compact") && text.includes("STALE_LARGE")) { update(sid, { sessionUpdate: "usage_update", used: 326100, size: 1048576 }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.startsWith("/compact") && text.includes("HANG_SHRINK")) { update(sid, { sessionUpdate: "usage_update", used: 326000, size: 1048576 }); update(sid, { sessionUpdate: "usage_update", used: 56000, size: 1048576 }); pending.ignoreCancel = true; continue; }
      if (text.startsWith("/compact") && text.includes("HANG_NO_SHRINK")) { pending.ignoreCancel = true; continue; }
      if (text.startsWith("/compact") && text.includes("REFUSED")) { update(sid, { sessionUpdate: "usage_update", used: 22382, size: 1048576 }); send({ id: message.id, result: { stopReason: "refusal" } }); pending = null; continue; }
      if (text.startsWith("/compact") && text.includes("CHECKPOINT_TOOL")) { checkpoint(sid); update(sid, { sessionUpdate: "tool_call", toolCallId: "call_1", status: "in_progress", ...asks.WRITE }); continue; }
      if (text.startsWith("/compact") && text.includes("LATE_CHECKPOINT")) { late = { sid, at: text.includes("NOW") ? null : new Date(Date.now() - 2000) }; send({ id: message.id, result: { stopReason: text.includes("REFUSE") ? "refusal" : "end_turn" } }); pending = null; continue; }
      if (text.startsWith("/compact") && text.includes("CHECKPOINT_ONLY")) { checkpoint(sid); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.startsWith("/compact") && text.includes("STEPS")) { update(sid, { sessionUpdate: "tool_call", toolCallId: "call_st", name: "update_steps", kind: "other", title: "Run update_steps", status: "pending", rawInput: {} }); continue; }
      if (text.startsWith("/compact")) { checkpoint(sid); update(sid, { sessionUpdate: "usage_update", used: 22382, size: 1048576 }); send({ id: message.id, result: { stopReason: "end_turn", usage: { totalTokens: 22382 } } }); pending = null; continue; }
      if (text.includes("LARGE_TURN")) { update(sid, { sessionUpdate: "usage_update", used: 326000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Big." } }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.includes("SMALL_TURN")) { update(sid, { sessionUpdate: "usage_update", used: 56000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Small." } }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.includes("STEER_COMPACT")) { update(sid, { sessionUpdate: "usage_update", used: 512000, size: 1048576 }); if (!text.includes("LATE")) update(sid, { sessionUpdate: "usage_update", used: 60000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "holding" } }); continue; }
      if (text.includes("STEER_AFTER")) { update(sid, { sessionUpdate: "usage_update", used: 65000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Joined." } }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.includes("AUTO_NO_FIGURE")) { const id = message.id; update(sid, { sessionUpdate: "usage_update", used: 326000, size: 1048576 }); setTimeout(() => { checkpoint(sid); send({ id, result: { stopReason: "end_turn" } }); }, 20); pending = null; continue; }
      if (text.includes("AUTOCOMPACT")) { update(sid, { sessionUpdate: "usage_update", used: 512000, size: 1048576 }); checkpoint(sid); update(sid, { sessionUpdate: "usage_update", used: 60000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      if (text.includes("DROP_ONLY")) { update(sid, { sessionUpdate: "usage_update", used: 512000, size: 1048576 }); update(sid, { sessionUpdate: "usage_update", used: 60000, size: 1048576 }); update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } }); send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; continue; }
      // Its record of a compaction written after the turn answered, while it stays up.
      if (text.includes("CHECKPOINT_AFTER")) { send({ id: message.id, result: { stopReason: "end_turn" } }); pending = null; setTimeout(() => checkpoint(sid), 30); continue; }
      if (text.includes("QUIET")) continue; // at work on it, nothing shown yet
      if (text.includes("SLOW_CHECKPOINT")) { checkpoint(sid); if (text.includes("TWICE")) late = { sid, at: null }; } // auto-compacted early (TWICE: again before the next)
      const browse = { toolCallId: "browse", name: "mcp_playwright_browser_navigate" }; // completed without its arguments
      if (text.includes("BROWSE")) update(sid, { sessionUpdate: "tool_call", status: "in_progress", ...browse, rawInput: { url: "https://a.dev/" } });
      if (text.includes("LOADED")) update(sid, { sessionUpdate: "tool_call_update", status: "completed", ...browse });
      if (text.includes("SLOW")) { update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "working" } }); continue; }
      const ask = Object.keys(asks).find((word) => text.includes(word));
      update(sid, { sessionUpdate: "agent_message_chunk", messageId: "step-1", content: { type: "text", text: "Hello" } });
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
      update(pending.sid, { sessionUpdate: "agent_message_chunk", messageId: "step-3", content: { type: "text", text: allowed ? "Done." : "It was denied." } });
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

export function withFakeAgy<T>(work: (start: (options: CliAgentRunOptions, member?: ParticipantConfig, env?: NodeJS.ProcessEnv, onCompact?: (scopeKey: string) => void, recordsMark?: CliTranscriptMark) => { entry: WarmAgentEntry; log: () => Promise<Array<Record<string, any>>> }) => Promise<T>): Promise<T> {
  return withTempDir("agy-acp-test-", async (dir) => {
    const script = path.join(dir, "agy.js");
    await writeFile(script, FAKE_AGY, "utf8");
    const entries: WarmAgentEntry[] = [];
    try {
      return await work((options, member = participant, env, onCompact, recordsMark) => {
        const logFile = path.join(dir, `log-${entries.length}.jsonl`);
        const child = spawn(process.execPath, [script, logFile], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env } });
        const entry = new AntigravityAcpProcess({
          cli: { cliRuns: { runTimeoutMs: 60_000 } as never, warmAgentClose: {} as never, warmAgents: {
            noteMemberCompaction: onCompact ?? (() => undefined),
            takeRecordsMark: () => { const mark = recordsMark; recordsMark = undefined; return mark; }
          } },
          debugLogs: undefined, child, key: "k", scopeKey: "s", participant: member, repoPath: "/w", kind: "chat", options
        }).start();
        entries.push(entry);
        const log = async () => (await readFile(logFile, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
        return { entry, log };
      });
    } finally {
      for (const entry of entries) entry.process.kill();
    }
  });
}

export const run = (entry: WarmAgentEntry, prompt: string, onRequest?: Parameters<WarmAgentEntry["run"]>[6], onSessionId?: (id: string) => void, signal?: AbortSignal) =>
  entry.run(prompt, signal, undefined, onSessionId, undefined, undefined, onRequest, undefined, undefined);

export function withTempHome<T>(prefix: string, work: (home: string) => Promise<T>): Promise<T> {
  return withTempDir(prefix, async (home) => {
    const realHome = process.env.HOME;
    process.env.HOME = home;
    try {
      return await work(home);
    } finally {
      if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
    }
  });
}
