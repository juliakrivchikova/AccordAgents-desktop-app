import { TASK_NOT_ASSIGNED, boardColumn, type TaskBoard, type TaskListQuery } from "../shared/tasks";
import { quote } from "./memoryRows";
import { memberMatch, normalizeHandle } from "./taskMembers";
import { oneLine } from "./taskRows";

/**
 * Which of a project's tasks a list gives (TaskListQuery). The board's
 * filters take several values of each field at once, none meaning all (the
 * User, 2026-12-03); they apply here, so that a closed column gives the
 * tasks they let through and counts them all (doneTotals), however many
 * chats, types or assignees are chosen. A value no longer on the board (a
 * removed type, column or list value) filters nothing, as on the board.
 */
export function listFilters(project: string, request: TaskListQuery, board: TaskBoard): { where: string; chatWhere: string } | { error: string } {
  const chatWhere = [`t.project = ${quote(project)}`];
  const chats = [...(typeof request.chat === "string" && request.chat ? [request.chat] : []), ...strings(request.chats)];
  if (chats.length) chatWhere.push(`t.conversation_id in (${[...new Set(chats)].map(quote).join(", ")})`);
  const where = [...chatWhere];
  if (typeof request.column === "string" && request.column.trim()) {
    const column = boardColumn(board.columns, request.column);
    if (!column) return { error: `The board has no column "${oneLine(request.column, 60)}". Columns: ${board.columns.map((entry) => entry.name).join(", ")}.` };
    where.push(`t.column_id = ${quote(column.id)}`);
  }
  const among = (sql: string, ids: string[]) => { if (ids.length) where.push(`${sql} in (${ids.map(quote).join(", ")})`); };
  // By id, as the board keeps them (a removed id whose name another value took filters nothing).
  const ids = (entries: readonly { id: string }[]) => (asked: string) => entries.find((entry) => entry.id === asked)?.id;
  among("t.column_id", known(request.columns, ids(board.columns)));
  among("t.type", known(request.types, ids(board.types)));
  among("t.priority", known(request.priorities, ids(board.priorities)));
  if (typeof request.assignee === "string" && request.assignee.trim()) {
    // Its assignee, or one of its members (a part of a task split among several).
    const asked = normalizeHandle(request.assignee);
    where.push(`(t.assignee_id = ${quote(request.assignee.trim())} or lower(t.assignee_handle) = ${quote(asked)} or ${memberMatch(request.assignee.trim(), asked)})`);
  }
  const assignees = strings(request.assignees);
  if (assignees.length) {
    const any = assignees.filter((handle) => handle !== TASK_NOT_ASSIGNED).map((handle) =>
      `lower(t.assignee_handle) = ${quote(normalizeHandle(handle))} or ${memberMatch(handle, normalizeHandle(handle))}`);
    if (assignees.includes(TASK_NOT_ASSIGNED)) any.push("t.assignee_id is null");
    where.push(`(${any.join(" or ")})`);
  }
  const fieldValues = request.fieldValues && typeof request.fieldValues === "object" && !Array.isArray(request.fieldValues) ? request.fieldValues : {};
  for (const [id, values] of Object.entries(fieldValues)) {
    const field = board.fields.find((entry) => entry.id === id && entry.kind === "list");
    if (!field || id.includes("\"")) continue;
    among(`json_extract(t.fields_json, ${quote(`$."${id}"`)})`, known(values, (asked) => field.values?.includes(asked) ? asked : undefined));
  }
  if (typeof request.query === "string" && request.query.trim()) {
    for (const word of request.query.toLocaleLowerCase().split(/\s+/).filter(Boolean).slice(0, 12)) where.push(`instr(t.search_text, ${quote(word)}) > 0`);
  }
  return { where: where.join(" and "), chatWhere: chatWhere.join(" and ") };
}

/** SQL: the handles the assignee filter offers, of the chats chosen: every
 *  assignee and member of their tasks, whatever the other filters let through. */
export function listHandlesSql(chatWhere: string): string {
  return `select distinct handle from (select lower(t.assignee_handle) as handle from hub_tasks t where ${chatWhere}
    union select lower(json_extract(m.value, '$.handle')) as handle from hub_tasks t,
      json_each(case when json_valid(t.members_json) then t.members_json else '[]' end) m where ${chatWhere})
    where handle is not null and handle <> '' order by handle limit 500;`;
}

/** SQL: the chats of the project's tasks, whatever the filters let through
 *  (the chat filter offers them, a chat this computer does not list too). */
export function listChatsSql(project: string): string {
  return `select t.conversation_id as id, max(c.title) as title from hub_tasks t left join conversations c on c.id = t.conversation_id
    where t.project = ${quote(project)} and t.conversation_id is not null group by t.conversation_id order by max(t.updated_at) desc limit 500;`;
}

/** The distinct non-empty strings of a list sent (at most 500, as many as the filters offer). */
function strings(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.trim().length > 0))].slice(0, 500) : [];
}

/** The ids of the values the board still has. */
function known(value: unknown, id: (asked: string) => string | undefined): string[] {
  return [...new Set(strings(value).map(id).filter((item): item is string => item !== undefined))];
}
