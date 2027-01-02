import { ArrowUpRightIcon, PlayIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, tc, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { TaskChatTarget, TaskLive, TaskRecord } from "../../../../shared/tasks";
import { leadWaits, type TaskStatusView } from "../../../../shared/taskView";
import type { ConversationSummary } from "../../../../shared/types";
import { ChatProviderMark } from "../../chat/chat-member-mark";
import { IconButton, type AppSelectOption } from "../../primitives";
import { TaskAnsweredCards } from "../task-answered-cards";
import { TaskSelect, type TaskUpdate } from "../task-fields";
import { TaskMemberRows } from "../task-members";
import type { PapersNow } from "../task-papers";
import { sayTask } from "../task-status-parts";
import { boardProjectLabel } from "./board-projects";
import { BoardTaskStatus, chatMember } from "./board-card";
import { BoardTaskCards, useTaskChat } from "./board-task-cards";
import type { TaskStart } from "./start-task";
import { boardLive } from "./use-board";

export interface TaskStartControls extends TaskStart {
  press: () => void;
}

export interface BoardTaskAgentProps {
  task: TaskRecord;
  chat: ConversationSummary | undefined;
  live: TaskLive | undefined;
  status: TaskStatusView;
  update: TaskUpdate;
  onOpenInChat: (at: Omit<TaskChatTarget, "conversationId">) => void;
  start: TaskStartControls;
  papersNow: PapersNow;
}

/** Who does the task and how it goes, in one box: Start while nobody can (no
 *  chat, or one in the archive), its assignee, its state and why, and what
 *  it waits for the User's answer on; of a split task, who leads it and then
 *  each member with what holds that very one (the User, 2027-01-02). */
export const BoardTaskAgent = ({ task, chat, live, status: taskState, update, onOpenInChat, start, papersNow }: BoardTaskAgentProps): JSX.Element => {
  useLocale();
  const { conversationId, assignee } = task;
  const toStart = !conversationId || chat?.archived || live?.state === "archived";
  // A split task's assignee is its chat's main session, never picked (the User, 2026-12-03).
  const split = task.members?.length ? task.members : undefined;
  // What its members' rows do not say: what holds its lead, else how the task stands when nobody works on it.
  const status = !split ? taskState : leadWaits(task, sayTask) ?? (taskState.tone === "wait" || taskState.tone === "run" || task.cards?.length ? undefined : taskState);
  const taskChat = useTaskChat(taskState.tone === "wait" || split?.some((member) => member.live?.state === "waiting") ? conversationId : undefined);
  const cardsOf = (participantId: string, isHeld: boolean): JSX.Element | undefined => conversationId
    ? <BoardTaskCards task={task} participantId={participantId} isHeld={isHeld} chat={taskChat} papersNow={papersNow} onOpenInChat={onOpenInChat} /> : undefined;
  const members = split || toStart ? [] : chat?.chatParticipants ?? [];
  const mark = (handle: string): JSX.Element | undefined => {
    const kind = chatMember(chat, handle)?.kind;
    return kind && <ChatProviderMark member={{ kind }} />;
  };
  const own = assignee && chatMember(chat, assignee.handle);
  const name = own?.handle ?? assignee?.handle ?? "";
  // One no longer in the chat stays named.
  const handles = [...members.map((member) => member.handle), ...(assignee && !own ? [name] : [])];
  const options: AppSelectOption[] = [...handles.map((handle) => ({ value: handle, label: handle, icon: mark(handle) })), { value: "", label: t("Not assigned") }];
  const openSession = assignee && conversationId ? () => onOpenInChat({ participantId: assignee.participantId }) : undefined;
  return (
    <section className="tasks-board-agent" data-tone={status?.tone} data-split={split ? true : undefined} aria-label={t("Assignee")}>
      {toStart && (
        <div className="tasks-board-start">
          <Button size="sm" onClick={start.press} disabled={start.running} data-testid="tasks-board-start"><PlayIcon weight="fill" aria-hidden="true" />{tc("task", "Start")}</Button>
          <p>{t("Opens a new chat in {project}; its main session takes the task and picks who does it.", { project: boardProjectLabel(task.project) })}</p>
        </div>
      )}
      {/* Its chat may be made and only its first message lost: Start is gone then, why it failed is not. */}
      {start.failed && taskState.tone === "quiet" && <p className="task-error" role="alert">{tMessage(start.failed)}</p>}
      <div className="tasks-board-agent-row">
        <span className="tasks-board-agent-name" data-testid="task-assignee">
          {members.length > 0 ? (
            <TaskSelect value={name} options={options} placeholder={t("Not assigned")} ariaLabel={t("Assignee")} testId="task-assignee-picker"
              className="-ml-1.5 max-w-none font-medium text-ui-text"
              onChange={(handle) => update({ assignee: handle || null })} />
          ) : assignee ? <>{split && <span className="task-muted shrink-0">{t("Led by")}</span>}{mark(name)}{openSession
            ? <button type="button" className="task-member-handle min-w-0 shrink truncate" onClick={openSession} data-testid="task-assignee-handle">{name}</button>
            : <span className="truncate">{name}</span>}</>
            : <span className="task-muted">{t("Not assigned yet")}</span>}
        </span>
        {/* Its cards, below, say what it waits for. */}
        {status && (assignee || task.columnNote) && <BoardTaskStatus status={status} live={live} task={task} withoutNote={Boolean(task.cards?.length)} />}
        {openSession && (
          <IconButton icon={ArrowUpRightIcon} size="xs" label={t("Open @{name}'s session", { name })} tooltip={t("Open @{name}'s session", { name })}
            className="tasks-board-agent-open" onClick={openSession} data-testid="task-open-session" />
        )}
      </div>
      {status?.tone === "stopped" && !live?.backgroundLabels?.length && <p>{t("Its background tasks ended with its process before they finished.")}</p>}
      {(status?.tone === "stopped" || status?.tone === "background") && live?.backgroundLabels?.length ? (
        <ul className="task-stoppedbox-list">{live.backgroundLabels.map((label, index) => <li key={index}>{label}</li>)}</ul>
      ) : null}
      {status?.tone === "wait" && assignee && cardsOf(assignee.participantId, true)}
      <TaskAnsweredCards cards={task.cards} />
      {split && (
        <TaskMemberRows members={split} cards={task.cards} liveOf={(id) => boardLive(split.find((member) => member.participantId === id)?.live, chat)}
          kindOf={(id) => chatMember(chat, split.find((member) => member.participantId === id)?.handle ?? "")?.kind}
          onOpenMember={conversationId ? (participantId) => onOpenInChat({ participantId }) : undefined} held={cardsOf} />
      )}
    </section>
  );
};
