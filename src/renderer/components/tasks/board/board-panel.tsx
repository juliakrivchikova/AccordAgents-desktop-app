import { useMemo, useState } from "react";
import { ArrowUpRightIcon, CaretDownIcon, CaretUpIcon, ChatCircleIcon, FolderSimpleIcon, XIcon } from "@phosphor-icons/react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useDelayedFlag } from "@/components/ui/delayed";
import { LoadingBar } from "@/components/ui/loading-bar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { taskStatus } from "../../../../shared/taskView";
import type { TaskBoard, TaskChatTarget, TaskRecord } from "../../../../shared/tasks";
import type { ConversationSummary } from "../../../../shared/types";
import { useWindowSettings } from "../../../app/use-window-settings";
import { PaperLinks } from "../../artifacts/open-paper";
import { ListedChatsContext, OpenChatContext } from "../../chat/listed-chats-context";
import { endSpeaking } from "../../chat/speaking-field";
import { AttachmentPanelContext } from "../../files/file-panel-context";
import { IconButton } from "../../primitives";
import { openTaskChat } from "../open-task-chat";
import { TaskChecklist } from "../task-checklist";
import { TaskComments, TaskSubscribers } from "../task-comments";
import { TaskFieldRow, TaskSelect, taskColumnOptions, type TaskUpdate } from "../task-fields";
import { TaskPapers, usePapersNow } from "../task-papers";
import { TaskHistoryList, TaskLinks, TaskPlan } from "../task-sections";
import { sayTask } from "../task-status-parts";
import { TaskTextLinks } from "../task-text-links";
import { useTaskRecord, type TaskRecordState } from "../use-tasks";
import { boardProjectLabel } from "./board-projects";
import { ColumnIcon, priorityOptions, typeOptions } from "./board-icons";
import { BoardTaskAgent, type TaskStartControls } from "./board-task-agent";
import { BoardTaskNotes, BoardTaskTitle } from "./board-task-text";
import { boardTaskLive, CHATS_NOT_READ, useHeldValue } from "./use-board";
import type { BoardData } from "./use-board-data";

export interface BoardPanelProps {
  taskId: string;
  board: Pick<BoardData, "joined" | "lanes" | "summaries" | "openTask" | "reload" | "startOf" | "start">;
  onClose: () => void;
}

/** A task opened on the board, beside its columns: its chat and the tasks
 *  next to it on the board, then the task itself. The next one read keeps
 *  the last on screen, out of reach. */
export const BoardPanel = ({ taskId, board, onClose }: BoardPanelProps): JSX.Element => {
  useLocale();
  const record = useTaskRecord(taskId);
  const defaultFileOpenAction = useWindowSettings()?.repoFileOpenAction;
  const attachments = useMemo(() => ({ defaultFileOpenAction }), [defaultFileOpenAction]);
  const task = useHeldValue(record.value, "panel");
  const own = task && board.joined?.boards.get(task.project);
  const pending = task?.id !== taskId;
  const dimmed = useDelayedFlag(pending);
  // Its text names chats and members by the chat list: drawn with it, or the names would turn into chips under her eyes.
  const chatsRead = board.summaries !== CHATS_NOT_READ;
  // The last task's, out of reach, only until this one is read.
  const shown = !chatsRead || (pending && record.error) ? undefined : task;
  const conversationId = shown?.conversationId;
  const chat = conversationId ? board.summaries.get(conversationId) : undefined;
  const ids = board.lanes.flatMap((lane) => lane.cards.map((card) => card.task.id));
  const index = ids.indexOf(taskId);
  const openInChat = (at?: Omit<TaskChatTarget, "conversationId">): void => {
    if (conversationId) void openTaskChat({ conversationId, ...at });
  };
  return (
    <aside className="tasks-board-drawer" aria-label={t("Task")} data-testid="tasks-board-drawer">
      <header className="tasks-board-drawer-head">
        {conversationId ? (
          <Button size="sm" variant="ghost" className="min-w-0 shrink px-2 text-ui-text-2" aria-description={t("Open in chat")} onClick={() => openInChat()}
            data-testid="tasks-board-open-in-chat" {...(pending ? { inert: "" } : {})}>
            <ChatCircleIcon aria-hidden="true" /><span className="truncate">{chat?.title || shown?.chatTitle || t("Open in chat")}</span><ArrowUpRightIcon aria-hidden="true" />
          </Button>
        ) : shown && <span className="tasks-board-drawer-project"><FolderSimpleIcon size={14} aria-hidden="true" /><span className="truncate">{boardProjectLabel(shown.project)}</span></span>}
        <span className="grow" />
        <IconButton icon={CaretUpIcon} label={t("Previous task")} tooltip={t("Previous task")} disabled={index <= 0} onClick={() => board.openTask(ids[index - 1]!)} />
        <IconButton icon={CaretDownIcon} label={t("Next task")} tooltip={t("Next task")} disabled={index < 0 || index === ids.length - 1} onClick={() => board.openTask(ids[index + 1]!)} />
        <IconButton icon={XIcon} label={t("Close")} tooltip={t("Close (Esc)")} onClick={onClose} />
      </header>
      {record.error && <p className="task-error tasks-board-drawer-error" role="alert">{tMessage(record.error)}</p>}
      {(pending || !chatsRead) && !record.error && <LoadingBar label={t("Loading task")} />}
      {shown && own && (
        <div key={shown.id} className="tasks-board-drawer-body" aria-busy={dimmed || undefined} data-testid="task-view" data-task-id={shown.id} {...(pending ? { inert: "" } : {})}>
          <PaperLinks><ListedChatsContext.Provider value={board.summaries}><OpenChatContext.Provider value={openChat}><AttachmentPanelContext.Provider value={attachments}>
            <BoardTask task={shown} board={own} chat={chat} update={record.update} rewrite={record.rewrite} openInChat={openInChat}
              start={{ ...board.startOf(shown), press: () => void board.start(shown).then(record.reload) }}
              reload={() => { record.reload(); board.reload(); }} />
          </AttachmentPanelContext.Provider></OpenChatContext.Provider></ListedChatsContext.Provider></PaperLinks>
        </div>
      )}
    </aside>
  );
};

const openChat = (conversationId: string): void => void openTaskChat({ conversationId });

/** The task's column, priority and type under its title. */
const PICKER = "h-7 border-ui-border";
/** All five fit in the narrowest panel. */
const TAB = "@max-[360px]/details:px-1 @max-[360px]/details:text-ui-12 @max-[320px]/details:px-0.5";

interface BoardTaskProps {
  task: TaskRecord;
  /** Its own project's board. */
  board: TaskBoard;
  chat: ConversationSummary | undefined;
  /** Sends a change; resolves with why it was refused, if it was. */
  update: TaskUpdate;
  rewrite: TaskRecordState["rewrite"];
  openInChat: (at?: Omit<TaskChatTarget, "conversationId">) => void;
  start: TaskStartControls;
  reload: () => void;
}

const BoardTask = ({ task, board, chat, update, rewrite, openInChat, start, reload }: BoardTaskProps): JSX.Element => {
  useLocale();
  // Where nothing else can say why a change was refused.
  const change: TaskUpdate = async (delta) => {
    const refused = await update(delta);
    if (refused) toast.error(tMessage(refused));
    return refused;
  };
  const live = boardTaskLive(task, chat);
  const status = taskStatus(task, live, Date.now(), "board", sayTask);
  const notStarted = task.labels.columnKind === "backlog" && !task.assignee;
  const papersNow = usePapersNow(task.papers);
  const paperCount = task.papers?.length ?? 0;
  // Above the plan (the User, 2026-12-03), but an empty one, or one of a task
  // not started, after what the task is. It keeps its place while the task is
  // open; a server from before checklists gives none.
  const [checklistFirst] = useState(() => !notStarted && Boolean(task.checklist?.length));
  const checklist = task.checklist && <TaskChecklist items={task.checklist} update={change} />;
  return (
    <>
      <BoardTaskTitle task={task} rewrite={rewrite} />
      <div className="tasks-board-pickers">
        <TaskSelect value={task.column} options={taskColumnOptions(task, board, (column) => <ColumnIcon kind={column.kind} />)} placeholder={t("Column")} ariaLabel={t("Column")}
          testId="task-column" className={PICKER} onChange={(column) => change({ column })} />
        <TaskSelect value={task.priority ?? ""} options={[...priorityOptions(board), { value: "", label: t("No priority") }]} placeholder={t("Priority")} ariaLabel={t("Priority")}
          testId="task-priority" className={task.labels.priorityRed ? `${PICKER} text-ui-danger` : PICKER} onChange={(priority) => change({ priority: priority || null })} />
        {board.types.length > 0 && (
          <TaskSelect value={task.type ?? ""} options={typeOptions(board)} placeholder={t("Type")} ariaLabel={t("Type")} testId="task-type" className={PICKER} onChange={(type) => change({ type })} />
        )}
      </div>
      <BoardTaskAgent task={task} chat={chat} live={live} status={status} update={change} onOpenInChat={openInChat} start={start} papersNow={papersNow} />
      <TaskTextLinks conversationId={task.conversationId}>
        {/* Behind another tab nobody sees the microphone is on: what she has said stays in its field. */}
        <Tabs defaultValue="overview" className="@container/details min-w-0 gap-4" onValueChange={() => void endSpeaking()}>
          <div className="tasks-board-tabs-head">
            <TabsList variant="line" aria-label={t("Task details")} className="@max-[400px]/details:gap-0 @max-[400px]/details:px-0">
              <TabsTrigger className={TAB} value="overview">{t("Overview")}</TabsTrigger>
              {/* Without a chat there is none to attach. */}
              {(paperCount > 0 || task.conversationId) && <TabsTrigger className={TAB} value="papers">{t("Papers")}{paperCount > 0 && <span className="tasks-board-count">{paperCount}</span>}</TabsTrigger>}
              <TabsTrigger className={TAB} value="properties">{t("Properties")}</TabsTrigger>
              <TabsTrigger className={TAB} value="comments">{t("Comments")}{(task.commentCount ?? 0) > 0 && <span className="tasks-board-count">{task.commentCount}</span>}</TabsTrigger>
              <TabsTrigger className={TAB} value="history">{t("History")}</TabsTrigger>
            </TabsList>
          </div>
          {/* The tabs with something to write in stay while another is open: it is not lost. */}
          <TabsContent value="overview" forceMount className="tasks-board-tab">
            {checklistFirst && checklist}
            {!task.members?.length && task.plan && task.plan.length > 0 && <TaskPlan plan={task.plan} />}
            <BoardTaskNotes task={task} rewrite={rewrite} />
            {!checklistFirst && checklist}
            <TaskLinks links={task.links} onAdd={(link) => update({ addLinks: [link] })}
              onRemove={(index) => change({ links: task.links.filter((_, at) => at !== index), baseVersion: task.version })} />
          </TabsContent>
          <TabsContent value="papers" className="tasks-board-tab"><TaskPapers task={task} now={papersNow} onPapers={(delta) => void change(delta)} /></TabsContent>
          <TabsContent value="properties" forceMount className="tasks-board-tab">
            <dl className="task-fields">
              <dt>{t("Project")}</dt><dd className="tasks-board-project-value">{boardProjectLabel(task.project)}</dd>
              {board.fields.map((field) => <TaskFieldRow key={field.id} field={field} value={task.fields[field.id]} update={change} />)}
            </dl>
            <TaskSubscribers task={task} onChanged={reload} />
          </TabsContent>
          <TabsContent value="comments" forceMount className="tasks-board-tab"><TaskComments task={task} onChanged={reload} untitled /></TabsContent>
          <TabsContent value="history" className="tasks-board-tab"><TaskHistoryList history={task.history} /></TabsContent>
        </Tabs>
      </TaskTextLinks>
    </>
  );
};
