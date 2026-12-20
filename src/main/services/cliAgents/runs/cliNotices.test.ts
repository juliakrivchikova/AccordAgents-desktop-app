import assert from "node:assert/strict";
import test from "node:test";
import { appendChatActivity } from "../../chat/turns/replyMessages";
import type { ChatActivityAccumulator } from "../../chat/turns/types";
import type { CliAgentOutputCallback, CliAgentOutputEvent } from "../types";
import { noteAcpThought } from "../acp/acpUpdates";
import type { AcpTurn } from "../acp/acpTypes";
import { applyClaudeNotices, type ClaudeNotices } from "../claude/claudeNotices";
import { handleCodexAppServerNotice, handleCodexProcessNotice, type CodexProcessNotices } from "../codex/appServerNotices";
import { handleGrokNotice } from "../grok/grokNotices";
import { endCliStatusRow, showCliStatusRow, type CliStatusRows } from "./outputText";

/** The reply's rows after `feed`, as the chat folds a CLI's output (replyMessages.ts): kind, words, status, detail. */
function rows(feed: (out: CliAgentOutputCallback) => void): string[] {
  let acc: ChatActivityAccumulator = { events: [], sequence: 0, omittedCount: 0 };
  feed((event) => { acc = appendChatActivity("run", acc, event); });
  return acc.events.map((event) => [event.kind, event.label, event.status, event.detail].filter(Boolean).join(" | "));
}

const block = (type: string, extra: Record<string, unknown>) => ({ type: "stream_event", event: { type, index: 0, ...extra } });

test("a row its CLI took back is not counted as left out: a reply with nothing else said \"1 earlier activity omitted.\"", () => {
  let acc: ChatActivityAccumulator = { events: [], sequence: 0, omittedCount: 0 };
  const events: CliAgentOutputEvent[] = [
    { kind: "tool", text: "Thinking\n", activityItemId: "t1", activityStatus: "started" },
    { kind: "tool", text: "", activityItemId: "t1", activityRemove: true },
    { kind: "tool", text: "Reading a.ts\n", activityItemId: "r1" }
  ];
  for (const event of events) acc = appendChatActivity("run", acc, event);
  assert.equal(acc.omittedCount, 0);
  assert.deepEqual(acc.events.map((event) => event.label), ["Reading a.ts"]);
});

test("Claude Code: its thinking folds to Thought for Ns, and goes when it was narration; its notices, hooks and limits as its terminal says them", () => {
  const warned = new Set<string>();
  const notices: ClaudeNotices = {};
  assert.deepEqual(rows((out) => {
    const say = (record: Record<string, unknown>) => applyClaudeNotices(notices, record, out, warned);
    say(block("content_block_start", { content_block: { type: "thinking" } }));
    say(block("content_block_delta", { delta: { type: "thinking_delta", thinking: "Plan it" } }));
    say(block("content_block_stop", {}));
    say({ type: "system", subtype: "model_fallback", fallback_model: "sonnet", original_model: "opus" });
    say({ type: "system", subtype: "notification", text: "Low disk", color: "warning" });
    say({ type: "system", subtype: "informational", content: "Only in transcript", level: "info" });
    say({ type: "system", subtype: "hook_started", hook_id: "a", hook_event: "PreToolUse" });
    say({ type: "system", subtype: "hook_response", hook_id: "a", hook_event: "PreToolUse", outcome: "success" });
    say({ type: "system", subtype: "hook_started", hook_id: "b", hook_event: "Stop" });
    say({ type: "system", subtype: "hook_response", hook_id: "b", hook_event: "Stop", outcome: "error", stderr: "exit 2\n" });
    for (let i = 0; i < 2; i += 1) say({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", rateLimitType: "five_hour", surpassedThreshold: 0.9 } });
    say({ type: "system", subtype: "task_progress", tool_use_id: "t1", description: "Explore the repo", last_tool_name: "Read" });
    say({ type: "system", subtype: "hook_started", hook_id: "c", hook_event: "PostToolUse" });
    say({ type: "result" }); // a hook the reply ended before goes with it
  }), [
    "tool | Thought for 1s | completed | Plan it",
    "status | Switched to sonnet because opus is not available | completed",
    "warning | Low disk | completed",
    "status | Stop hook failed | failed | exit 2",
    "warning | Over 90% of your 5-hour limit used | completed",
    "tool | Agent(Explore the repo) · Read | started"
  ]);
  // 2.1.337 sends the block's assistant record before its content_block_stop (the User's turn of 2026-12-19); either order.
  const narrated = (stopFirst: boolean) => rows((out) => {
    const said = { type: "assistant", narration_block_indexes: [0], message: { content: [{ type: "thinking", thinking: "Said aloud" }] } };
    applyClaudeNotices(notices, block("content_block_start", { content_block: { type: "thinking" } }), out, warned);
    applyClaudeNotices(notices, block("content_block_delta", { delta: { type: "thinking_delta", thinking: "Said aloud" } }), out, warned);
    if (stopFirst) applyClaudeNotices(notices, block("content_block_stop", {}), out, warned);
    applyClaudeNotices(notices, said, out, warned);
    if (!stopFirst) applyClaudeNotices(notices, block("content_block_stop", {}), out, warned);
  });
  assert.deepEqual(narrated(false), []);
  assert.deepEqual(narrated(true), []);
  // Its record after the next thinking block began: the folded one goes, the one in progress stays.
  assert.deepEqual(rows((out) => {
    const say = (record: Record<string, unknown>) => applyClaudeNotices(notices, record, out, warned);
    say(block("content_block_start", { content_block: { type: "thinking" } }));
    say(block("content_block_delta", { delta: { type: "thinking_delta", thinking: "Said aloud" } }));
    say(block("content_block_stop", {}));
    say({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "thinking" } } });
    say({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "thinking_delta", thinking: "Real thought" } } });
    say({ type: "assistant", narration_block_indexes: [0], message: { content: [{ type: "thinking", thinking: "Said aloud" }] } });
  }).map((row) => row.split(" | ")[0]), ["tool"]);
  assert.equal(notices.lastThought, undefined);
});

test("a hook running shows nothing, for Claude Code or Codex: hooks run on every tool call, and a row for each flashed (the User, 2026-12-19)", () => {
  const seen: string[] = [];
  const out: CliAgentOutputCallback = (event) => { seen.push(event.text.trim()); };
  applyClaudeNotices({}, { type: "system", subtype: "hook_started", hook_id: "a", hook_event: "PreToolUse" }, out, new Set());
  applyClaudeNotices({}, { type: "system", subtype: "hook_response", hook_id: "a", hook_event: "PreToolUse", outcome: "success" }, out, new Set());
  const holder = { onOutput: out };
  handleCodexAppServerNotice("hook/started", { run: { id: "h", status: "running", statusMessage: "Checking" } }, holder);
  handleCodexAppServerNotice("hook/completed", { run: { id: "h", status: "completed" } }, holder);
  assert.deepEqual(seen, []);
  handleCodexAppServerNotice("hook/completed", { run: { id: "h2", status: "blocked" } }, holder);
  assert.deepEqual(seen, ["Blocked by hook"]);
});

test("Codex: its reasoning's latest line while it thinks, gone after; MCP servers starting; each plan-limit threshold once", () => {
  const holder: { onOutput?: CliAgentOutputCallback } = {};
  const notices: CodexProcessNotices = { failures: new Map(), limitIndex: { primary: 0, secondary: 0 } };
  const result = rows((out) => {
    holder.onOutput = out;
    handleCodexAppServerNotice("item/reasoning/summaryTextDelta", { itemId: "r", delta: "**Reading files**\n\nmore" }, holder);
    handleCodexAppServerNotice("item/reasoning/summaryTextDelta", { itemId: "r2", delta: "**Checking**\n\nmore" }, holder);
    // Between turns: nothing to say it in, so the turn after says it.
    handleCodexProcessNotice("account/rateLimits/updated", { rateLimits: { planType: "pro", primary: { usedPercent: 91, windowDurationMins: 300 } } }, notices, undefined);
    handleCodexProcessNotice("mcpServer/startupStatus/updated", { name: "b", status: "starting" }, notices, out);
    handleCodexProcessNotice("mcpServer/startupStatus/updated", { name: "a", status: "starting" }, notices, out);
    handleCodexProcessNotice("mcpServer/startupStatus/updated", { name: "b", status: "failed" }, notices, out);
    handleCodexProcessNotice("mcpServer/startupStatus/updated", { name: "a", status: "ready" }, notices, out);
    for (const usedPercent of [60, 91, 92]) {
      handleCodexProcessNotice("account/rateLimits/updated", { rateLimits: { planType: "pro", primary: { usedPercent, windowDurationMins: 300 } } }, notices, out);
    }
  });
  assert.deepEqual(result, [
    "tool | Thinking | started | Checking",
    "warning | MCP client for `b` failed to start | completed",
    "warning | Heads up, you have less than 10% of your 5h limit left. Run /status for a breakdown. | completed"
  ]);
  const shown: string[] = [];
  handleCodexProcessNotice("mcpServer/startupStatus/updated", { name: "x", status: "starting" }, { failures: new Map(), limitIndex: { primary: 0, secondary: 0 } }, (event) => shown.push(event.text.trim()));
  assert.deepEqual(shown, ["Booting MCP server: x"]);
});

test("Grok: MCP start and auto-compaction rows in its words; ACP thinking folds when it answers", () => {
  const status: CliStatusRows = {};
  const logged: string[] = [];
  const log = (what: string) => { logged.push(what); };
  assert.deepEqual(rows((out) => {
    handleGrokNotice("_x.ai/mcp/init_progress", { total: 2, connected: 0 }, status, out, log);
    handleGrokNotice("_x.ai/mcp_initialized", {}, status, out, log);
    handleGrokNotice("_x.ai/session_notification", { update: { sessionUpdate: "auto_compact_started" } }, status, out, log);
    handleGrokNotice("_x.ai/session_notification", { update: { sessionUpdate: "auto_compact_failed", error: "too big" } }, status, out, log);
    handleGrokNotice("_x.ai/session_notification", { update: { sessionUpdate: "retry_state", state: { attempt: 2, max_retries: 5 } } }, status, out, log);
    const turn = { onOutput: out } as AcpTurn;
    noteAcpThought(turn, "agent_thought_chunk", { content: { type: "text", text: "Hmm" } });
    noteAcpThought(turn, "agent_message_chunk", {});
  }), [
    "status | Auto-compaction failed | failed | too big",
    "status | Retrying (attempt 2 of 5) | started",
    "tool | Thought for 1s | completed | Hmm"
  ]);
  assert.deepEqual(logged, ["retry_state"]);
});

test("a row that only shows while it lasts (Starting <CLI>) goes; one with nothing to show it in is never made", () => {
  const starting: CliStatusRows = {};
  assert.deepEqual(rows((out) => {
    showCliStatusRow(starting, out, "Starting Grok", undefined, "startRow");
    endCliStatusRow(starting, out, "remove", "startRow");
  }), []);
  showCliStatusRow(starting, undefined, "Starting Grok", undefined, "startRow");
  assert.equal(starting.startRow, undefined);
});
