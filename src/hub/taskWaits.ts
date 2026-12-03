import { TASK_WAITS_NOTE } from "../shared/taskLive";
import { TASK_APP_ACTOR, appMoveColumn, workColumn, type TaskBoard, type TaskLive } from "../shared/tasks";
import { quote } from "./memoryRows";
import { TASK_SEQ_SQL, membersJson, rowHistory, rowMembers, withHistory, type StoredMember, type TaskRow } from "./taskRows";

/**
 * A member waiting for an answer (a question or a permission card in the
 * middle of its turn) is blocked (the User, 2026-12-03: "the member is
 * blocked until it is answered", by the main session or by her): as a sync
 * says the wait began, the app moves its task, or its part of a split task,
 * from the working column to the first Blocked one, and back to the working
 * column once a sync says the wait is over: the member works again after
 * its answer, or its turn ended without one. Neither move wakes anyone
 * (TaskComments.moved, ChatTasks.taskReached): the card itself wakes the
 * chat's main session, which answers most of its members' questions, and a
 * follower is not woken for a wait that ends soon (the User, 2026-12-03:
 * agents are not to be called without need). A turn that ends meanwhile (a
 * Stop, a failure) moves it on from Blocked as it would from the working
 * column (HubTasks.turnEndedOn, partTurnEndSql), and so does its member's
 * removal.
 */

/** Whether the app put the task in Blocked for its assignee's wait (it is at work all the same). */
export function blockedForWait(row: Pick<TaskRow, "columnNote" | "movedBy">): boolean {
  return row.columnNote === TASK_WAITS_NOTE && row.movedBy === TASK_APP_ACTOR;
}

/** A task the app holds in Blocked for its assignee's answer, given to
 *  another or to nobody: that wait is over and the task back at work, as
 *  it was before it (the new assignee's own wait holds it again). The line
 *  its history gets, if it moved. */
export function reassignedOffWait(current: TaskRow, row: TaskRow, board: TaskBoard): string | undefined {
  const work = workColumn(board);
  if (!work || row.assigneeId === current.assigneeId || row.columnId !== current.columnId || !blockedForWait(current)) return undefined;
  row.columnId = work.id;
  row.columnNote = null;
  return `Moved to ${work.name}`;
}

/** Whether a member's part is in Blocked for its member's wait. */
export function partBlockedForWait(part: StoredMember, board: TaskBoard): boolean {
  return Boolean(part.waits) && board.columns.find((column) => column.id === part.column)?.kind === "blocked";
}

/** Whether a member's wait is over: it works again after its answer, or its
 *  turn ended without one (a short turn after the answer that no sync saw
 *  running, a card that expired). Its removal and its chat's archiving move
 *  its task by themselves (HubTasks.chatChanged). */
function waitEnded(live: TaskLive | undefined): live is TaskLive {
  return live !== undefined && live.state !== "waiting" && live.state !== "removed" && live.state !== "archived";
}

function endedWords(live: TaskLive | undefined): string {
  return live?.state === "running" ? "Answered" : "No longer waits";
}

/** What a sync's live states do to the task's column and its parts', as the
 *  assignments to add to its update, or none. `members` is the task's
 *  members with the sync's states in (syncedMembers). */
export function waitMoves(row: Pick<TaskRow, "columnId" | "columnNote" | "movedBy" | "historyJson" | "membersJson">,
  before: TaskLive | undefined, after: TaskLive | undefined, members: string | null, board: TaskBoard, at: string): { set: string; members: string | null } | undefined {
  const work = workColumn(board);
  const blocked = appMoveColumn(board, "blocked");
  if (!work || !blocked) return undefined;
  const notes: string[] = [];
  let column: { id: string; note: string | null } | undefined;
  const parts = rowMembers({ membersJson: members });
  if (!parts.length) {
    if (after?.state === "waiting" && before?.state !== "waiting" && row.columnId === work.id) {
      column = { id: blocked.id, note: TASK_WAITS_NOTE };
      notes.push(`${TASK_WAITS_NOTE}: moved to ${blocked.name}`);
    } else if (waitEnded(after) && blockedForWait(row) && board.columns.find((entry) => entry.id === row.columnId)?.kind === "blocked") {
      column = { id: work.id, note: null };
      notes.push(`${endedWords(after)}: moved to ${work.name}`);
    }
  }
  const had = new Map(rowMembers(row).map((part) => [part.participantId, part.live]));
  let partsMoved = false;
  const next = parts.map((part): StoredMember => {
    if (part.live?.state === "waiting" && had.get(part.participantId)?.state !== "waiting" && part.column === work.id) {
      partsMoved = true;
      notes.push(`${TASK_WAITS_NOTE}: @${part.handle}'s part moved to ${blocked.name}`);
      return { ...part, column: blocked.id, waits: true };
    }
    if (!part.waits || (partBlockedForWait(part, board) && !waitEnded(part.live))) return part;
    const { waits: _waits, ...rest } = part;
    partsMoved = true;
    if (!partBlockedForWait(part, board)) return rest;
    notes.push(`${endedWords(part.live)}: @${part.handle}'s part moved to ${work.name}`);
    return { ...rest, column: work.id };
  });
  const storedMembers = partsMoved ? membersJson(next) : members;
  if (!notes.length) return storedMembers === members ? undefined : { set: "", members: storedMembers };
  const history = withHistory(rowHistory(row), notes.map((text) => ({ at, by: TASK_APP_ACTOR, text })));
  const sets = [`history_json = ${quote(JSON.stringify(history))}`, "version = version + 1", `updated_at = ${quote(at)}`, `updated_by = ${quote(TASK_APP_ACTOR)}`];
  if (column) {
    sets.push(`column_id = ${quote(column.id)}`, `column_at = ${quote(at)}`, `column_seq = ${TASK_SEQ_SQL}`, `moved_by = ${quote(TASK_APP_ACTOR)}`,
      column.note ? `column_note = ${quote(column.note)}, column_note_at = ${quote(at)}` : "column_note = null, column_note_at = null");
  }
  return { set: sets.join(", "), members: storedMembers };
}
