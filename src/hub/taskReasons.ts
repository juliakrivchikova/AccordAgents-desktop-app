import { TASK_APP_ACTOR, TASK_BLOCKED_REASON_MAX_CHARS, type TaskBoard, type TaskColumn } from "../shared/tasks";
import { oneLine, type TaskRow } from "./taskRows";

/**
 * Why a task is blocked (the User, 2026-12-03, on a card in Blocked "with
 * no hint why": "of course there must be a reason"). A member moving a
 * task, or its own part of a split one, to a blocked column says why in one
 * short line (`reason`); its card, its side panel line and its history show
 * it, and the next move clears it. The User moving a card herself needs
 * none, and so does a member naming the blocked column its task is already
 * in (the reason it gave stays). A member on a program from before reasons
 * has no `reason` in its tool: its history note serves as one, and its
 * refusal says to give it.
 */
export function blockedReason(change: { reason?: unknown; historyNote?: unknown }, column: TaskColumn, actor: { kind: string }, already: boolean):
  { reason?: string } | { error: string } {
  if (column.kind !== "blocked") return {};
  // Its column named again: only a reason given replaces the one it has, not a history note.
  const given = [change.reason, ...(already ? [] : [change.historyNote])].find((value): value is string => typeof value === "string" && value.trim().length > 0);
  if (given) return { reason: oneLine(given, TASK_BLOCKED_REASON_MAX_CHARS) };
  return actor.kind === "member" && !already
    ? { error: `Say why it is blocked: give reason, one short line its card shows (for example "Waits for @main: which API to use", "Needs the AWS key").` }
    : {};
}

/** Whether the task's note is a member's blocked reason (kept until its next
 *  move), not the app's (cleared once its assignee works on it again). */
export function memberReason(row: Pick<TaskRow, "columnNote" | "movedBy" | "columnId">, board: TaskBoard): boolean {
  return Boolean(row.columnNote) && row.movedBy !== TASK_APP_ACTOR && board.columns.find((column) => column.id === row.columnId)?.kind === "blocked";
}
