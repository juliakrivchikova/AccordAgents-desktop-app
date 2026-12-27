import { TURN_COMPACTION_ITEM_PREFIX } from "../../../../shared/chatRosterStatus";
import { sessionsCompactionLineText } from "../../../../shared/mainSession";
import type { ChatAgentActivityEvent } from "../../../../shared/types";
import { emitLiveOutput } from "../runs/outputText";
import { stringField } from "../runs/records";
import type { ClaudeWarmReply } from "../types";
import { claudeWarmReplyOutput } from "./replies";
import type { ClaudeWarmProcessState } from "./types";

/** A quicker one (too little to compact ends at once) shows nothing, as any quick wait. */
const SHOW_AFTER_MS = 1_000;
let rows = 0;
const live = (reply: ClaudeWarmReply | undefined) => (reply && !reply.settled && !reply.localCommand ? reply : undefined);
const emit = (reply: ClaudeWarmReply | undefined, itemId: string, label: string, status: ChatAgentActivityEvent["status"]): void => {
  if (reply) emitLiveOutput(claudeWarmReplyOutput(reply), "tool", `${label}\n`, undefined, { activityKind: "status", activityStatus: status, activityItemId: itemId });
};

/**
 * Claude Code compacting its context inside a member's step (auto-compact):
 * its terminal's "Compacting conversation…", then "Conversation compacted",
 * as one row of the reply in progress (Codex and Grok leave "Context
 * compacted"; the User, 2026-12-18: 95 s of only "Working"). Claude Code
 * 2.1.337 streams `system/status` `compacting` (again every 30 s), a status
 * with `compact_result` (`too_few_groups`: nothing to compact, unreported;
 * `aborted`: a Stop, its "Compaction canceled."), then `compact_boundary`,
 * an older CLI's only word of it. The app's /compact is a local command.
 */
export function noteClaudeTurnCompaction(record: Record<string, unknown>, type: string | undefined, subtype: string | undefined, state: ClaudeWarmProcessState): void {
  if (record.parent_tool_use_id) return;
  const row = state.turnCompaction;
  const boundary = type === "system" && subtype === "compact_boundary";
  if (type === "system" && subtype === "status" && record.status === "compacting") {
    // The running one's heartbeat; one left by a reply that ended otherwise (a failed process) is over.
    if (row && !row.ended && !row.reply.settled) return;
    if (row) clearTimeout(row.timer);
    const reply = live(state.active);
    const started = reply && { itemId: `${TURN_COMPACTION_ITEM_PREFIX}${++rows}`, reply, shown: false, ended: false, timer: setTimeout(() => {
      started!.shown = true;
      emit(live(state.active) ?? reply, started!.itemId, "Compacting conversation", "started");
    }, SHOW_AFTER_MS) };
    state.turnCompaction = started;
    return;
  }
  const result = stringField(record, "compact_result");
  if (!row && boundary) emit(live(state.active), `${TURN_COMPACTION_ITEM_PREFIX}${++rows}`, sessionsCompactionLineText("claude-code"), "completed");
  if (!row) return;
  // A step that ends with no word of it (a Stop) ended the compaction too.
  if (result === undefined && !boundary && type !== "result") return;
  clearTimeout(row.timer);
  // A success is kept until its boundary, which tells the same compaction again.
  state.turnCompaction = result === "success" && !row.ended ? { ...row, ended: true } : undefined;
  if (row.ended) return;
  // The reply in progress now: a message the CLI took into this step meanwhile has its own.
  const target = live(state.active) ?? row.reply;
  const canceled = result === undefined || stringField(record, "compact_error") === "aborted" || state.interruptTarget === row.reply;
  if (result === "success" || boundary) emit(target, row.itemId, sessionsCompactionLineText("claude-code"), "completed");
  else if (row.shown) emit(target, row.itemId, canceled ? "Compaction canceled" : "Error compacting conversation", "failed");
}
