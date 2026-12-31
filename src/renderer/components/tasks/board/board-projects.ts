import { t } from "@/renderer/lib/i18n";
import { taskProjectName, type TaskBoard, type TaskListQuery, type TaskListValue, type TaskSummary } from "../../../../shared/tasks";
import { liveFilters, type BoardFilterValues } from "./board-filters-state";

/**
 * The board of several projects at once (the User, 2026-12-19): the project
 * is chosen as the other filters are, several at once, none meaning every
 * project. Their columns, types, priorities and list fields are joined by
 * name: A's columns B and C with D's C and E are B, C, E, and C holds the
 * tasks of both. An entry of a joined board has its name for id (filters
 * kept for several projects mean the same whatever projects come and go);
 * one project's board stays as it is, ids and remembered filters too.
 */

export function boardProjectLabel(project: string): string {
  return project ? taskProjectName(project) : t("No project");
}

type Entry = { id: string; name: string };
type Kind = "columns" | "types" | "priorities" | "fields";

/** For each project, the id each entry of its own board has on the joined one. */
export type JoinedIds = Record<Kind, ReadonlyMap<string, ReadonlyMap<string, string>>>;

export interface ProjectList {
  project: string;
  value: TaskListValue;
  /** A filter chosen lets none of its tasks through (it has no column, type
   *  or value of those chosen): its board is joined, its tasks are not. */
  excluded?: boolean;
}

export interface JoinedBoard {
  board: TaskBoard;
  /** With the ids of the joined board. */
  tasks: TaskSummary[];
  doneTotals: Record<string, number>;
  chats?: TaskListValue["chats"];
  assignees?: string[];
  ids: JoinedIds;
  /** Each project's own board: what changes one project (a task opened, New task, Board settings) works on it. */
  boards: ReadonlyMap<string, TaskBoard>;
}

/** An entry of a board by its name: its id is another in each project. */
export function nameKey(entry: { name: string }): string {
  return entry.name.trim().toLocaleLowerCase();
}

/** The entries of every board joined by name (one board: as it is). A
 *  project's new entry goes right after its entry before it, or, first of
 *  its board, before its next one already there. */
function joinEntries<T extends Entry>(
  boards: readonly TaskBoard[],
  entriesOf: (board: TaskBoard) => readonly T[],
  merged: (kept: T, next: T) => T = (kept) => kept
): { entries: T[]; ids: Map<string, Map<string, string>> } {
  const joined: T[] = [];
  const ids = new Map<string, Map<string, string>>();
  const idOf = (entry: T): string => boards.length === 1 ? entry.id : `name:${nameKey(entry)}`;
  const indexOf = (id: string): number => joined.findIndex((kept) => kept.id === id);
  for (const board of boards) {
    const own = ids.get(board.project) ?? new Map<string, string>();
    ids.set(board.project, own);
    const entries = entriesOf(board);
    let previous: string | undefined;
    entries.forEach((entry, index) => {
      const id = idOf(entry);
      own.set(entry.id, id);
      if (indexOf(id) >= 0) {
        joined[indexOf(id)] = merged(joined[indexOf(id)]!, entry);
        previous = id;
        return;
      }
      const next = entries.slice(index + 1).map(idOf).find((later) => indexOf(later) >= 0);
      joined.splice(previous !== undefined ? indexOf(previous) + 1 : next !== undefined ? indexOf(next) : joined.length, 0, { ...entry, id });
      previous = id;
    });
  }
  return { entries: joined, ids };
}

/** The joined board of these projects' boards, and where each own entry is on it. */
export function joinBoards(boards: readonly TaskBoard[]): { board: TaskBoard; ids: JoinedIds } {
  const columns = joinEntries(boards, (board) => board.columns);
  const types = joinEntries(boards, (board) => board.types);
  const priorities = joinEntries(boards, (board) => board.priorities);
  const fields = joinEntries(boards, (board) => board.fields, (kept, next) => kept.kind === "list" && next.kind === "list"
    ? { ...kept, values: [...new Set([...kept.values ?? [], ...next.values ?? []])] }
    : kept);
  return {
    board: {
      project: boards[0]?.project ?? "", columns: columns.entries, types: types.entries, priorities: priorities.entries, fields: fields.entries,
      version: boards.length === 1 ? boards[0]!.version : 0
    },
    ids: { columns: columns.ids, types: types.ids, priorities: priorities.ids, fields: fields.ids }
  };
}

function joinedId(ids: JoinedIds, kind: Kind, project: string, id: string): string {
  return ids[kind].get(project)?.get(id) ?? id;
}

/** A task with the ids of the joined board. */
function joinedTask(task: TaskSummary, ids: JoinedIds): TaskSummary {
  const at = (kind: Kind, id: string): string => joinedId(ids, kind, task.project, id);
  return {
    ...task,
    column: at("columns", task.column),
    ...(task.type !== undefined ? { type: at("types", task.type) } : {}),
    ...(task.priority !== undefined ? { priority: at("priorities", task.priority) } : {}),
    fields: Object.fromEntries(Object.entries(task.fields).map(([id, value]) => [at("fields", id), value]))
  };
}

/** The lists of the projects shown as one board. */
export function joinProjectLists(lists: readonly ProjectList[]): JoinedBoard {
  const { board, ids } = joinBoards(lists.map((list) => list.value.board));
  const counted = lists.filter((list) => !list.excluded);
  const doneTotals: Record<string, number> = {};
  for (const list of counted) {
    for (const [column, total] of Object.entries(list.value.doneTotals)) {
      const id = joinedId(ids, "columns", list.project, column);
      doneTotals[id] = (doneTotals[id] ?? 0) + total;
    }
  }
  const chats = new Map<string, { id: string; title?: string }>();
  for (const list of lists) for (const chat of list.value.chats ?? []) if (!chats.has(chat.id)) chats.set(chat.id, chat);
  // Whom to offer as the server says, once every project's server says it.
  const assignees = lists.every((list) => list.value.assignees)
    ? [...new Set(lists.flatMap((list) => list.value.assignees!))].sort((left, right) => left.localeCompare(right))
    : undefined;
  return {
    board,
    // Newest first, as the server gives one project's.
    tasks: counted.flatMap((list) => list.value.tasks.map((task) => joinedTask(task, ids)))
      .sort((left, right) => lists.length > 1 ? right.updatedAt.localeCompare(left.updatedAt) : 0),
    doneTotals,
    ...(lists.some((list) => list.value.chats) ? { chats: [...chats.values()] } : {}),
    ...(assignees ? { assignees } : {}),
    ids,
    boards: new Map(lists.map((list) => [list.project, list.value.board]))
  };
}

/** The own ids of a project whose joined ids were chosen. */
function ownIds(ids: JoinedIds, kind: Kind, project: string, chosen: readonly string[]): string[] {
  return [...ids[kind].get(project) ?? []].filter(([, joined]) => chosen.includes(joined)).map(([own]) => own);
}

/** What one project is asked for the filters chosen on the joined board, and
 *  whether they let none of its tasks through. With no joined board yet, the
 *  joined ids go as they are (a board of the defaults has the same ones). */
export function projectFilterQuery(
  kept: BoardFilterValues,
  chats: readonly string[],
  project: string,
  joined: Pick<JoinedBoard, "board" | "ids" | "boards"> | undefined
): { query: Partial<TaskListQuery>; excluded: boolean } {
  const filters = joined ? liveFilters(kept, joined.board) : kept;
  const board = joined?.boards.get(project);
  const own = joined && board
    ? (kind: Kind, chosen: readonly string[]): string[] => ownIds(joined.ids, kind, project, chosen)
    : (_kind: Kind, chosen: readonly string[]): string[] => [...chosen];
  const columns = own("columns", filters.columns);
  const types = own("types", filters.types);
  const priorities = own("priorities", filters.priorities);
  const fieldValues: Record<string, string[]> = {};
  let excluded = (filters.columns.length > 0 && !columns.length) || (filters.types.length > 0 && !types.length) ||
    (filters.priorities.length > 0 && !priorities.length);
  for (const [field, values] of Object.entries(filters.fields)) {
    if (!values.length) continue;
    // Only the values its own list field has: the server takes one it lacks,
    // or a field of another kind, for none chosen.
    for (const id of own("fields", [field])) {
      const offered = board?.fields.find((entry) => entry.id === id && entry.kind === "list")?.values ?? [];
      const asked = board ? values.filter((value) => offered.includes(value)) : [...values];
      if (asked.length) fieldValues[id] = asked;
    }
    if (!Object.keys(fieldValues).some((id) => joined ? joinedId(joined.ids, "fields", project, id) === field : id === field)) excluded = true;
  }
  return {
    query: {
      ...(chats.length === 1 ? { chat: chats[0] } : chats.length > 1 ? { chats: [...chats] } : {}),
      ...(columns.length ? { columns } : {}),
      ...(types.length ? { types } : {}),
      ...(priorities.length ? { priorities } : {}),
      ...(filters.assignees.length ? { assignees: filters.assignees } : {}),
      ...(Object.keys(fieldValues).length ? { fieldValues } : {})
    },
    excluded
  };
}

/** Where the filters of a choice of projects are remembered: one project's
 *  under its own name, as before several could be chosen. */
export function projectsScope(projects: readonly string[]): string {
  return projects.length === 1 ? projects[0]! : JSON.stringify([...projects].sort());
}
