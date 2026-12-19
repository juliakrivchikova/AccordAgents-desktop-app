import type { CliAgentOutputCallback } from "../types";
import { endCliStatusRow, showCliStatusRow } from "../runs/outputText";
import { applyClaudeNotices, type ClaudeNotices } from "./claudeNotices";
import { asRecord, stringField } from "../runs/records";

/**
 * Claude Code retrying a failed API request (`system/api_retry`, up to its
 * max_retries: minutes in all when the network is down). Its CLI shows it
 * under the spinner ("API error · retrying in 8s · attempt 3/10"); the reply
 * shows it as one status row until the model's output comes back or the
 * reply ends. A subagent's retries are its own. What else its terminal
 * shows of a step goes with it (claudeNotices.ts).
 */
export function applyClaudeStatus(holder: { notices?: ClaudeNotices }, event: unknown, onOutput: CliAgentOutputCallback | undefined, warned: Set<string>): void {
  const record = asRecord(event);
  if (!record) return;
  const notices = holder.notices ??= {};
  applyClaudeNotices(notices, record, onOutput, warned);
  if (record.parent_tool_use_id !== undefined && record.parent_tool_use_id !== null) return;
  const type = stringField(record, "type");
  if (type === "system" && stringField(record, "subtype") === "api_retry") {
    showCliStatusRow(notices, onOutput, claudeApiRetryLabel(record));
  } else if (type === "result" || type === "error") {
    endCliStatusRow(notices, onOutput, type === "error" || record.is_error === true ? "failed" : "completed");
  } else if (type === "stream_event" || type === "assistant") {
    endCliStatusRow(notices, onOutput, "completed");
  }
}

/** The CLI's own words for a retry. */
function claudeApiRetryLabel(record: Record<string, unknown>): string {
  const status = record.error_status;
  const reason = status === 429 ? "Rate limited" : status === 529 ? "API overloaded" : status === 401 || status === 403 ? "Authentication failed" : "API error";
  const seconds = typeof record.retry_delay_ms === "number" && Number.isFinite(record.retry_delay_ms) ? Math.round(record.retry_delay_ms / 1000) : 0;
  const attempt = typeof record.attempt === "number" && typeof record.max_retries === "number" ? ` · attempt ${record.attempt}/${record.max_retries}` : "";
  return `${reason} · ${seconds > 0 ? `retrying in ${seconds}s` : "retrying…"}${attempt}`;
}
