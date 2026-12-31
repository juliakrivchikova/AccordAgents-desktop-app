import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { t, useLocale } from "@/renderer/lib/i18n";

import { TASK_DONE_SHOWN, type TaskColumn, type TaskRecord, type TaskSummary } from "../../../../shared/tasks";
import type { AppSelectOption } from "../../primitives";
import { tasksRequest } from "../use-tasks";
import {
  boardAssignees, filteredBoardTasks, hasFilters, liveFilters, NO_FILTERS, useRememberedBoardFilters, type BoardFilterValues
} from "./board-filters-state";
import { boardLanes, withMoves, type BoardLane, type BoardLanesInput, type PendingMove } from "./board-lanes";
import { boardProjectLabel, projectsScope, type JoinedBoard } from "./board-projects";
import type { BoardView } from "./board-view";
import { useTaskStarts } from "./start-task";
import { useBoardLists, useBoardTarget, useChatSummaries, useHeldValue, useTaskProjects } from "./use-board";

/** The projects the board showed last, for an opening that names none (the
 *  sidebar's Tasks); none is every project. */
const LAST_PROJECTS_KEY = "accordagents.tasks.boardProjects.v2";
/** The one project kept before several could be chosen. */
const LAST_PROJECT_KEY = "accordagents.tasks.boardProject.v1";
/** Closed tasks a "Show more" adds. */
const DONE_MORE = 20;

function lastProjects(): string[] {
  try {
    const kept = globalThis.localStorage?.getItem(LAST_PROJECTS_KEY);
    if (kept === null || kept === undefined) {
      const one = globalThis.localStorage?.getItem(LAST_PROJECT_KEY);
      return one === null || one === undefined ? [] : [one.trim()];
    }
    const parsed = JSON.parse(kept) as unknown;
    return Array.isArray(parsed) ? parsed.filter((project): project is string => typeof project === "string").map((project) => project.trim()) : [];
  } catch {
    return [];
  }
}

/** Cards dropped on another column, there at once: one the server refuses goes back, and says why. */
function useCardMoves(reload: () => void) {
  const [moves, setMoves] = useState<ReadonlyMap<string, PendingMove>>(new Map());
  const move = async (task: TaskSummary, column: string, target: TaskColumn): Promise<void> => {
    const dropped: PendingMove = { column, target, at: new Date().toISOString() };
    setMoves((current) => new Map(current).set(task.id, dropped));
    const result = await tasksRequest<TaskRecord>({ action: "update", requestId: crypto.randomUUID(), taskId: task.id, column: target.id });
    if (!result.ok) toast.error(result.error.message);
    setMoves((current) => {
      // Dropped again since: that move is the one shown.
      if (current.get(task.id) !== dropped) return current;
      const next = new Map(current);
      if (result.ok) next.set(task.id, { ...dropped, version: result.value.version });
      else next.delete(task.id);
      return next;
    });
    reload();
  };
  return { moves, move };
}

/** The tasks read, and what they were asked for by. */
interface BoardAnswer {
  joined: JoinedBoard;
  kept: BoardFilterValues;
  chats: readonly string[];
  doneLimit: number;
}

function answerLanes(answer: BoardAnswer, moves: ReadonlyMap<string, PendingMove>, summaries: BoardLanesInput["summaries"], view: BoardView): BoardLane[] {
  const joined = withMoves(answer.joined, moves);
  const { columns } = joined.board;
  const filters = liveFilters(answer.kept, joined.board);
  return boardLanes({
    joined, summaries, view, doneLimit: answer.doneLimit, now: Date.now(),
    tasks: filteredBoardTasks(joined.tasks, filters, answer.chats),
    columns: filters.columns.length ? columns.filter((column) => filters.columns.includes(column.id)) : columns
  });
}

/** What the board shows and what changes it: the projects chosen (several at
 *  once, none meaning every one, joined by name; the User, 2026-12-19), the
 *  filters (remembered per choice of projects but the chat's) and the search,
 *  the task open in the panel, and the columns with their cards. Another
 *  task, or other projects, replace the one open only when `mayLeave`. */
export function useBoardData(view: BoardView, mayLeave: () => boolean) {
  const locale = useLocale();
  // Opened again: from a chat, that chat; from the sidebar, every chat. The
  // project's remembered filters stay.
  const target = useBoardTarget(({ project, chat, taskId }) => {
    const projects = project === undefined ? chosen : [project.trim()];
    if ((taskId !== openTaskId || projectsScope(projects) !== scope) && !free()) return;
    setChosen(projects);
    setChats(chat ? [chat] : []);
    setOpenTaskId(taskId);
  });
  const projects = useTaskProjects();
  const summaries = useChatSummaries();
  // As the server names projects (a chat's folder may come with spaces).
  const [chosen, setChosen] = useState<string[]>(() => target.project !== undefined ? [target.project.trim()] : lastProjects());
  // The chats shown: where the board was opened, not remembered (the User, 2026-12-03).
  const [chats, setChats] = useState<string[]>(target.chat ? [target.chat] : []);
  const [words, setWords] = useState("");
  const [doneLimit, setDoneLimit] = useState(TASK_DONE_SHOWN);
  const [openTaskId, setOpenTaskId] = useState(target.taskId);
  const openNow = useRef(openTaskId);
  openNow.current = openTaskId;
  const free = (): boolean => openNow.current === undefined || mayLeave();
  useEffect(() => {
    try {
      globalThis.localStorage?.setItem(LAST_PROJECTS_KEY, JSON.stringify(chosen));
    } catch {
      // Not kept: the next opening shows every project.
    }
  }, [chosen]);
  const known = projects.value?.projects.map((entry) => entry.project) ?? [];
  const shownProjects = chosen.length ? chosen : known;
  const scope = projectsScope(chosen);
  const [kept, setFilters] = useRememberedBoardFilters(scope);
  // The server filters (a value no longer on the board filters nothing
  // there either), so that a closed column counts what they let through;
  // the board filters what it gives as well (a server from before them).
  const list = useBoardLists(shownProjects.length ? { projects: shownProjects, kept, chats, words: words.trim(), doneLimit } : undefined);
  // An answer is shown by what it was asked for, until the next one comes:
  // other filters put over it would leave next to nothing on the board.
  const shown = useHeldValue<BoardAnswer>(list.value && { joined: list.value, kept, chats, doneLimit }, scope);
  const joined = shown?.joined;
  const { moves, move } = useCardMoves(list.reload);
  const { startOf, start } = useTaskStarts((taskId) => openNow.current === taskId, list.reload);
  const filters = joined ? liveFilters(kept, joined.board) : NO_FILTERS;
  const lanes = shown ? answerLanes(shown, moves, summaries, view) : [];

  // The projects' chats this computer lists, and any a task names: one
  // chat shown still offers the others.
  const shownKey = JSON.stringify(shownProjects);
  const chatOptions = useMemo((): AppSelectOption[] => {
    const shown = new Set(JSON.parse(shownKey) as string[]);
    const titles = new Map<string, string>();
    for (const summary of summaries.values()) {
      if (summary.kind === "chat" && !summary.archived && shown.has((summary.repoPath ?? "").trim())) titles.set(summary.id, summary.title || t("Untitled chat"));
    }
    // As the server lists them, whatever the filters let through (a server from before: as its tasks name them).
    const named = joined?.chats ?? (joined?.tasks ?? []).flatMap((task) => task.conversationId ? [{ id: task.conversationId, title: task.chatTitle }] : []);
    for (const chat of named) if (!titles.has(chat.id)) titles.set(chat.id, summaries.get(chat.id)?.title ?? chat.title ?? t("Untitled chat"));
    for (const chat of chats) if (!titles.has(chat)) titles.set(chat, summaries.get(chat)?.title ?? t("This chat"));
    return [...titles].map(([value, label]) => ({ value, label }));
  }, [joined?.chats, joined?.tasks, summaries, chats, shownKey, locale]);

  const failed = list.value?.failed;
  const filtered = chats.length > 0 || hasFilters(filters);
  return {
    joined, lanes, summaries, scope,
    chosen,
    chooseProjects: (next: string[]) => {
      if (!free()) return;
      setChosen(next);
      setChats([]);
      setOpenTaskId(undefined);
    },
    projectOptions: [...new Set([...known, ...chosen])].map((project): AppSelectOption => ({ value: project, label: boardProjectLabel(project) })),
    filters, setFilters, chats, setChats, chatOptions,
    assignees: boardAssignees(joined?.tasks ?? [], filters.assignees, joined?.assignees),
    resetFilters: filtered ? () => { setChats([]); setFilters(NO_FILTERS); } : undefined,
    /** Takes the filters and the words off, while there are any. */
    clearAll: filtered || words.trim() ? () => { setChats([]); setFilters(NO_FILTERS); setWords(""); } : undefined,
    words, setWords,
    openTaskId,
    /** Whether another task or other projects may take the open one's place. */
    mayLeaveTask: free,
    openTask: (taskId: string) => { if (taskId === openTaskId || free()) setOpenTaskId(taskId); },
    /** The User's own word: whatever is not saved in it goes. */
    closeTask: () => setOpenTaskId(undefined),
    move, startOf, start,
    showMore: () => setDoneLimit((limit) => limit + DONE_MORE),
    reload: list.reload,
    /** The first answer is not here yet. */
    loading: !joined && !list.error && (shownProjects.length > 0 || (!projects.value && !projects.error)),
    /** The answer to these very filters and words is here. */
    answered: Boolean(list.value),
    /** Another answer is on its way, the last one still shown. */
    reading: joined !== undefined && !list.value && !list.error,
    noProjects: projects.value !== undefined && shownProjects.length === 0,
    // A failed read shows, also over a board kept from the read before (other chats or words).
    error: failed ? `Could not read the tasks of ${failed.projects.map(boardProjectLabel).join(", ")}: ${failed.message}`
      : list.value ? undefined : list.error ?? (shownProjects.length ? undefined : projects.error)
  };
}

export type BoardData = ReturnType<typeof useBoardData>;
