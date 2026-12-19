import { randomUUID } from "node:crypto";
import { TURN_COMPACTION_ITEM_PREFIX } from "../../../../shared/chatRosterStatus";
import type { ChatAgentActivityEvent, ChatAgentActivityKind, ParticipantConfig } from "../../../../shared/types";
import { CommandError } from "../../command";
import { MAX_CLI_ERROR_CHARS } from "../constants";
import { asRecord, stringField } from "./records";
import type { ParticipantRunResult } from "../../providers";
import type { CliAgentCompactResult, CliAgentOutputCallback, CliAgentOutputKind, CliAgentRunOptions, CliAgentSessionIdCallback, CliRun } from "../types";

const MAX_CLI_ERROR_LINES = 8;
const MAX_CLI_EVENT_SUMMARIES = 2;

export function reportSessionId(onSessionId: CliAgentSessionIdCallback | undefined, sessionId: string | undefined, roleRuntime?: "prompt-fallback"): void {
  const normalized = sessionId?.trim();
  if (!normalized) {
    return;
  }
  if (roleRuntime) onSessionId?.(normalized, roleRuntime); else onSessionId?.(normalized);
}

export function emitLiveOutput(
  onOutput: CliAgentOutputCallback | undefined,
  kind: CliAgentOutputKind,
  text: string,
  cumulative?: string,
  activity?: {
    activityKind?: ChatAgentActivityKind;
    activityStatus?: ChatAgentActivityEvent["status"];
    activityDetail?: string;
    activityItemId?: string;
    activityRemove?: true;
  }
): void {
  const clean = cleanLiveOutputText(text);
  if (!onOutput || !clean) {
    return;
  }
  const cleanCumulative = cumulative !== undefined ? cleanLiveOutputText(cumulative) : undefined;
  onOutput({ kind, text: clean, cumulative: cleanCumulative, ...activity });
}

/** A CLI's own status line as one row of the reply: Claude Code's API retries,
 *  Codex reconnecting, a CLI compacting its context inside a turn. Its words
 *  are updated as they change; it ends when that is over or the turn ends. */
export interface CliStatusRow {
  itemId: string;
  label: string;
}

export type CliStatusRows = { retryRow?: CliStatusRow; compactionRow?: CliStatusRow; waitRow?: CliStatusRow; startRow?: CliStatusRow; mcpRow?: CliStatusRow };
/** A compaction's row says so by its id (chatRosterStatus.ts): its member shows as compacting. */
const ROW_ID_PREFIX: Record<keyof CliStatusRows, string> = { retryRow: "cli-retry-", compactionRow: TURN_COMPACTION_ITEM_PREFIX, waitRow: "cli-wait-", startRow: "cli-start-", mcpRow: "cli-mcp-" };

/** A row about the run itself, not a step; `itemId` ties its start to its end. */
export function emitStatusRow(onOutput: CliAgentOutputCallback | undefined, label: string, status: ChatAgentActivityEvent["status"], itemId?: string, detail?: string): void {
  emitLiveOutput(onOutput, "tool", `${label}\n`, undefined, { activityKind: "status", activityStatus: status, ...(itemId ? { activityItemId: itemId } : {}), ...(detail ? { activityDetail: detail } : {}) });
}

/** Nothing to show it in (a `/compact`'s own turn): no row. */
export function showCliStatusRow(rows: CliStatusRows, onOutput: CliAgentOutputCallback | undefined, label: string, detail?: string, key: keyof CliStatusRows = "retryRow"): void {
  if (!onOutput) return;
  const row = rows[key] = { itemId: rows[key]?.itemId ?? `${ROW_ID_PREFIX[key]}${randomUUID()}`, label };
  emitStatusRow(onOutput, label, "started", row.itemId, detail);
}

/** `label`: its last words ("Context compacted"), else the ones it had; `remove`: the row goes, as a CLI's
 *  status line that only showed while it lasted (starting, MCP servers starting). */
export function endCliStatusRow(rows: CliStatusRows, onOutput: CliAgentOutputCallback | undefined, status: "completed" | "failed" | "remove", key: keyof CliStatusRows = "retryRow", label?: string, detail?: string): void {
  const row = rows[key];
  if (!row) return;
  rows[key] = undefined;
  if (status === "remove") onOutput?.({ kind: "tool", text: row.label, activityItemId: row.itemId, activityRemove: true });
  else emitStatusRow(onOutput, label ?? row.label, status, row.itemId, detail);
}

/** "Starting <CLI>" from a member's process started for this message to the CLI's first event, which takes it away
 *  (`end`: the run ended before one). Its output carries the row away with that event. */
export function startingRow(onOutput: CliAgentOutputCallback | undefined, cli: string): { onOutput?: CliAgentOutputCallback; end: () => void } {
  const rows: CliStatusRows = {};
  showCliStatusRow(rows, onOutput, `Starting ${cli}`, undefined, "startRow");
  const end = (): void => endCliStatusRow(rows, onOutput, "remove", "startRow");
  return { onOutput: onOutput && ((event) => { end(); onOutput(event); }), end };
}

/** The hooks whose rows show them running (`hook:<id>`), gone once done (endHookRows). */
export function noteHookRow(holder: { hooks?: Set<string> }, itemId: string, running: boolean): void {
  if (running) (holder.hooks ??= new Set()).add(itemId);
  else holder.hooks?.delete(itemId);
}

/** The turn ended: a hook it ended before goes with it. */
export function endHookRows(holder: { hooks?: Set<string> }, onOutput: CliAgentOutputCallback | undefined): void {
  holder.hooks?.forEach((itemId) => onOutput?.({ kind: "tool", text: "", activityItemId: itemId, activityRemove: true }));
  holder.hooks = undefined;
}

/** A CLI's warning ("⚠ …" in Codex's terminal) where it came, in its own words. */
export function emitWarningRow(onOutput: CliAgentOutputCallback | undefined, text: string | undefined, detail?: string): void {
  if (text?.trim()) emitLiveOutput(onOutput, "tool", `${text.trim()}\n`, undefined, { activityKind: "warning", activityStatus: "completed", ...(detail?.trim() ? { activityDetail: detail.trim() } : {}) });
}

/** A CLI's thinking as one step: "Thinking" while it thinks (`line`: Codex's
 *  status line, its reasoning's latest line), then its CLI's folded "Thought
 *  for Ns", which opens to what it thought. */
export interface CliThought {
  itemId: string;
  startedAt: number;
  text: string;
  line?: string;
}

export function noteCliThought(holder: { thought?: CliThought }, onOutput: CliAgentOutputCallback | undefined, text: string, itemId?: string, line?: string): void {
  // Another item's (only Codex names them): its reasoning's line goes, as in its status line.
  if (holder.thought && itemId && holder.thought.itemId !== itemId) endCliThought(holder, onOutput, false);
  const thought = holder.thought ??= { itemId: itemId ?? `thought-${randomUUID()}`, startedAt: Date.now(), text: "" };
  const first = thought.line === undefined;
  thought.text += text;
  if (!first && (line ?? "") === thought.line) return;
  thought.line = line ?? "";
  emitLiveOutput(onOutput, "tool", "Thinking\n", undefined, { activityStatus: "started", activityItemId: thought.itemId, ...(line ? { activityDetail: line } : {}) });
}

/** `keep: false`: the row goes, as Codex's status line does. */
export function endCliThought(holder: { thought?: CliThought }, onOutput: CliAgentOutputCallback | undefined, keep = true): void {
  const thought = holder.thought;
  if (!thought) return;
  holder.thought = undefined;
  const seconds = Math.max(1, Math.round((Date.now() - thought.startedAt) / 1000));
  const took = seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
  emitLiveOutput(onOutput, "tool", `Thought for ${took}\n`, undefined, keep
    ? { activityStatus: "completed", activityItemId: thought.itemId, ...(thought.text.trim() ? { activityDetail: thought.text.trim() } : {}) }
    : { activityItemId: thought.itemId, activityRemove: true });
}

function cleanLiveOutputText(text: string): string {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
}

export function isResumeMiss(error: unknown): boolean {
  const message = errorText(error).toLowerCase();
  return /resume|session|conversation|thread/.test(message) && /not found|missing|unknown|cannot|can't|no .*session|no .*found|does not exist/.test(message);
}

/** A session that must be resumed (CliAgentRunOptions.resumeOnly) and could
 *  not be: said, and nothing started anew. */
export function resumeOnlyMissError(cliLabel: string, error: unknown): Error {
  const cause = errorText(error).trim();
  return new Error(`Could not continue the ${cliLabel} session${cause ? `: ${cause}` : ""}. The chat keeps its history; nothing ran.`);
}

/** What a one-shot run started again (without its role, or on a new session) keeps of its options: `keys`. */
export function keptOptions(options: CliAgentRunOptions, keys: ReadonlyArray<keyof CliAgentRunOptions>): CliAgentRunOptions {
  return Object.fromEntries(keys.map((key) => [key, options[key]]));
}

/**
 * A one-shot run its CLI refused, started again as its CLI would go on: with the role's instructions in the prompt
 * when the CLI refused them as instructions (`roleRefused`, told by `roleWarning`), or on a new session when the one
 * it resumes is gone (`sessionLost`; a must-resume run fails instead). Undefined for any other failure.
 */
export async function rerunOneShot(
  run: CliRun, error: unknown, again: CliAgentRunOptions, rerun: (next: CliRun) => Promise<ParticipantRunResult>,
  how: { cli: string; sessionLost: boolean; roleRefused?: boolean; roleWarning?: string; roleKeeps?: CliAgentRunOptions }
): Promise<ParticipantRunResult | undefined> {
  const { options } = run;
  if (options.role && how.roleRefused) {
    const fallback = await rerun({ ...run, prompt: options.role.promptFallbackPrompt, options: { ...again, ...how.roleKeeps, resumeFallbackPrompt: options.resumeFallbackPrompt } });
    return { ...fallback, roleRuntime: "prompt-fallback", warnings: [...(fallback.warnings ?? []), `${run.participant.label}: ${how.roleWarning}`] };
  }
  if (!how.sessionLost) return undefined;
  if (options.resumeOnly) throw resumeOnlyMissError(how.cli, error);
  return { ...await rerun({ ...run, prompt: options.resumeFallbackPrompt ?? run.prompt, options: { ...again, role: options.role } }), sessionRestarted: true };
}

/** A run's result with `warnings` added after its own. */
export function withWarnings<T extends { warnings?: string[] }>(result: T, warnings: string[]): T {
  return warnings.length > 0 ? { ...result, warnings: [...(result.warnings ?? []), ...warnings] } : result;
}

export function failedCompact(participant: ParticipantConfig, error: unknown): CliAgentCompactResult {
  // The CLI recorded its compaction before the command failed: kept, so the
  // chat counts it once (CliAgentCompactResult.contextCompacted).
  const compacted = error as { contextCompacted?: unknown; contextUsage?: CliAgentCompactResult["contextUsage"] } | undefined;
  return {
    participant,
    ok: false,
    error: errorText(error),
    ...(compacted?.contextCompacted === true ? { contextCompacted: true, ...(compacted.contextUsage ? { contextUsage: compacted.contextUsage } : {}) } : {})
  };
}

export function isTimeoutError(error: unknown, diagnostic: string): boolean {
  return (
    (error instanceof CommandError && error.result.timedOut) ||
    /\btimed out after \d+ms\b/i.test(diagnostic)
  );
}

export function errorText(error: unknown): string {
  if (error instanceof CommandError) {
    return commandErrorText(error);
  }
  return truncateText(error instanceof Error ? error.message : String(error), MAX_CLI_ERROR_CHARS);
}

export function commandErrorText(error: CommandError): string {
  const base = error.message.trim();
  const stderr = cleanCommandOutput(error.result.stderr);
  if (stderr) {
    return truncateText(`${base}: ${stderr}`, MAX_CLI_ERROR_CHARS);
  }

  const structuredSummary = summarizeStructuredOutput(error.result.stdout);
  if (structuredSummary) {
    return truncateText(`${base}. ${structuredSummary}`, MAX_CLI_ERROR_CHARS);
  }

  const stdout = cleanCommandOutput(error.result.stdout);
  if (stdout) {
    return truncateText(`${base}. Output: ${stdout}`, MAX_CLI_ERROR_CHARS);
  }

  return base;
}

function summarizeStructuredOutput(stdout: string): string | undefined {
  const summaries: string[] = [];
  let sawStructuredOutput = false;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) {
      continue;
    }
    try {
      const summary = summarizeStructuredEvent(JSON.parse(trimmed));
      sawStructuredOutput = true;
      if (summary) {
        summaries.push(summary);
        if (summaries.length > MAX_CLI_EVENT_SUMMARIES) {
          summaries.shift();
        }
      }
    } catch {
      // Non-JSON stdout is handled by cleanCommandOutput.
    }
  }

  if (summaries.length > 0) {
    return `No stderr was reported; CLI stdout contained structured events only. Last events: ${summaries.join(" | ")}.`;
  }
  if (sawStructuredOutput) {
    return "No stderr was reported. CLI stdout only contained structured events.";
  }
  return undefined;
}

function summarizeStructuredEvent(event: unknown): string | undefined {
  const record = asRecord(event);
  if (!record) {
    return undefined;
  }

  const type = stringField(record, "type") ?? "event";
  const message =
    stringField(record, "message") ??
    stringField(record, "error") ??
    (record.is_error === true
      ? stringField(record, "result") ?? stringField(record, "content")
      : undefined);
  if (message) {
    return `${type}: ${truncateText(message, 90)}`;
  }

  const item = asRecord(record.item);
  if (item) {
    const itemType = stringField(item, "type") ?? "item";
    const status = stringField(item, "status");
    const command = stringField(item, "command");
    const exitCode = typeof item.exit_code === "number" ? ` exit ${item.exit_code}` : "";
    const statusText = status ? ` ${status}` : "";
    if (command) {
      return `${type}/${itemType}${statusText}${exitCode}: ${truncateText(command, 90)}`;
    }
    return `${type}/${itemType}${statusText}${exitCode}`;
  }

  const threadId = stringField(record, "thread_id");
  if (threadId) {
    return `${type}: ${threadId}`;
  }
  return type;
}

function cleanCommandOutput(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return "";
  }
  const selected = lines.slice(0, MAX_CLI_ERROR_LINES);
  if (lines.length > selected.length) {
    selected.push(`[${lines.length - selected.length} more output lines omitted]`);
  }
  return selected.join("\n");
}

export function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxChars).trimEnd()}... [truncated ${trimmed.length - maxChars} chars]`;
}
