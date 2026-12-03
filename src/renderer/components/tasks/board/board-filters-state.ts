import { useCallback, useState } from "react";

import { TASK_NOT_ASSIGNED, type TaskBoard, type TaskListQuery, type TaskSummary } from "../../../../shared/tasks";

/**
 * The board's filters (the User, 2026-12-03): several values of each field
 * at once, none meaning all. Type, priority, assignee, column and the
 * board's list fields are remembered per project on this computer; the chat
 * is not (it follows where the board was opened: a chat's Open board shows
 * that chat, the sidebar every chat; the User, 2026-12-03).
 */
export interface BoardFilterValues {
  types: string[];
  priorities: string[];
  /** Handles: a task's assignee or one of its members; NOT_ASSIGNED for none. */
  assignees: string[];
  columns: string[];
  /** A list field's values, by field id. */
  fields: Record<string, string[]>;
}

/** The assignee filter's value for tasks nobody is assigned. */
export const NOT_ASSIGNED = TASK_NOT_ASSIGNED;

export const NO_FILTERS: BoardFilterValues = { types: [], priorities: [], assignees: [], columns: [], fields: {} };

const KEY = "accordagents.tasks.boardFilters.v1";

function strings(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.length > 0))] : [];
}

/** A project's filters as kept, whatever was stored. */
export function keptFilters(raw: unknown): BoardFilterValues {
  const entry = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const fields: Record<string, string[]> = {};
  if (entry.fields && typeof entry.fields === "object") {
    for (const [id, values] of Object.entries(entry.fields as Record<string, unknown>)) {
      const list = strings(values);
      if (list.length) fields[id] = list;
    }
  }
  // Handles lowercase, as the server lists them (one kept before in another case is the same).
  const assignees = [...new Set(strings(entry.assignees).map((handle) => handle === NOT_ASSIGNED ? handle : handle.toLowerCase()))];
  return { types: strings(entry.types), priorities: strings(entry.priorities), assignees, columns: strings(entry.columns), fields };
}

export function hasFilters(filters: BoardFilterValues): boolean {
  return filters.types.length > 0 || filters.priorities.length > 0 || filters.assignees.length > 0 || filters.columns.length > 0 ||
    Object.values(filters.fields).some((values) => values.length > 0);
}

function readAll(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** The shown project's filters, kept on this computer per project. */
export function useRememberedBoardFilters(project: string | undefined): [BoardFilterValues, (next: BoardFilterValues) => void] {
  const [all, setAll] = useState(readAll);
  const filters = project === undefined ? NO_FILTERS : keptFilters(all[project]);
  const set = useCallback((next: BoardFilterValues) => {
    if (project === undefined) return;
    const kept = readAll();
    if (hasFilters(next)) kept[project] = next;
    else delete kept[project];
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify(kept));
    } catch {
      // Not kept: they hold until the window closes.
    }
    setAll(kept);
  }, [project]);
  return [filters, set];
}

/** The values still on the board: a type, priority, column or list value
 *  removed from the board since filters were kept no longer filters. */
export function liveFilters(filters: BoardFilterValues, board: Pick<TaskBoard, "types" | "priorities" | "columns" | "fields">): BoardFilterValues {
  const known = (values: string[], ids: readonly string[]): string[] => values.filter((value) => ids.includes(value));
  const fields: Record<string, string[]> = {};
  for (const field of board.fields) {
    if (field.kind !== "list") continue;
    const values = known(filters.fields[field.id] ?? [], field.values ?? []);
    if (values.length) fields[field.id] = values;
  }
  return {
    types: known(filters.types, board.types.map((type) => type.id)),
    priorities: known(filters.priorities, board.priorities.map((priority) => priority.id)),
    assignees: filters.assignees,
    columns: known(filters.columns, board.columns.map((column) => column.id)),
    fields
  };
}

/** The tasks the filters let through (their columns aside: the board shows
 *  only the columns chosen) and those of the chats chosen. */
export function filteredBoardTasks(tasks: readonly TaskSummary[], filters: BoardFilterValues, chats: readonly string[]): TaskSummary[] {
  // Handles as the server compares them: whatever their case.
  const assignees = new Set(filters.assignees.map((handle) => handle === NOT_ASSIGNED ? handle : handle.toLowerCase()));
  return tasks.filter((task) => {
    if (chats.length && !(task.conversationId && chats.includes(task.conversationId))) return false;
    if (filters.types.length && !(task.type && filters.types.includes(task.type))) return false;
    if (filters.priorities.length && !(task.priority && filters.priorities.includes(task.priority))) return false;
    if (assignees.size) {
      const handles = [task.assignee?.handle, ...(task.members ?? []).map((member) => member.handle)].filter(Boolean);
      if (!handles.some((handle) => assignees.has(handle!.toLowerCase())) && !(assignees.has(NOT_ASSIGNED) && !task.assignee)) return false;
    }
    for (const [id, values] of Object.entries(filters.fields)) {
      const value = task.fields[id];
      if (values.length && (value === undefined || !values.includes(String(value)))) return false;
    }
    return true;
  });
}

/** What the board asks the server for its filters and chats (the server
 *  leaves out what the board no longer has); one chat goes as `chat` too,
 *  which a server from before the others knows. */
export function listFilterQuery(filters: BoardFilterValues, chats: readonly string[]): Partial<TaskListQuery> {
  const fieldValues = Object.fromEntries(Object.entries(filters.fields).filter(([, values]) => values.length > 0));
  return {
    ...(chats.length === 1 ? { chat: chats[0] } : chats.length > 1 ? { chats: [...chats] } : {}),
    ...(filters.columns.length ? { columns: filters.columns } : {}),
    ...(filters.types.length ? { types: filters.types } : {}),
    ...(filters.priorities.length ? { priorities: filters.priorities } : {}),
    ...(filters.assignees.length ? { assignees: filters.assignees } : {}),
    ...(Object.keys(fieldValues).length ? { fieldValues } : {})
  };
}

/** Who the assignee filter offers: everyone the tasks of the chats shown
 *  are assigned to or split among (as the server says, else as its tasks
 *  say), and anyone chosen before. */
export function boardAssignees(tasks: readonly TaskSummary[], chosen: readonly string[], known?: readonly string[]): string[] {
  const handles = new Set<string>(known);
  if (!known) {
    for (const task of tasks) {
      if (task.assignee) handles.add(task.assignee.handle.toLowerCase());
      for (const member of task.members ?? []) handles.add(member.handle.toLowerCase());
    }
  }
  for (const handle of chosen) if (handle !== NOT_ASSIGNED) handles.add(handle);
  return [...handles].sort((left, right) => left.localeCompare(right));
}
