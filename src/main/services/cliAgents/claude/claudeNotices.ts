import type { CliAgentOutputCallback } from "../types";
import { emitStatusRow, emitWarningRow, endCliThought, endHookRows, noteCliThought, noteHookRow, type CliStatusRows, type CliThought } from "../runs/outputText";
import { asRecord, stringField } from "../runs/records";
import { cliOneLine } from "../../cliToolActivity";
import { extractClaudeNarrationTexts } from "./streamText";

/** A reply's status rows and thinking (claudeNotices.ts, apiRetry.ts). */
export interface ClaudeNotices extends CliStatusRows {
  thought?: CliThought;
  /** The stream's index of the thinking block in progress. */
  thinkingBlock?: unknown;
  lastThought?: CliThought; // the thought last folded: narration said after its content_block_stop goes too
  hooks?: Set<string>;
  /** What each running subagent is doing (its Agent call's id → its description). */
  subagents?: Map<string, string>;
}

const CLAUDE_LIMIT_NAMES: Record<string, string> = {
  five_hour: "5-hour limit", seven_day: "weekly limit", seven_day_opus: "Opus limit", seven_day_sonnet: "Sonnet limit", overage: "usage credit limit"
};

/**
 * What Claude Code's terminal shows of a step besides its tools and words
 * (2.1.337): its thinking ("Thinking", then "Thought for Ns", which opens to
 * it), its notifications and informational lines, a switch to its fallback
 * model, a subagent's progress and retries on that subagent's row, its hooks
 * while they run (gone once done, unless one failed) and a plan limit it
 * nears, once per limit and threshold of the process (`warned`).
 */
export function applyClaudeNotices(notices: ClaudeNotices, record: Record<string, unknown>, onOutput: CliAgentOutputCallback | undefined, warned: Set<string>): void {
  const type = stringField(record, "type");
  const subagentRetry = type === "tool_progress" ? asRecord(record.subagent_retry) : undefined;
  if (subagentRetry) {
    const seconds = typeof subagentRetry.retry_delay_ms === "number" ? Math.round(subagentRetry.retry_delay_ms / 1000) : 0;
    return noteSubagent(notices, record, `API error · ${seconds > 0 ? `retrying in ${seconds}s` : "retrying…"} · attempt ${subagentRetry.attempt}/${subagentRetry.max_retries}`, onOutput);
  }
  if (record.parent_tool_use_id !== undefined && record.parent_tool_use_id !== null) return;
  if (type === "stream_event") return noteClaudeThinking(notices, asRecord(record.event), onOutput);
  if (type === "result" || type === "error") endHookRows(notices, onOutput);
  if (type === "result" || type === "error") return endCliThought(notices, onOutput);
  const narrated = type === "assistant" ? notices.thought ?? notices.lastThought : undefined;
  // A thinking block that is narration is the model's words (streamText.ts), no thought; 2.1.337 sends its assistant record before its content_block_stop.
  if (narrated && extractClaudeNarrationTexts(record).includes(narrated.text.trim())) {
    onOutput?.({ kind: "tool", text: "", activityItemId: narrated.itemId, activityRemove: true });
    if (narrated === notices.thought) notices.thought = notices.thinkingBlock = undefined;
  }
  if (type === "rate_limit_event") return noteClaudeLimit(asRecord(record.rate_limit_info), onOutput, warned);
  if (type !== "system") return;
  const subtype = stringField(record, "subtype");
  if (subtype === "notification") {
    const text = stringField(record, "text"), color = stringField(record, "color");
    if (color === "warning" || color === "error") emitWarningRow(onOutput, text);
    else if (text) emitStatusRow(onOutput, text, "completed");
  } else if (subtype === "informational") {
    // "info" shows only in its transcript mode; "notice" and "suggestion" in its gray lines, "warning" stands out.
    const content = stringField(record, "content"), level = stringField(record, "level"), toolUse = stringField(record, "tool_use_id");
    if (level === "warning") emitWarningRow(onOutput, content);
    else if (content && level !== "info") emitStatusRow(onOutput, content, "completed", toolUse && `info:${toolUse}`);
  } else if (subtype === "model_fallback") {
    const said = stringField(record, "content") ?? `Switched to ${stringField(record, "fallback_model")} because ${stringField(record, "original_model")} is not available`;
    emitStatusRow(onOutput, said, "completed");
  } else if (subtype === "task_progress") {
    noteSubagent(notices, record, stringField(record, "summary") ?? stringField(record, "last_tool_name"), onOutput);
  } else if (subtype === "hook_started" || subtype === "hook_response") {
    const itemId = `hook:${stringField(record, "hook_id")}`, event = stringField(record, "hook_event") ?? "", outcome = stringField(record, "outcome");
    noteHookRow(notices, itemId, subtype === "hook_started");
    if (subtype === "hook_started") emitStatusRow(onOutput, `Running ${event} hook`, "started", itemId);
    else if (outcome === "error") emitStatusRow(onOutput, `${event} hook failed`, "failed", itemId, stringField(record, "stderr")?.trim());
    else onOutput?.({ kind: "tool", text: "", activityItemId: itemId, activityRemove: true });
  }
}

function noteClaudeThinking(notices: ClaudeNotices, inner: Record<string, unknown> | undefined, onOutput: CliAgentOutputCallback | undefined): void {
  const kind = stringField(inner ?? {}, "type");
  if (!inner || !kind) return;
  if (kind === "content_block_start" && /thinking$/.test(stringField(asRecord(inner.content_block) ?? {}, "type") ?? "")) {
    notices.thinkingBlock = inner.index;
    noteCliThought(notices, onOutput, "");
  } else if (kind === "content_block_delta" && inner.index === notices.thinkingBlock) {
    const delta = asRecord(inner.delta);
    if (stringField(delta ?? {}, "type") === "thinking_delta") noteCliThought(notices, onOutput, stringField(delta!, "thinking") ?? "");
  } else if (kind === "content_block_stop" && inner.index === notices.thinkingBlock && notices.thought) {
    notices.lastThought = notices.thought;
    notices.thinkingBlock = undefined;
    endCliThought(notices, onOutput);
  }
}

/** A subagent's row (its Agent call's) says what it is at: "Agent(Explore the repo) · Read". */
function noteSubagent(notices: ClaudeNotices, record: Record<string, unknown>, doing: string | undefined, onOutput: CliAgentOutputCallback | undefined): void {
  const id = stringField(record, "tool_use_id");
  const description = stringField(record, "description") ?? (id ? notices.subagents?.get(id) : undefined);
  if (!id || !description || !doing?.trim()) return;
  (notices.subagents ??= new Map()).set(id, description);
  onOutput?.({ kind: "tool", text: `Agent(${cliOneLine(description)}) · ${cliOneLine(doing)}`, activityItemId: id });
}

/** Its footer's words for a limit it nears: "Over 90% of your 5-hour limit used". */
function noteClaudeLimit(info: Record<string, unknown> | undefined, onOutput: CliAgentOutputCallback | undefined, warned: Set<string>): void {
  if (!info || stringField(info, "status") !== "allowed_warning") return;
  const limit = CLAUDE_LIMIT_NAMES[stringField(info, "rateLimitType") ?? ""] ?? "usage limit";
  const percent = typeof info.surpassedThreshold === "number" ? Math.round(info.surpassedThreshold * 100) : undefined;
  const key = `${limit}:${percent ?? ""}`;
  if (warned.has(key)) return;
  warned.add(key);
  emitWarningRow(onOutput, percent ? `Over ${percent}% of your ${limit} used` : `Approaching ${limit}`);
}
