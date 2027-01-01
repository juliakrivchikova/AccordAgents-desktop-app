import { useEffect, useRef, useState } from "react";

import type { TaskBoard, TaskListValue, TaskLive, TaskProjectsValue, TaskResult, TaskSummary, TasksBoardTarget } from "../../../../shared/tasks";
import type { ConversationSummary } from "../../../../shared/types";
import { tasksRequest, useTasksRead, type Loaded } from "../use-tasks";
import type { BoardFilterValues } from "./board-filters-state";
import { joinBoards, joinProjectLists, projectFilterQuery, type JoinedBoard, type ProjectList } from "./board-projects";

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

/** Where the window opened, and `onAgain` each time the board is asked for
 *  again (Open board, Open on the board). */
export function useBoardTarget(onAgain: (target: TasksBoardTarget) => void): TasksBoardTarget {
  const [first] = useState(() => boardTargetFromHash(window.location.hash));
  const latest = useRef(onAgain);
  latest.current = onAgain;
  useEffect(() => window.consensus?.onTasksBoardTarget?.((next) => latest.current(next)), []);
  return first;
}

/** Every project with a chat or a board, and how many of its tasks are open and wait. */
export function useTaskProjects(): Loaded<TaskProjectsValue> {
  return useTasksRead<TaskProjectsValue>("projects", () => tasksRequest<TaskProjectsValue>({ action: "projects" }));
}

/** What the board asks of the projects it shows. */
export interface BoardListsAsk {
  projects: readonly string[];
  /** The filters chosen, with the ids of the joined board. */
  kept: BoardFilterValues;
  chats: readonly string[];
  words: string;
  doneLimit: number;
}

export interface BoardListsValue extends JoinedBoard {
  lists: ProjectList[];
  /** Projects left out: their list could not be read, and why. */
  failed?: { projects: string[]; message: string };
}

interface ProjectRead {
  project: string;
  excluded: boolean;
  result: TaskResult<TaskListValue>;
  /** The board its filters were put in its own ids by. */
  askedBy?: TaskBoard;
}

function readProjects(ask: BoardListsAsk, boards: ReadonlyMap<string, TaskBoard>): Promise<ProjectRead[]> {
  const known = ask.projects.flatMap((project) => boards.get(project) ?? []);
  const joined = known.length ? { ...joinBoards(known), boards } : undefined;
  return Promise.all(ask.projects.map(async (project) => {
    const { query, excluded } = projectFilterQuery(ask.kept, ask.chats, project, joined);
    const result = await tasksRequest<TaskListValue>({
      action: "list", project, ...query, filterChoices: true, ...(ask.words ? { query: ask.words } : {}), doneLimit: ask.doneLimit
    });
    return { project, excluded, result, ...(boards.has(project) ? { askedBy: boards.get(project) } : {}) };
  }));
}

/** Each project asked for the filters in its own ids, read off its board:
 *  boards not known yet are read first, and a project whose board changed
 *  meanwhile is asked again once. A project that cannot be read again keeps
 *  its last list for the same ask, as one project's board keeps its value;
 *  one with none is left out, and says so. */
async function readBoardLists(ask: BoardListsAsk, last: { key: string; value: BoardListsValue } | undefined): Promise<TaskResult<BoardListsValue>> {
  const boards = new Map(last?.value.boards);
  const before = last?.key === JSON.stringify(ask) ? last.value : undefined;
  const missing = ask.projects.filter((project) => !boards.has(project));
  // One project is asked in its own ids anyway.
  if (ask.projects.length > 1 && missing.length) {
    const read = await Promise.all(missing.map((project) => tasksRequest<TaskBoard>({ action: "board", project })));
    read.forEach((result, at) => { if (result.ok) boards.set(missing[at]!, result.value); });
  }
  let reads = await readProjects(ask, boards);
  const changed = reads.filter((read) => read.result.ok && read.result.value.board.version !== read.askedBy?.version);
  if (ask.projects.length > 1 && changed.length) {
    for (const read of changed) if (read.result.ok) boards.set(read.project, read.result.value.board);
    reads = await readProjects(ask, boards);
  }
  const lists: ProjectList[] = [];
  const failed: string[] = [];
  let message: string | undefined;
  for (const read of reads) {
    if (read.result.ok) {
      lists.push({ project: read.project, value: read.result.value, ...(read.excluded ? { excluded: true } : {}) });
      continue;
    }
    message = read.result.error.message;
    const kept = before?.lists.find((list) => list.project === read.project);
    if (kept) lists.push(kept);
    else failed.push(read.project);
  }
  if (!lists.length) return { ok: false, error: { code: "server_unavailable", message: message ?? "No project to show." } };
  const value: BoardListsValue = { ...joinProjectLists(lists), lists };
  if (failed.length) value.failed = { projects: failed, message: message! };

  return { ok: true, value };
}

/** The tasks of the projects shown as one board (joinProjectLists), kept current. */
export function useBoardLists(ask: BoardListsAsk | undefined): Loaded<BoardListsValue> {
  const last = useRef<{ key: string; value: BoardListsValue }>();
  const key = ask ? JSON.stringify(ask) : undefined;
  const { set: _set, ...loaded } = useTasksRead<BoardListsValue>(key, () => readBoardLists(ask!, last.current));
  if (loaded.value && key !== undefined) last.current = { key, value: loaded.value };
  return loaded;
}

/** What useChatSummaries gives until the first answer. */
export const CHATS_NOT_READ: ReadonlyMap<string, ConversationSummary> = new Map();

/** The chats as this computer lists them, read again when tasks change and
 *  when she comes back to the board (from a chat she renamed): a chat's
 *  title, its members, whether it runs or went to the archive. */
export function useChatSummaries(): ReadonlyMap<string, ConversationSummary> {
  const [summaries, setSummaries] = useState(CHATS_NOT_READ);
  useEffect(() => {
    let live = true;
    const read = (): void => {
      void window.consensus?.listConversations?.().then((list) => {
        if (live) setSummaries(new Map(list.map((summary) => [summary.id, summary])));
      }, () => {
        if (live) setSummaries((known) => known === CHATS_NOT_READ ? new Map() : known);
      });
    };
    read();
    const off = window.consensus?.onTasksUpdated?.(read);
    window.addEventListener("focus", read);
    return () => {
      live = false;
      off?.();
      window.removeEventListener("focus", read);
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
