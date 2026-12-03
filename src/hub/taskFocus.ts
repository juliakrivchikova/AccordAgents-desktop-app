import { TASK_APP_ACTOR, appMoveColumn, workColumn, type TaskBoard } from "../shared/tasks";
import { quote } from "./memoryRows";
import { TASK_BUMP_SQL, TASK_FROM, TASK_FULL_COLUMNS, TASK_SEQ_SQL, membersJson, oneLine, rowHistory, rowMembers, withHistory, type TaskRow } from "./taskRows";

/**
 * One task at work per member (the User, 2026-12-03: "at a given moment you
 * work on something concrete, and the rest is paused; anything beside it goes
 * on as background tasks or subagents"). A member holds a task in the
 * board's working column as its assignee when the task is not split, or as
 * a member through its own part of a split one (the main session leading a
 * split task does not hold it: its members do). Whoever takes up work there,
 * by its own move, the User's or a delegation's, puts its other work in the
 * working column of that project in Paused, its history saying why (not
 * its card: the line after a task's column is its assignee's session state
 * only, the User, 2026-12-03); a board without a Paused column keeps it
 * where it is.
 */

type Holder = { participantId: string; handle: string };

/** Who took up work in the working column with this change, if anyone. */
export function tookUpWork(before: TaskRow | undefined, after: TaskRow, board: TaskBoard): Holder | undefined {
  const work = workColumn(board);
  if (!work) return undefined;
  const members = rowMembers(after);
  if (!members.length) {
    if (!after.assigneeId || after.columnId !== work.id) return undefined;
    const held = before && before.columnId === work.id && before.assigneeId === after.assigneeId && !rowMembers(before).length;
    return held ? undefined : { participantId: after.assigneeId, handle: after.assigneeHandle ?? "" };
  }
  const had = before ? rowMembers(before) : [];
  const part = members.find((member) => member.column === work.id && had.find((was) => was.participantId === member.participantId)?.column !== work.id);
  return part ? { participantId: part.participantId, handle: part.handle } : undefined;
}

/** Who made a change and from which chat (a member), as pausing needs it. */
type PauseBy = { kind: string; participantId?: string; conversationId?: string };

/** Telling a task's followers of the app's move: the member whose own move
 *  made it (its chat, and the task's) is not woken by it. */
export type PauseTold = (task: TaskRow, causedBy?: { conversationId: string | null; participantId: string }) => Promise<void>;

type PauseIo = { query: <T>(sql: string) => Promise<T[]>; run: (sql: string) => Promise<void> };

/** The changes that put the holder's other work in the working column in
 *  Paused: a task of its own, or its part of a split task (the task stays
 *  where its assignee keeps it). A task moved as a whole is noted in
 *  hub_task_move_tells under the request that paused it, until its
 *  followers of Paused are told (finishPause). */
export function pausedWorkSql(holder: Holder, taken: TaskRow, others: readonly TaskRow[], board: TaskBoard, at: string, request: string): string[] {
  const work = workColumn(board);
  const paused = appMoveColumn(board, "paused");
  if (!work || !paused) return [];
  const note = `Switched to “${oneLine(taken.title, 80)}”`;
  const sql: string[] = [];
  for (const row of others) {
    if (row.id === taken.id || row.project !== taken.project) continue;
    const members = rowMembers(row);
    const guard = `where id = ${quote(row.id)} and version = ${Number(row.version)};`;
    const bump = `version = version + 1, updated_at = ${quote(at)}, updated_by = ${quote(TASK_APP_ACTOR)}, change_seq = ${TASK_SEQ_SQL}`;
    if (!members.length && row.assigneeId === holder.participantId && row.columnId === work.id) {
      const history = withHistory(rowHistory(row), [{ at, by: TASK_APP_ACTOR, text: `${note}: moved to ${paused.name}` }]);
      sql.push(`${TASK_BUMP_SQL} update hub_tasks set column_id = ${quote(paused.id)}, column_at = ${quote(at)}, column_seq = ${TASK_SEQ_SQL},
        moved_by = ${quote(TASK_APP_ACTOR)}, column_note = null, column_note_at = null,
        live_json = case when json_extract(live_json, '$.state') = 'background-stopped' then null else live_json end,
        history_json = ${quote(JSON.stringify(history))}, ${bump} ${guard}
        insert or replace into hub_task_move_tells(task_id, version, request, told) select id, version, ${quote(request)}, 0 from hub_tasks
          where id = ${quote(row.id)} and version = ${Number(row.version) + 1} and moved_by = ${quote(TASK_APP_ACTOR)} and column_id = ${quote(paused.id)};`);
      continue;
    }
    const part = members.find((member) => member.participantId === holder.participantId && member.column === work.id);
    if (!part) continue;
    const stored = membersJson(members.map((member) => member === part ? { ...member, column: paused.id } : member));
    const history = withHistory(rowHistory(row), [{ at, by: TASK_APP_ACTOR, text: `${note}: @${part.handle}'s part moved to ${paused.name}` }]);
    sql.push(`${TASK_BUMP_SQL} update hub_tasks set members_json = ${stored === null ? "null" : quote(stored)},
      history_json = ${quote(JSON.stringify(history))}, ${bump} ${guard}`);
  }
  return sql;
}

/** After a change was written (`request`): the work its holder took up puts
 *  its other work in Paused, and the followers of Paused of a task moved
 *  there as a whole hear of it (`told`; the holder is not woken by it when
 *  the change was its own move, but is when the User or a delegation made
 *  it). How many tasks it changed. */
export async function pauseOtherWork(io: PauseIo, before: TaskRow | undefined, after: TaskRow, board: TaskBoard, at: string, by: PauseBy,
  request: string, told: PauseTold): Promise<number> {
  const holder = tookUpWork(before, after, board);
  if (!holder) return 0;
  const others = await io.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM} where t.project = ${quote(after.project)} and t.id <> ${quote(after.id)}
    and (t.assignee_id = ${quote(holder.participantId)} or instr(coalesce(t.members_json, ''), ${quote(`"participantId":${JSON.stringify(holder.participantId)}`)}) > 0);`);
  const changes = pausedWorkSql(holder, after, others, board, at, request);
  for (const sql of changes) await io.run(sql);
  await tellPaused(io, after, holder, by, request, told);
  return changes.length;
}

/** A change sent again (its answer was lost): what a stop of the server cut
 *  short of the pause it made is finished, its holder's other work paused
 *  and their followers of Paused told, each once. Only a change that made
 *  the task (`created`) or moved it (noted in hub_task_move_tells) took up
 *  work: another pauses nothing again. */
export async function finishPause(io: PauseIo, task: TaskRow, board: TaskBoard, at: string, by: PauseBy, request: string, told: PauseTold,
  created: boolean): Promise<void> {
  if (!created && !(await io.query(`select 1 as n from hub_task_move_tells where task_id = ${quote(task.id)} and request = ${quote(request)};`)).length) return;
  await pauseOtherWork(io, undefined, task, board, at, by, request, told);
}

/** The followers of Paused of the tasks this request paused, not told yet. */
async function tellPaused(io: PauseIo, taken: TaskRow, holder: Holder, by: PauseBy, request: string, told: PauseTold): Promise<void> {
  const untold = await io.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM} join hub_task_move_tells m on m.task_id = t.id and m.version = t.version
    where m.request = ${quote(request)} and m.told = 0 and t.id <> ${quote(taken.id)};`);
  const own = by.kind === "member" && by.participantId === holder.participantId;
  for (const row of untold) await told(row, own ? { conversationId: by.conversationId ?? null, participantId: holder.participantId } : undefined);
}
