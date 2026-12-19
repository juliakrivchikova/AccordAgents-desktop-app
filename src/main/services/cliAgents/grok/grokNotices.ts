import { emitStatusRow, emitWarningRow, endCliStatusRow, showCliStatusRow, type CliStatusRows } from "../runs/outputText";
import { asRecord, stringField } from "../runs/records";
import type { CliAgentOutputCallback } from "../types";

const GROK_COMPACT_ENDED: Record<string, string> = { auto_compact_failed: "Auto-compaction failed", auto_compact_cancelled: "Auto-compact cancelled" };

/**
 * What Grok's terminal says of a turn besides its steps, in its words (grok
 * 1.0.116): its MCP servers starting (`_x.ai/mcp/init_progress`, probed
 * 2026-12-19), its automatic compaction starting and failing, its retries,
 * its notices and hooks that failed to load. Its retry and notice fields are
 * read from its binary, not yet seen live: their raw form goes to the debug
 * log (`log`). True when it was one of them.
 */
export function handleGrokNotice(method: string, params: Record<string, unknown>, rows: CliStatusRows, out: CliAgentOutputCallback | undefined, log: (what: string, data: Record<string, unknown>) => void): boolean {
  if (method === "_x.ai/mcp/init_progress") {
    const total = typeof params.total === "number" ? params.total : 0;
    const connected = typeof params.connected === "number" ? params.connected : 0;
    if (connected < total) showCliStatusRow(rows, out, `Starting MCP initialization (${total} servers)`, undefined, "mcpRow");
    else endCliStatusRow(rows, out, "remove", "mcpRow");
    return true;
  }
  if (method === "_x.ai/mcp_initialized") {
    endCliStatusRow(rows, out, "remove", "mcpRow");
    return true;
  }
  if (method === "_x.ai/session/notice") {
    log("notice", params);
    emitWarningRow(out, stringField(params, "message") ?? stringField(params, "title") ?? stringField(params, "text"), stringField(params, "description"));
    return true;
  }
  const update = method === "_x.ai/session_notification" ? asRecord(params.update) : undefined;
  const kind = stringField(update ?? {}, "sessionUpdate");
  if (!update || !kind) return false;
  if (kind === "auto_compact_started") {
    showCliStatusRow(rows, out, "Auto-compacting conversation", undefined, "compactionRow");
    return true;
  }
  if (GROK_COMPACT_ENDED[kind]) {
    const error = stringField(update, "error");
    if (rows.compactionRow) endCliStatusRow(rows, out, "failed", "compactionRow", GROK_COMPACT_ENDED[kind], error);
    else emitStatusRow(out, GROK_COMPACT_ENDED[kind]!, "failed", undefined, error);
    return true;
  }
  if (kind === "hook_annotation" && stringField(update, "kind") === "load_errors") {
    emitWarningRow(out, stringField(update, "message"));
    return true;
  }
  if (kind !== "retry_state" && kind !== "auto_recovery_started" && kind !== "auto_recovery_exhausted") return false;
  log(kind, update);
  const state = asRecord(update.state) ?? asRecord(update.retry_state) ?? update;
  const phase = kind === "auto_recovery_exhausted" ? "exhausted" : stringField(state, "status") ?? stringField(state, "state") ?? stringField(state, "type") ?? "retrying";
  if (phase === "exhausted" || phase === "failed") {
    endCliStatusRow(rows, out, "failed");
    return true;
  }
  const attempt = state.attempt, most = state.max_retries ?? state.max_attempts;
  const waitMs = typeof state.delay_ms === "number" ? state.delay_ms : typeof state.wait_ms === "number" ? state.wait_ms : undefined;
  if (state.is_rate_limited === true && waitMs !== undefined) showCliStatusRow(rows, out, `Rate limited; waiting ${Math.ceil(waitMs / 1000)}s`);
  else if (typeof attempt === "number") showCliStatusRow(rows, out, typeof most === "number" ? `Retrying (attempt ${attempt} of ${most})` : `Retrying (attempt ${attempt})`);
  return true;
}
