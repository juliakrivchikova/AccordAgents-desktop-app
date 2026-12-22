import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MagnifyingGlassIcon, PlusIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isMacPlatform } from "../../../lib/platform";
import { useSidePanelMotion } from "../../../lib/use-panel-motion";
import { TASK_DONE_SHOWN, taskProjectName, type TaskRecord, type TaskSummary } from "../../../../shared/tasks";
import { AppMultiSelect, IconButton, SidePanelResizer, useSidePanelWidth } from "../../primitives";
import { BoardColumns } from "./board-columns";
import { BoardDrawer } from "./board-drawer";
import { BoardFilters } from "./board-filters";
import { NO_FILTERS, boardAssignees, filteredBoardTasks, hasFilters, liveFilters, useRememberedBoardFilters } from "./board-filters-state";
import { projectsScope } from "./board-projects";
import { BoardSettingsDialog } from "./board-settings";
import { NewTaskDialog } from "./new-task-dialog";
import { startTask } from "./start-task";
import { boardLive, boardTaskLive, useBoardLists, useBoardTarget, useChatSummaries, useHeldValue, useTaskProjects } from "./use-board";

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

/** The task board window (mockups v5, 03 to 07): the columns of the projects
 *  chosen (several at once, none meaning every one, joined by name; the User,
 *  2026-12-19), the filters (several values each, remembered per choice of
 *  projects but the chat's) and search, a task opened in a drawer, the
 *  board's settings and New task. */
export const TasksBoardApp = (): JSX.Element => {
  const target = useBoardTarget();
  const projects = useTaskProjects();
  const summaries = useChatSummaries();
  // As the server names projects (a chat's folder may come with spaces).
  const [chosen, setChosen] = useState<string[]>(() => target.project !== undefined ? [target.project.trim()] : lastProjects());
  // The chats shown: where the board was opened, not remembered (the User, 2026-12-03).
  const [chats, setChats] = useState<string[]>(target.chat ? [target.chat] : []);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [doneLimit, setDoneLimit] = useState(TASK_DONE_SHOWN);
  const [openTaskId, setOpenTaskId] = useState(target.taskId);
  const [dialog, setDialog] = useState<"settings" | "new">();
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState<string>();
  // Opened again: from a chat, that chat; from the sidebar, every chat. The
  // project's remembered filters stay.
  useEffect(() => {
    if (target.nonce === 0) return;
    if (target.project !== undefined) setChosen([target.project.trim()]);
    setChats(target.chat ? [target.chat] : []);
    setOpenTaskId(target.taskId);
  }, [target]);
  const shownProjects = chosen.length ? chosen : projects.map((entry) => entry.project);
  const scope = projectsScope(chosen);
  useEffect(() => {
    try {
      globalThis.localStorage?.setItem(LAST_PROJECTS_KEY, JSON.stringify(chosen));
    } catch {
      // Not kept: the next opening shows every project.
    }
  }, [chosen]);
  const [kept, setKept] = useRememberedBoardFilters(scope);
  // The server filters (a value no longer on the board filters nothing
  // there either), so that a closed column counts what they let through;
  // the board filters what it gives as well (a server from before them).
  const list = useBoardLists(shownProjects.length ? { projects: shownProjects, kept, chats, words: query.trim(), doneLimit } : undefined);
  const listed = useHeldValue(list.value, scope);
  const board = listed?.board;
  const filters = useMemo(() => board ? liveFilters(kept, board) : NO_FILTERS, [kept, board]);
  const tasks = useMemo(() => filteredBoardTasks(listed?.tasks ?? [], filters, chats), [listed?.tasks, filters, chats]);
  // Only the columns chosen.
  const shownBoard = useMemo(() => board && filters.columns.length ? { ...board, columns: board.columns.filter((column) => filters.columns.includes(column.id)) } : board,
    [board, filters.columns]);
  // The projects' chats this computer lists, and any a task names: one
  // chat shown still offers the others.
  const shownKey = JSON.stringify(shownProjects);
  const chatOptions = useMemo(() => {
    const shown = new Set(JSON.parse(shownKey) as string[]);
    const titles = new Map<string, string>();
    for (const summary of summaries.values()) {
      if (summary.kind === "chat" && !summary.archived && shown.has((summary.repoPath ?? "").trim())) titles.set(summary.id, summary.title || "Untitled chat");
    }
    // As the server lists them, whatever the filters let through (a server from before: as its tasks name them).
    const named = listed?.chats ?? (listed?.tasks ?? []).flatMap((task) => task.conversationId ? [{ id: task.conversationId, title: task.chatTitle }] : []);
    for (const chat of named) if (!titles.has(chat.id)) titles.set(chat.id, summaries.get(chat.id)?.title ?? chat.title ?? "Untitled chat");
    for (const chat of chats) if (!titles.has(chat)) titles.set(chat, summaries.get(chat)?.title ?? "This chat");
    return [...titles].map(([value, label]) => ({ value, label }));
  }, [listed?.chats, listed?.tasks, summaries, chats, shownKey]);
  const chatTitle = (task: TaskSummary): string | undefined =>
    task.conversationId ? summaries.get(task.conversationId)?.title ?? task.chatTitle : undefined;
  const live = (task: TaskSummary) => boardTaskLive(task, task.conversationId ? summaries.get(task.conversationId) : undefined);
  const start = async (task: TaskRecord): Promise<void> => {
    setStarting(true);
    const failed = await startTask(task);
    setStarting(false);
    setNotice(failed);
    list.reload();
  };
  // The drawer is the app's right side panel: resized as the chat's, its width
  // kept while it is closed (the User, 2026-12-03); 420 px at first, as mockup v5.
  const mainRef = useRef<HTMLDivElement>(null);
  const mainRoot = useCallback(() => mainRef.current, []);
  const drawerShown = Boolean(openTaskId && board);
  const drawerWidth = useSidePanelWidth(mainRoot, drawerShown, 420);
  // It slides as the chat's right side does; one the window was opened with stands at once.
  const drawer = useSidePanelMotion({
    view: mainRef,
    scope: board ? scope : undefined,
    content: openTaskId && board ? (
      <BoardDrawer key={openTaskId} taskId={openTaskId} boardOf={(project) => listed?.boards.get(project)} live={live} chatTitle={chatTitle}
        memberLive={(task, participantId) => boardLive(task.members?.find((member) => member.participantId === participantId)?.live,
          task.conversationId ? summaries.get(task.conversationId) : undefined)}
        starting={starting}
        onStart={(task) => void start(task)} onClose={() => setOpenTaskId(undefined)} />
    ) : null
  });
  const projectOptions = useMemo(() => {
    const known = projects.map((entry) => ({ value: entry.project, label: taskProjectName(entry.project) }));
    for (const project of chosen) if (!known.some((entry) => entry.value === project)) known.unshift({ value: project, label: taskProjectName(project) });
    return known;
  }, [projects, chosen]);
  // Each project's own board, in the order shown.
  const ownBoards = useMemo(() => listed?.lists.map((entry) => entry.value.board) ?? [], [listed?.lists]);
  const failed = list.value?.failed;
  return (
    <div className="app-shell-root tasks-board-root" data-platform={isMacPlatform() ? "mac" : undefined} data-testid="tasks-board">
      <header className="tasks-board-head" data-titlebar>
        <h1 className="tasks-board-title">Tasks</h1>
        {projectOptions.length > 0 && (
          <AppMultiSelect values={chosen} options={projectOptions} allLabel="All projects" ariaLabel="Project" clearLabel="Show all projects"
            testId="tasks-board-project" onValuesChange={(values) => { setChosen(values); setChats([]); setOpenTaskId(undefined); }} />
        )}
        <span className="grow" />
        {searching || query
          ? <Input autoFocus className="tasks-board-search" aria-label="Search tasks" placeholder="Search" value={query}
            onChange={(event) => setQuery(event.target.value)} onBlur={() => setSearching(false)}
            onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); setSearching(false); } }} />
          : <IconButton icon={MagnifyingGlassIcon} label="Search" tooltip="Search" onClick={() => setSearching(true)} />}
        <IconButton icon={SlidersHorizontalIcon} label="Board settings" tooltip="Board settings" disabled={!board} onClick={() => setDialog("settings")}
          data-testid="tasks-board-settings-open" />
        <Button size="sm" variant="outline" disabled={!board} onClick={() => setDialog("new")} data-testid="tasks-board-new">
          <PlusIcon size={14} aria-hidden="true" />New task
        </Button>
      </header>
      {board && (
        <BoardFilters board={board} filters={filters} onFilters={setKept} chats={chats} chatOptions={chatOptions} onChats={setChats}
          assignees={boardAssignees(listed?.tasks ?? [], filters.assignees, listed?.assignees)}
          onReset={chats.length > 0 || hasFilters(filters) ? () => { setChats([]); setKept(NO_FILTERS); } : undefined} />
      )}
      {/* A failed read shows, also over a board kept from the read before (other chats or words). */}
      {(notice || failed || (list.error && (!board || !list.value))) && (
        <p className="tasks-board-notice" role="alert">
          {notice ?? (failed ? `Could not read the tasks of ${failed.projects.map(taskProjectName).join(", ")}: ${failed.message}` : list.error)}
        </p>
      )}
      <div ref={mainRef} className={`tasks-board-main${drawerWidth.isResizing ? " resizing-thread" : ""}`}
        data-side-panel-motion={drawer.motion}
        style={{ "--tasks-board-drawer-width": `${drawerWidth.width}px` } as CSSProperties}>
        {board
          ? <BoardColumns board={shownBoard ?? board} tasks={tasks} doneTotals={listed?.doneTotals ?? {}} live={live} chatTitle={chatTitle}
            {...(ownBoards.length > 1 ? { projectName: (task: TaskSummary) => taskProjectName(task.project) } : {})}
            openTaskId={openTaskId} onOpenTask={setOpenTaskId} onShowMore={() => setDoneLimit((limit) => limit + DONE_MORE)} />
          : shownProjects.length === 0 && projects.length === 0 && !list.error
            ? <p className="tasks-board-empty">No projects yet. Tasks appear here once a chat gives one.</p>
            : null}
        {drawerShown && <SidePanelResizer onStartResize={drawerWidth.startResize} />}
        {drawer.content}
      </div>
      {dialog === "settings" && ownBoards.length > 0 && <BoardSettingsDialog boards={ownBoards} onClose={() => setDialog(undefined)} onSaved={list.reload} />}
      {dialog === "new" && ownBoards.length > 0 && (
        <NewTaskDialog boards={ownBoards} onClose={() => setDialog(undefined)}
          onCreated={(task) => { setChats([]); setOpenTaskId(task.id); list.reload(); }} />
      )}
    </div>
  );
};
