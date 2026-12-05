import { boardColumn, type TaskBoard, type TaskFollowComments } from "../shared/tasks";

/**
 * What wakes a task's follower (the User, 2026-12-03: "the agent subscribes
 * to a specific change, for example when it moves to done; concrete things,
 * not everything"; "don't forget comments, and it must be able to
 * unsubscribe"). A follower names the columns whose arrival wakes it and
 * which comments do: none, the answers to its own comments, or all. Kept
 * in `hub_task_subscriptions.events_json` as column ids; a row from before
 * the choice (null) keeps what following meant then: its blocked and done
 * columns and every comment.
 */
export interface TaskFollowEvents {
  /** Column ids. */
  columns: string[];
  comments: TaskFollowComments;
}

const COMMENTS: readonly TaskFollowComments[] = ["none", "replies", "all"];

/** A member following of itself with nothing named: the task's done columns. */
export function memberFollowDefault(board: TaskBoard): TaskFollowEvents {
  return { columns: board.columns.filter((column) => column.kind === "done").map((column) => column.id), comments: "none" };
}

/** The User subscribing a member in the task view: its done columns and every comment. */
export function ownerFollowDefault(board: TaskBoard): TaskFollowEvents {
  return { ...memberFollowDefault(board), comments: "all" };
}

/** A member that comments: told of the answers to it, nothing else. */
export const COMMENTER_FOLLOW: TaskFollowEvents = { columns: [], comments: "replies" };

/** What a stored row wakes its follower for. */
export function storedFollowEvents(json: string | null | undefined, board: TaskBoard): TaskFollowEvents {
  if (json) {
    try {
      const parsed = JSON.parse(json) as Partial<TaskFollowEvents>;
      if (Array.isArray(parsed.columns) && COMMENTS.includes(parsed.comments as TaskFollowComments)) {
        return { columns: parsed.columns.filter((id): id is string => typeof id === "string"), comments: parsed.comments as TaskFollowComments };
      }
    } catch {
      // Unreadable: as a row from before the choice.
    }
  }
  return { columns: board.columns.filter((column) => column.kind === "blocked" || column.kind === "done").map((column) => column.id), comments: "all" };
}

/** What one following already and another's default wake it for together:
 *  a subscribe sent again that names nothing takes nothing away (its
 *  comment's answers, a legacy follower's Blocked). */
export function followedTogether(had: TaskFollowEvents, fallback: TaskFollowEvents, board: TaskBoard): TaskFollowEvents {
  const columns = board.columns.filter((column) => had.columns.includes(column.id) || fallback.columns.includes(column.id)).map((column) => column.id);
  return { columns, comments: COMMENTS[Math.max(COMMENTS.indexOf(had.comments), COMMENTS.indexOf(fallback.comments))]! };
}

/** What a subscribe asks for, its omitted parts the given default's, or why it is refused. */
export function chosenFollowEvents(request: { columns?: unknown; comments?: unknown }, board: TaskBoard, fallback: TaskFollowEvents):
  { ok: true; events: TaskFollowEvents } | { ok: false; message: string } {
  let columns = fallback.columns;
  if (request.columns !== undefined) {
    if (!Array.isArray(request.columns) || request.columns.some((entry) => typeof entry !== "string")) {
      return { ok: false, message: "columns is a list of the board's column names or ids." };
    }
    const ids: string[] = [];
    for (const entry of request.columns as string[]) {
      const column = boardColumn(board.columns, entry.trim());
      if (!column) return { ok: false, message: `The board has no column "${entry}"; its columns: ${board.columns.map((item) => item.name).join(", ")}.` };
      if (!ids.includes(column.id)) ids.push(column.id);
    }
    columns = ids;
  }
  if (request.comments !== undefined && !COMMENTS.includes(request.comments as TaskFollowComments)) {
    return { ok: false, message: "comments is none, replies (the answers to your own comments) or all." };
  }
  const comments = (request.comments as TaskFollowComments | undefined) ?? fallback.comments;
  if (!columns.length && comments === "none") return { ok: false, message: "Name a column or some comments to be woken by; to stop following the task, send on: false." };
  return { ok: true, events: { columns, comments } };
}

/** The followed columns by name, in the board's order (a removed one is left out). */
export function followedColumnNames(events: TaskFollowEvents, board: TaskBoard): string[] {
  return board.columns.filter((column) => events.columns.includes(column.id)).map((column) => column.name);
}

/** Whether a comment wakes a follower: every one, or one answering a comment of its own. */
export function commentWakes(events: TaskFollowEvents, answers: { conversationId?: string | null; participantId?: string | null } | undefined,
  follower: { conversationId: string; participantId: string }): boolean {
  if (events.comments === "all") return true;
  return events.comments === "replies" && answers?.conversationId === follower.conversationId && answers.participantId === follower.participantId;
}
