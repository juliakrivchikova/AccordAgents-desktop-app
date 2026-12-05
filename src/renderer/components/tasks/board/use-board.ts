import { useEffect, useRef, useState } from "react";

import type { TaskLive, TaskProjectsValue, TaskSummary, TasksBoardTarget } from "../../../../shared/tasks";
import type { ConversationSummary } from "../../../../shared/types";
import { tasksRequest, useTasksRead } from "../use-tasks";

/** Where the board window opened: its page's hash ("#tasks?project=…"). */
export function boardTargetFromHash(hash: string): TasksBoardTarget {
  const at = hash.indexOf("?");
  const query = new URLSearchParams(at >= 0 ? hash.slice(at + 1) : "");
  const project = query.get("project");
  const chat = query.get("chat");
  const task = query.get("task");
  return { ...(project !== null ? { project } : {}), ...(chat ? { chat } : {}), ...(task ? { taskId: task } : {}) };
}

export function isTasksBoardPage(hash: string): boolean {
  return hash === "#tasks" || hash.startsWith("#tasks?");
}

/** Where the board is asked to go: the window's first place, then each time
 *  it is opened again (Open board, Open on the board). */
export function useBoardTarget(): TasksBoardTarget & { nonce: number } {
  const [target, setTarget] = useState(() => ({ ...boardTargetFromHash(window.location.hash), nonce: 0 }));
  useEffect(() => window.consensus?.onTasksBoardTarget?.((next) => setTarget((current) => ({ ...next, nonce: current.nonce + 1 }))), []);
  return target;
}

/** Every project with a chat or a board, and how many of its tasks are open and wait. */
export function useTaskProjects(): TaskProjectsValue["projects"] {
  const { value } = useTasksRead<TaskProjectsValue>("projects", () => tasksRequest<TaskProjectsValue>({ action: "projects" }));
  return value?.projects ?? [];
}

/** The chats as this computer lists them, read again when tasks change: a
 *  chat's title, whether it runs or went to the archive. */
export function useChatSummaries(): ReadonlyMap<string, ConversationSummary> {
  const [summaries, setSummaries] = useState<ReadonlyMap<string, ConversationSummary>>(new Map());
  useEffect(() => {
    let live = true;
    const read = (): void => {
      void window.consensus?.listConversations?.().then((list) => {
        if (live) setSummaries(new Map(list.map((summary) => [summary.id, summary])));
      }, () => undefined);
    };
    read();
    const off = window.consensus?.onTasksUpdated?.(read);
    return () => {
      live = false;
      off?.();
    };
  }, []);
  return summaries;
}

/** A task's live state as the board shows it: the server's, put right by the
 *  chat list where it knows better (a chat that went to the archive, or one
 *  no longer running after a quit cut its turn). */
export function boardTaskLive(task: TaskSummary, chat: ConversationSummary | undefined): TaskLive | undefined {
  return task.assignee ? boardLive(task.live, chat) : task.live;
}

/** A live state (a task's, a member's on it) put right by its chat. */
export function boardLive(live: TaskLive | undefined, chat: ConversationSummary | undefined): TaskLive | undefined {
  if (!live || !chat) return live;
  if (chat.archived === true) return live.state === "archived" ? live : { state: "archived", since: live.since };
  // Its turn ended: its CLI's background tasks may still run (their own state).
  if (live.state === "running" && chat.running !== true && chat.replyPending !== true) {
    return live.backgroundTasks ? { state: "background", backgroundTasks: live.backgroundTasks, since: live.since } : { state: "idle", since: live.since };
  }
  return live;
}

/** The last value read for this scope (a project), kept on screen while the
 *  next read for it loads: a change of chats or words does not empty the
 *  board, nor close the filter list it was made from. */
export function useHeldValue<T>(value: T | undefined, scope: string | undefined): T | undefined {
  const held = useRef<{ scope?: string; value?: T }>({});
  if (value !== undefined) held.current = { scope, value };
  return value ?? (held.current.scope === scope ? held.current.value : undefined);
}
