import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from "react";
import {
  ChatCircleDotsIcon, ChatCircleIcon, CheckSquareIcon, CircleIcon, ListBulletsIcon, StackIcon, UserCircleDashedIcon, UsersIcon, WarningIcon
} from "@phosphor-icons/react";

import { usePopupsDeferred } from "@/components/ui/deferred-popups";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale } from "@/renderer/lib/i18n";
import { taskFieldChipText, taskNoteText, type TaskStatusView } from "../../../../shared/taskView";
import type { TaskLive, TaskSummary } from "../../../../shared/tasks";
import type { ConversationSummary } from "../../../../shared/types";
import { ChatProviderMark } from "../../chat/chat-member-mark";
import { sayTask } from "../task-status-parts";
import { boardName, PriorityIcon, TypeIcon } from "./board-icons";
import type { BoardCardData } from "./board-lanes";
import type { BoardView } from "./board-view";

/** A chat's member by its handle, which tasks keep in lowercase; none for one the chat no longer has. */
export function chatMember(chat: ConversationSummary | undefined, handle: string) {
  return chat?.chatParticipants?.find((member) => member.handle.toLowerCase() === handle.toLowerCase());
}

interface HintProps {
  label: string;
  className?: string;
  testId?: string;
  children: ReactNode;
}

/** A mark or a short value of a card, said in full in its tooltip. */
const Hint = ({ label, className, testId, children }: HintProps): JSX.Element => {
  const deferred = usePopupsDeferred();
  const mark = <span className={`tasks-board-hint${className ? ` ${className}` : ""}`} aria-label={label} data-testid={testId}>{children}</span>;
  if (deferred) return mark;
  return <Tooltip><TooltipTrigger asChild>{mark}</TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
};

const CardOwner = ({ task, chat }: { task: TaskSummary; chat?: ConversationSummary }): JSX.Element => {
  useLocale();
  const { assignee } = task;
  const member = assignee && chatMember(chat, assignee.handle);
  return (
    <span className="tasks-board-owner">
      {member && <ChatProviderMark member={{ kind: member.kind }} />}
      {assignee ? <span className="truncate">{member?.handle ?? assignee.handle}</span>
        : <Hint label={t("No assignee")}><UserCircleDashedIcon size={16} aria-hidden="true" /></Hint>}
      {task.members && task.members.length > 0 && (
        <Hint
          label={t(
            task.members.length === 1 ? "{count} member: {handles}" : "{count} members: {handles}",
            { count: task.members.length, handles: task.members.map((item) => `@${item.handle}`).join(", ") }
          )}
          testId="tasks-board-card-members"
        >
          <UsersIcon size={14} aria-hidden="true" />{task.members.length}
        </Hint>
      )}
    </span>
  );
};

const STATUS_MARKS: Record<TaskStatusView["tone"], ReactNode> = {
  run: <CircleIcon size={8} weight="fill" aria-hidden="true" />,
  wait: <ChatCircleDotsIcon size={14} weight="fill" aria-hidden="true" />,
  stopped: <WarningIcon size={14} aria-hidden="true" />,
  background: <StackIcon size={14} aria-hidden="true" />,
  quiet: null
};

/** How the task's agent is doing (a card's last line, the panel's agent
 *  box): the state in its colour, its step under it, why it stands there. */
export const BoardTaskStatus = ({ status, live, task, withoutNote }: { status: TaskStatusView; live?: TaskLive; task: TaskSummary; withoutNote?: boolean }): JSX.Element => {
  useLocale();
  const { tone, label, detail } = status;
  // At work, also while questions of the task still wait.
  const running = tone === "run" || status.working === true;
  const step = running ? live?.step ?? task.progress?.current : undefined;
  const background = running ? live?.backgroundTasks : undefined;
  const backgroundLabel = background
    ? t(background === 1 ? "{count} background task" : "{count} background tasks", { count: background })
    : undefined;
  const why = status.question ?? (task.columnNote && taskNoteText(task.columnNote, sayTask));
  const note = !withoutNote && why && why !== label && why !== detail ? why : undefined;
  return (
    <span className="tasks-board-status" data-tone={tone}>
      <span className="tasks-board-state-row">
        <span className="tasks-board-state">{STATUS_MARKS[tone]}{label}</span>
        {backgroundLabel ? (
          <Hint label={live?.backgroundLabels?.join(", ") || backgroundLabel}>
            <StackIcon size={14} aria-hidden="true" />{backgroundLabel}
          </Hint>
        ) : null}
        {tone !== "run" && detail && <span>{detail}</span>}
      </span>
      {note && <span>{note}</span>}
      {status.working && <span className="tasks-board-working">{STATUS_MARKS.run}{t("Running")}</span>}
      {step && <span className="tasks-board-step">{step}</span>}
    </span>
  );
};

/** A card says how its agent is doing only when there is something to say:
 *  it works, waits, stopped, is held by something, or left the chat. */
function saysStatus({ task, status, live }: BoardCardData): boolean {
  return status.tone !== "quiet" || Boolean(task.columnNote) || live?.state === "archived" || live?.state === "removed" || Boolean(live?.waitsFor?.length);
}

export interface BoardCardProps extends Omit<ComponentPropsWithoutRef<"button">, "children"> {
  card: BoardCardData;
  show: BoardView["show"];
}

/** A task's card: its priority and project against who does it, its title,
 *  its type and fields against its counts, then how its agent is doing. No
 *  comment count (the User, 2026-12-03). */
export const BoardCard = forwardRef<HTMLButtonElement, BoardCardProps>(function BoardCard({ card, show, ...rest }, ref) {
  useLocale();
  const { task, status, live, chat, priorityRank, fields, projectName } = card;
  const { labels } = task;
  const done = labels.columnKind === "done";
  const type = show.type ? labels.type : undefined;
  const shownFields = fields.filter((field) => task.fields[field.id] !== undefined);
  // Split among members: each one's plan is in the task.
  const plan = show.plan && !done && !task.members?.length ? task.progress : undefined;
  const checklist = show.checklist && !done ? task.checklistProgress : undefined;
  const chatTitle = show.chat ? chat?.title || task.chatTitle : undefined;
  return (
    <button ref={ref} type="button" className="tasks-board-card" data-testid="tasks-board-card" data-task-id={task.id}
      data-tone={status.tone} data-closed={done || undefined} {...rest}>
      <span className="tasks-board-line">
        {show.priority && labels.priority && <Hint label={boardName(labels.priority)}><PriorityIcon rank={priorityRank} red={labels.priorityRed} /></Hint>}
        {show.project && projectName && <span className="truncate" data-testid="tasks-board-card-project">{projectName}</span>}
        <CardOwner task={task} chat={chat} />
      </span>
      <span className="tasks-board-card-title">{task.title}</span>
      {(type || shownFields.length > 0 || plan || checklist || done) && (
        <span className="tasks-board-meta">
          {type && <span className="tasks-board-type"><TypeIcon name={type} /><span className="truncate">{boardName(type)}</span></span>}
          {shownFields.map((field) => {
            const text = taskFieldChipText(field, task.fields[field.id]!);
            return <Hint key={field.id} label={`${field.name}: ${text}`} className="tasks-board-field"><span className="truncate">{text}</span></Hint>;
          })}
          <span className="tasks-board-counts">
            {plan && <Hint label={t("Plan: {done} of {total} steps done", { done: plan.done, total: plan.total })}><ListBulletsIcon size={14} aria-hidden="true" />{plan.done}/{plan.total}</Hint>}
            {checklist && (
              <Hint label={t("Checklist: {done} of {total} items done", { done: checklist.done, total: checklist.total })} testId="tasks-board-card-checklist">
                <CheckSquareIcon size={14} aria-hidden="true" />{checklist.done}/{checklist.total}
              </Hint>
            )}
            {done && status.detail}
          </span>
        </span>
      )}
      {!done && saysStatus(card) && <BoardTaskStatus status={status} live={live} task={task} />}
      {chatTitle && <span className="tasks-board-card-chat"><ChatCircleIcon size={14} aria-hidden="true" /><span className="truncate">{chatTitle}</span></span>}
    </button>
  );
});
