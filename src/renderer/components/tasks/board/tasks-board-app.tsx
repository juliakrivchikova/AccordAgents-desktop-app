import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MagnifyingGlassIcon, PlusIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isMacPlatform } from "../../../lib/platform";
import { TASK_DONE_SHOWN, taskProjectName, type TaskRecord, type TaskSummary } from "../../../../shared/tasks";
import { AppSelect, IconButton, SidePanelResizer, useSidePanelWidth } from "../../primitives";
import { useTaskList } from "../use-tasks";
import { BoardColumns } from "./board-columns";
import { BoardDrawer } from "./board-drawer";
import { BoardFilters } from "./board-filters";
import { NO_FILTERS, boardAssignees, filteredBoardTasks, hasFilters, listFilterQuery, liveFilters, useRememberedBoardFilters } from "./board-filters-state";
import { BoardSettingsDialog } from "./board-settings";
import { NewTaskDialog } from "./new-task-dialog";
import { startTask } from "./start-task";
import { boardLive, boardTaskLive, useBoardTarget, useChatSummaries, useHeldValue, useTaskProjects } from "./use-board";

/** The project the board showed last, for an opening that names none (the sidebar's Tasks). */
const LAST_PROJECT_KEY = "accordagents.tasks.boardProject.v1";
/** Closed tasks a "Show more" adds. */
const DONE_MORE = 20;

function lastProject(): string | undefined {
  try {
    return globalThis.localStorage?.getItem(LAST_PROJECT_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** The task board window (mockups v5, 03 to 07): a project's columns, its
 *  filters (several values each, remembered per project but the chat's) and
 *  search, a task opened in a drawer, the board's settings and New task. */
export const TasksBoardApp = (): JSX.Element => {
  const target = useBoardTarget();
  const projects = useTaskProjects();
  const summaries = useChatSummaries();
  const [project, setProject] = useState<string | undefined>(target.project ?? lastProject());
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
    if (target.project !== undefined) setProject(target.project);
    setChats(target.chat ? [target.chat] : []);
    setOpenTaskId(target.taskId);
  }, [target]);
  // No project named and none kept: the first with open tasks, else the first.
  const shownProject = project ?? (projects.find((entry) => entry.open > 0) ?? projects[0])?.project;
  useEffect(() => {
    if (shownProject === undefined) return;
    try {
      globalThis.localStorage?.setItem(LAST_PROJECT_KEY, shownProject);
    } catch {
      // Not kept: the next opening picks a project itself.
    }
  }, [shownProject]);
  const [kept, setKept] = useRememberedBoardFilters(shownProject);
  // The server filters (a value no longer on the board filters nothing
  // there either), so that a closed column counts what they let through;
  // the board filters what it gives as well (a server from before them).
  const list = useTaskList(shownProject === undefined ? undefined : {
    project: shownProject, ...listFilterQuery(kept, chats), filterChoices: true, ...(query.trim() ? { query: query.trim() } : {}), doneLimit
  });
  const listed = useHeldValue(list.value, shownProject);
  const board = listed?.board;
  const filters = useMemo(() => board ? liveFilters(kept, board) : NO_FILTERS, [kept, board]);
  const tasks = useMemo(() => filteredBoardTasks(listed?.tasks ?? [], filters, chats), [listed?.tasks, filters, chats]);
  // Only the columns chosen.
  const shownBoard = useMemo(() => board && filters.columns.length ? { ...board, columns: board.columns.filter((column) => filters.columns.includes(column.id)) } : board,
    [board, filters.columns]);
  // The project's chats this computer lists, and any a task names: one
  // chat shown still offers the others.
  const chatOptions = useMemo(() => {
    const titles = new Map<string, string>();
    for (const summary of summaries.values()) {
      if (summary.kind === "chat" && !summary.archived && (summary.repoPath ?? "").trim() === shownProject) titles.set(summary.id, summary.title || "Untitled chat");
    }
    // As the server lists them, whatever the filters let through (a server from before: as its tasks name them).
    const named = listed?.chats ?? (listed?.tasks ?? []).flatMap((task) => task.conversationId ? [{ id: task.conversationId, title: task.chatTitle }] : []);
    for (const chat of named) if (!titles.has(chat.id)) titles.set(chat.id, summaries.get(chat.id)?.title ?? chat.title ?? "Untitled chat");
    for (const chat of chats) if (!titles.has(chat)) titles.set(chat, summaries.get(chat)?.title ?? "This chat");
    return [...titles].map(([value, label]) => ({ value, label }));
  }, [listed?.chats, listed?.tasks, summaries, chats, shownProject]);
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
  const projectOptions = useMemo(() => {
    const known = projects.map((entry) => ({ value: entry.project, label: taskProjectName(entry.project) }));
    if (shownProject !== undefined && !known.some((entry) => entry.value === shownProject)) known.unshift({ value: shownProject, label: taskProjectName(shownProject) });
    return known;
  }, [projects, shownProject]);
  return (
    <div className="app-shell-root tasks-board-root" data-platform={isMacPlatform() ? "mac" : undefined} data-testid="tasks-board">
      <header className="tasks-board-head" data-titlebar>
        <h1 className="tasks-board-title">Tasks</h1>
        {projectOptions.length > 0 && (
          <AppSelect variant="ghost" size="sm" value={shownProject ?? ""} options={projectOptions} placeholder="Project" ariaLabel="Project"
            testId="tasks-board-project" onValueChange={(value) => { setProject(value); setChats([]); setOpenTaskId(undefined); }} />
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
      {(notice || (list.error && (!board || !list.value))) && <p className="tasks-board-notice" role="alert">{notice ?? list.error}</p>}
      <div ref={mainRef} className={`tasks-board-main${drawerWidth.isResizing ? " resizing-thread" : ""}`}
        style={{ "--tasks-board-drawer-width": `${drawerWidth.width}px` } as CSSProperties}>
        {board
          ? <BoardColumns board={shownBoard ?? board} tasks={tasks} doneTotals={listed?.doneTotals ?? {}} live={live} chatTitle={chatTitle}
            openTaskId={openTaskId} onOpenTask={setOpenTaskId} onShowMore={() => setDoneLimit((limit) => limit + DONE_MORE)} />
          : shownProject === undefined && projects.length === 0 && !list.error
            ? <p className="tasks-board-empty">No projects yet. Tasks appear here once a chat gives one.</p>
            : null}
        {drawerShown && <SidePanelResizer onStartResize={drawerWidth.startResize} />}
        {openTaskId && board && (
          <BoardDrawer key={openTaskId} taskId={openTaskId} board={board} live={live} chatTitle={chatTitle}
            memberLive={(task, participantId) => boardLive(task.members?.find((member) => member.participantId === participantId)?.live,
              task.conversationId ? summaries.get(task.conversationId) : undefined)}
            starting={starting}
            onStart={(task) => void start(task)} onClose={() => setOpenTaskId(undefined)} />
        )}
      </div>
      {dialog === "settings" && board && <BoardSettingsDialog board={board} onClose={() => setDialog(undefined)} onSaved={list.reload} />}
      {dialog === "new" && board && (
        <NewTaskDialog board={board} onClose={() => setDialog(undefined)}
          onCreated={(task) => { setChats([]); setOpenTaskId(task.id); list.reload(); }} />
      )}
    </div>
  );
};
