import { useEffect, useMemo, useState } from "react";
import { MagnifyingGlassIcon, PlusIcon, SlidersHorizontalIcon, XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isMacPlatform } from "../../../lib/platform";
import { TASK_DONE_SHOWN, taskProjectName, type TaskRecord, type TaskSummary } from "../../../../shared/tasks";
import { AppSelect, IconButton } from "../../primitives";
import { useTaskList } from "../use-tasks";
import { BoardColumns } from "./board-columns";
import { BoardDrawer } from "./board-drawer";
import { BoardSettingsDialog } from "./board-settings";
import { NewTaskDialog } from "./new-task-dialog";
import { startTask } from "./start-task";
import { boardTaskLive, useBoardTarget, useChatSummaries, useFilteredTasks, useTaskProjects } from "./use-board";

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
 *  chat, type and priority filters and search, a task opened in a drawer,
 *  the board's settings and New task. */
export const TasksBoardApp = (): JSX.Element => {
  const target = useBoardTarget();
  const projects = useTaskProjects();
  const summaries = useChatSummaries();
  const [project, setProject] = useState<string | undefined>(target.project ?? lastProject());
  const [chat, setChat] = useState(target.chat ?? "");
  const [type, setType] = useState("");
  const [priority, setPriority] = useState("");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [doneLimit, setDoneLimit] = useState(TASK_DONE_SHOWN);
  const [openTaskId, setOpenTaskId] = useState(target.taskId);
  const [dialog, setDialog] = useState<"settings" | "new">();
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState<string>();
  // Opened again from a chat: its place replaces the filters.
  useEffect(() => {
    if (target.nonce === 0) return;
    if (target.project !== undefined) setProject(target.project);
    setChat(target.chat ?? "");
    setType("");
    setPriority("");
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
  const list = useTaskList(shownProject === undefined ? undefined : {
    project: shownProject, ...(chat ? { chat } : {}), ...(query.trim() ? { query: query.trim() } : {}), doneLimit
  });
  const board = list.value?.board;
  const tasks = useFilteredTasks(list.value?.tasks, { type, priority });
  const chatOptions = useMemo(() => {
    const titles = new Map<string, string>();
    for (const task of list.value?.tasks ?? []) {
      if (task.conversationId) titles.set(task.conversationId, summaries.get(task.conversationId)?.title ?? task.chatTitle ?? "Untitled chat");
    }
    if (chat && !titles.has(chat)) titles.set(chat, summaries.get(chat)?.title ?? "This chat");
    return [{ value: "", label: "All" }, ...[...titles].map(([value, label]) => ({ value, label }))];
  }, [list.value?.tasks, summaries, chat]);
  const chatTitle = (task: TaskSummary): string | undefined =>
    task.conversationId ? summaries.get(task.conversationId)?.title ?? task.chatTitle : undefined;
  const live = (task: TaskSummary) => boardTaskLive(task, task.conversationId ? summaries.get(task.conversationId) : undefined);
  const openTask = list.value?.tasks.find((task) => task.id === openTaskId);
  const start = async (task: TaskRecord): Promise<void> => {
    setStarting(true);
    const failed = await startTask(task);
    setStarting(false);
    setNotice(failed);
    list.reload();
  };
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
            testId="tasks-board-project" onValueChange={(value) => { setProject(value); setChat(""); setOpenTaskId(undefined); }} />
        )}
        <span className="grow" />
        {/* A board filtered to a chat says so in a chip; × shows every chat again (mockup v5, 04). */}
        {chat
          ? (
            <span className="tasks-board-filter-chip" data-testid="tasks-board-chat-chip">
              <span className="tasks-board-filter-chip-label">Chat: {chatOptions.find((option) => option.value === chat)?.label ?? "This chat"}</span>
              <button type="button" className="tasks-board-filter-chip-clear" aria-label="Show all chats" title="Show all chats"
                onClick={() => setChat("")} data-testid="tasks-board-chat-clear">
                <XIcon size={12} aria-hidden="true" />
              </button>
            </span>
          )
          : <AppSelect variant="ghost" size="sm" value={chat} options={chatOptions} placeholder="Chat" ariaLabel="Chat" prefix="Chat:"
            testId="tasks-board-chat" onValueChange={setChat} />}
        <AppSelect variant="ghost" size="sm" value={type} placeholder="Type" ariaLabel="Type" prefix="Type:" testId="tasks-board-type"
          options={[{ value: "", label: "All" }, ...(board?.types ?? []).map((entry) => ({ value: entry.id, label: entry.name }))]} onValueChange={setType} />
        <AppSelect variant="ghost" size="sm" value={priority} placeholder="Priority" ariaLabel="Priority" prefix="Priority:" testId="tasks-board-priority"
          options={[{ value: "", label: "All" }, ...(board?.priorities ?? []).map((entry) => ({ value: entry.id, label: entry.name }))]} onValueChange={setPriority} />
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
      {(notice || (list.error && !board)) && <p className="tasks-board-notice" role="alert">{notice ?? list.error}</p>}
      <div className="tasks-board-main">
        {board
          ? <BoardColumns board={board} tasks={tasks} doneTotals={list.value?.doneTotals ?? {}} live={live} chatTitle={chatTitle}
            openTaskId={openTaskId} onOpenTask={setOpenTaskId} onShowMore={() => setDoneLimit((limit) => limit + DONE_MORE)} />
          : shownProject === undefined && projects.length === 0 && !list.error
            ? <p className="tasks-board-empty">No projects yet. Tasks appear here once a chat gives one.</p>
            : null}
        {openTaskId && board && (
          <BoardDrawer key={openTaskId} taskId={openTaskId} board={board} live={openTask ? live(openTask) : undefined}
            chatTitle={openTask ? chatTitle(openTask) : undefined} starting={starting}
            onStart={(task) => void start(task)} onClose={() => setOpenTaskId(undefined)} />
        )}
      </div>
      {dialog === "settings" && board && <BoardSettingsDialog board={board} onClose={() => setDialog(undefined)} onSaved={list.reload} />}
      {dialog === "new" && board && (
        <NewTaskDialog board={board} onClose={() => setDialog(undefined)}
          onCreated={(task) => { setChat(""); setOpenTaskId(task.id); list.reload(); }} />
      )}
    </div>
  );
};
