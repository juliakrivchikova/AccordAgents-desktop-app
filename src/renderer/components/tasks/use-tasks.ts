import { useCallback, useEffect, useRef, useState } from "react";

import { checklistOrderNotKept } from "../../../shared/taskChecklist";
import type {
  HubTasksRequest, TaskListQuery, TaskListValue, TaskRecord, TaskResult, TaskUpdateRequest, TasksUpdatedEvent
} from "../../../shared/tasks";

/** Windows of this app showing tasks: the computer asks the server for
 *  changes more often while there is one (DesktopTasks.watch). One count per
 *  window, as each list and task view watches on its own. */
let watching = 0;

function watchTasks(on: boolean): void {
  const before = watching;
  watching = Math.max(0, watching + (on ? 1 : -1));
  if ((before === 0) !== (watching === 0)) void window.consensus?.watchTasks?.(watching > 0).catch(() => undefined);
}

/** Calls `reload` when tasks may have changed (a change made through this
 *  computer, no head, or a newer head on the server), while `on`. */
function useTasksUpdates(on: boolean, reload: () => void): void {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    if (!on) return undefined;
    watchTasks(true);
    let head: number | undefined;
    // A window without the tasks bridge (an older preload) reads nothing.
    const off = window.consensus?.onTasksUpdated?.((event: TasksUpdatedEvent) => {
      if (event.head !== undefined && event.head === head) return;
      if (event.head !== undefined) head = event.head;
      reloadRef.current();
    });
    return () => {
      off?.();
      watchTasks(false);
    };
  }, [on]);
}

export function tasksRequest<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
  const ask = window.consensus?.tasksRequest;
  if (!ask) return Promise.resolve({ ok: false, error: { code: "server_unavailable", message: "This window cannot reach tasks." } });
  return ask<T>(request).catch((error: unknown) => ({
    ok: false as const,
    error: { code: "server_unavailable" as const, message: error instanceof Error ? error.message : String(error) }
  }));
}

export interface Loaded<T> {
  value?: T;
  /** Why the last read failed (the old value, if any, stays shown). */
  error?: string;
  reload: () => void;
}

function olderThanShown<T>(shown: { key?: string; value?: T }, asked: string, next: T, newer: ((next: T, shown: T) => boolean) | undefined): boolean {
  return newer !== undefined && shown.key === asked && shown.value !== undefined && !newer(next, shown.value);
}

/** One read kept current: answers to an older read (another chat, another
 *  task) are dropped, and the last value stays on screen while the next is
 *  read (no flicker). `key` undefined reads nothing. With `newer`, a value
 *  older than the one shown (an answer that came late) is dropped too. */
export function useTasksRead<T>(
  key: string | undefined,
  read: () => Promise<TaskResult<T>>,
  newer?: (next: T, shown: T) => boolean
): Loaded<T> & { set: (value: T) => void } {
  const [state, setState] = useState<{ key?: string; value?: T; error?: string }>({});
  const readRef = useRef(read);
  readRef.current = read;
  const current = useRef<{ key?: string; seq: number }>({ seq: 0 });
  const newerRef = useRef(newer);
  newerRef.current = newer;
  const reload = useCallback(() => {
    const asked = current.current.key;
    if (asked === undefined) return;
    const seq = ++current.current.seq;
    void readRef.current().then((result) => {
      if (current.current.seq !== seq || current.current.key !== asked) return;
      setState((before) => result.ok
        ? (olderThanShown(before, asked, result.value, newerRef.current) ? before : { key: asked, value: result.value })
        : { key: asked, ...(before.key === asked && before.value !== undefined ? { value: before.value } : {}), error: result.error.message });
    });
  }, []);
  useEffect(() => {
    current.current = { key, seq: current.current.seq + 1 };
    reload();
  }, [key, reload]);
  useTasksUpdates(key !== undefined, reload);
  const set = useCallback((value: T) => {
    const asked = current.current.key;
    if (asked !== undefined) setState((before) => (olderThanShown(before, asked, value, newerRef.current) ? before : { key: asked, value }));
  }, []);
  // A value read for another key is never shown for this one.
  const mine = state.key === key;
  return { ...(mine && state.value !== undefined ? { value: state.value } : {}), ...(mine && state.error ? { error: state.error } : {}), reload, set };
}

/** A project's tasks (a chat's, with `chat`) and its board, as the User. */
export function useTaskList(query: (TaskListQuery & { project: string }) | undefined): Loaded<TaskListValue> {
  const key = query ? JSON.stringify(query) : undefined;
  const { set: _set, ...loaded } = useTasksRead<TaskListValue>(key, () => tasksRequest<TaskListValue>({ action: "list", ...query! }));
  return loaded;
}

/** What a change of the User's to a task sets (TaskUpdateRequest less its ids). */
export type TaskChange = Omit<TaskUpdateRequest, "requestId" | "taskId">;

export interface TaskRecordState extends Loaded<TaskRecord> {
  /** Sends a change; the task as the server keeps it comes back. A refused
   *  change says why (a conflict shows the task as it is now). */
  update: (change: TaskChange) => Promise<string | undefined>;
}

/** One task in full (notes, plan, history), as the User reads and changes it. */
export function useTaskRecord(taskId: string | undefined): TaskRecordState {
  // Answers to quick changes can come in any order: one older than the task
  // shown is not shown over it (live state changes keep its version).
  const loaded = useTasksRead<TaskRecord>(taskId, () => tasksRequest<TaskRecord>({ action: "read", taskId: taskId! }),
    (next, shown) => next.id !== shown.id || next.version >= shown.version);
  const { set } = loaded;
  const update = useCallback(async (change: TaskChange): Promise<string | undefined> => {
    if (!taskId) return "No task is open.";
    const result = await tasksRequest<TaskRecord>({ action: "update", requestId: crypto.randomUUID(), taskId, ...change });
    if (result.ok) {
      set(result.value);
      // A server from before places for items took the change and left them out.
      return checklistOrderNotKept(change.checklist, result.value.checklist) ? "Your server is older than moving checklist items; it keeps them once it updates." : undefined;
    }
    const current = result.error.current;
    if (current && "id" in current && current.id === taskId) set(current);
    return result.error.message;
  }, [set, taskId]);
  return { value: loaded.value, error: loaded.error, reload: loaded.reload, update };
}
