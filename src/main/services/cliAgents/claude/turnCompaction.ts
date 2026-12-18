import { TURN_COMPACTION_ITEM_PREFIX } from "../../../../shared/chatRosterStatus";
import { sessionsCompactionLineText } from "../../../../shared/mainSession";
import type { ChatAgentActivityEvent } from "../../../../shared/types";
import { emitLiveOutput } from "../runs/outputText";
import { stringField } from "../runs/records";
import { claudeWarmReplyOutput } from "./replies";
import type { ClaudeWarmProcessState } from "./types";

/** A compaction over sooner than this (one with too little to compact ends
 *  at once) shows nothing while it runs, as any quick wait in the app. */
const SHOW_AFTER_MS = 1_000;
let rows = 0;

/**
 * Claude Code compacting its context inside a member's running step (its
 * auto-compact as the context fills): its terminal says "Compacting
 * conversation…" while it runs and leaves "Conversation compacted", so the
 * reply shows one row going from the one to the other, as Codex and Grok
 * leave "Context compacted" (the User, 2026-12-18: 95 s of only "Working",
 * and Send now seemed dead). Its stream (Claude Code 2.1.337): `system/status`
 * `compacting` at the start (again every 30 s), a status with
 * `compact_result` at the end (`failed` with `too_few_groups` at once when
 * there is too little to compact, which its terminal does not report;
 * `aborted` after a Stop), then `compact_boundary`. The app's own /compact
 * is a local command, with its own status line.
 */
export function noteClaudeTurnCompaction(record: Record<string, unknown>, type: string | undefined, subtype: string | undefined, state: ClaudeWarmProcessState): void {
  if (record.parent_tool_use_id) return;
  const row = state.turnCompaction;
  const emit = (label: string, status: ChatAgentActivityEvent["status"]): void => {
    if (row) emitLiveOutput(claudeWarmReplyOutput(row.reply), "tool", `${label}\n`, undefined, { activityKind: "status", activityStatus: status, activityItemId: row.itemId });
  };
  if (!row) {
    const reply = state.active;
    if (type !== "system" || subtype !== "status" || record.status !== "compacting" || !reply || reply.settled || reply.localCommand) return;
    const started = { itemId: `${TURN_COMPACTION_ITEM_PREFIX}${++rows}`, reply, shown: false, timer: setTimeout(() => {
      started.shown = true;
      emitLiveOutput(claudeWarmReplyOutput(reply), "tool", "Compacting conversation\n", undefined, { activityKind: "status", activityStatus: "started", activityItemId: started.itemId });
    }, SHOW_AFTER_MS) };
    started.timer.unref?.();
    state.turnCompaction = started;
    return;
  }
  const result = stringField(record, "compact_result");
  const compacted = result === "success" || subtype === "compact_boundary";
  // A step that ends with no word of it (a Stop) ended the compaction too.
  if (!compacted && result === undefined && type !== "result") return;
  clearTimeout(row.timer);
  state.turnCompaction = undefined;
  // Its terminal says "Error compacting conversation" only for a real failure, not for a Stop (`aborted`).
  const canceled = result === undefined || stringField(record, "compact_error") === "aborted" || state.interruptTarget === row.reply;
  if (compacted) emit(sessionsCompactionLineText("claude-code"), "completed");
  else if (row.shown) emit(canceled ? "Compaction canceled" : "Error compacting conversation", "failed");
}
