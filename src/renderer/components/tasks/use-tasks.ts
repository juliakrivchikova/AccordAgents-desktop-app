import { useCallback, useEffect, useRef, useState } from "react";

import { t } from "@/renderer/lib/i18n";
import { checklistOrderNotKept } from "../../../shared/taskChecklist";
import type {
  HubTasksRequest, TaskBoard, TaskListQuery, TaskListValue, TaskRecord, TaskResult, TaskUpdateRequest, TasksUpdatedEvent
} from "../../../shared/tasks";
import type { Given } from "../../../shared/types";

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

/** `inputs`: what the User attaches to the task or the comment it sends. */
export function tasksRequest<T>(request: Given<HubTasksRequest>): Promise<TaskResult<T>> {
  const ask = window.consensus?.tasksRequest;
  if (!ask) return Promise.resolve({ ok: false, error: { code: "server_unavailable", message: t("This window cannot reach tasks.") } });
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
 *  older than the one shown (an answer that came late) is dropped too.
 *  `set` shows a value got another way, unless another key is read by now. */
export function useTasksRead<T>(
  key: string | undefined,
  read: () => Promise<TaskResult<T>>,
  newer?: (next: T, shown: T) => boolean
): Loaded<T> & { set: (key: string, value: T) => void } {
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
  const set = useCallback((asked: string, value: T) => {
    if (current.current.key === asked) setState((before) => (olderThanShown(before, asked, value, newerRef.current) ? before : { key: asked, value }));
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
export type TaskChange = Given<Omit<TaskUpdateRequest, "requestId" | "taskId">>;

/** What a form changes of the files of a task's description. */
export type TaskFilesChange = Pick<TaskChange, "inputs" | "detached">;

/** A text of a task the User writes over: refused with why, or with the text
 *  as it is by now when someone else changed that very text. */
export type TaskTextRefusal = { why: string } | { now: string };

export const textChangedMeanwhile = (label: "Title" | "Description"): string => t(label === "Title"
  ? "The title was changed while you were writing. Save again to replace it with yours."
  : "The description was changed while you were writing. Save again to replace it with yours.");

export interface TaskRecordState extends Loaded<TaskRecord> {
  /** Sends a change; the task as the server keeps it comes back. A refused
   *  change says why (a conflict shows the task as it is now). */
  update: (change: TaskChange) => Promise<string | undefined>;
  /** Writes `text` over the text the User saw. Another change of the task
   *  does not stop it; one of this text does, and is not written over.
   *  `files`: those of the description that go with it. */
  rewrite: (field: "title" | "notes", seen: string, text: string, files?: TaskFilesChange) => Promise<TaskTextRefusal | undefined>;
}

/** One task in full (notes, plan, history), as the User reads and changes it. */
export function useTaskRecord(taskId: string | undefined): TaskRecordState {
  // Answers to quick changes can come in any order: one older than the task
  // shown is not shown over it (live state changes keep its version).
  const loaded = useTasksRead<TaskRecord>(taskId, () => tasksRequest<TaskRecord>({ action: "read", taskId: taskId! }),
    (next, shown) => next.version >= shown.version);
  const { set } = loaded;
  /** The task as last answered: a second text saved at once starts from it, not from the one rendered. */
  const answered = useRef<TaskRecord>();
  const send = useCallback(async (id: string, change: TaskChange): Promise<TaskResult<TaskRecord>> => {
    const result = await tasksRequest<TaskRecord>({ action: "update", requestId: crypto.randomUUID(), taskId: id, ...change });
    const now = result.ok ? result.value : taskOf(id, result.error.current);
    if (now) {
      answered.current = now;
      set(id, now);
    }
    return result;
  }, [set]);
  const update = useCallback(async (change: TaskChange): Promise<string | undefined> => {
    if (!taskId) return t("No task is open.");
    const result = await send(taskId, change);
    if (!result.ok) return result.error.message;
    if (change.addPapers?.length && !result.value.papers) return t("Your server is older than papers on tasks; it keeps them once it updates.");
    // A server from before places for items took the change and left them out.
    return checklistOrderNotKept(change.checklist, result.value.checklist)
      ? t("Your server is older than moving checklist items; it keeps them once it updates.")
      : undefined;
  }, [send, taskId]);
  const rewrite: TaskRecordState["rewrite"] = async (field, seen, text, files) => {
    if (!loaded.value) return { why: t("No task is open.") };
    const last = taskOf(loaded.value.id, answered.current);
    let task: TaskRecord = last && last.version > loaded.value.version ? last : loaded.value;
    while (task[field] === seen) {
      const result: TaskResult<TaskRecord> = await send(task.id, { [field]: text, baseVersion: task.version, ...files });
      if (result.ok) return undefined;
      const now: TaskRecord | undefined = result.error.code === "conflict" ? taskOf(task.id, result.error.current) : undefined;
      if (!now || now.version <= task.version) return { why: result.error.message };
      task = now;
    }
    return { now: task[field] };
  };
  return { value: loaded.value, error: loaded.error, reload: loaded.reload, update, rewrite };
}

/** The task a refusal gives as it is now, when it is this one. */
function taskOf(id: string, current: TaskRecord | TaskBoard | undefined): TaskRecord | undefined {
  return current && "id" in current && current.id === id ? current : undefined;
}
