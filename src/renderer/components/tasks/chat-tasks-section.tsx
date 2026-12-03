import { useState } from "react";
import { ArrowUpRightIcon, CaretRightIcon, KanbanIcon } from "@phosphor-icons/react";

import { memberLiveKey } from "../../../shared/taskLive";
import { chatTaskGroups, commentsLabel, taskDayLabel, taskMemberStatus, taskMembersLabel, taskStatus, type TaskStatusView } from "../../../shared/taskView";
import type { TaskBoard, TaskLive, TaskSummary } from "../../../shared/tasks";
import type { ChatProviderKind } from "../../../shared/types";
import { ChatProviderMark, ChatProviderMarkSlot } from "../chat/chat-member-mark";
import { IconButton } from "../primitives";
import { joined, taskStatusParts } from "./task-status-parts";

export interface ChatTasksSectionProps {
  tasks: readonly TaskSummary[];
  board: TaskBoard;
  /** Closed tasks of the chat in all (the list gives the newest few). */
  closedTotal: number;
  /** By task id, and a split task's members' by memberLiveKey. */
  lives: ReadonlyMap<string, TaskLive>;
  /** The open task (pressed). */
  openTaskId?: string;
  onOpenTask: (taskId: string) => void;
  /** The board, filtered to this chat. */
  onOpenBoard?: () => void;
  /** A member's provider (a split task's member rows). */
  memberKind?: (participantId: string) => ChatProviderKind | undefined;
  /** Opens a member's session. */
  onOpenMember?: (participantId: string) => void;
  /** Folded by the User, remembered per chat (side-panel-folds). */
  fold?: { open: boolean; toggle: () => void };
}

/** The chat's tasks on top of its side panel (mockup v5, the User's concept
 *  2026-12-01; v7, 14): each on two lines, its title and assignee, then its
 *  type, a red priority, its status in words and its plan's progress, a
 *  split task's members under it; how many wait for her answer; the closed
 *  ones folded under "Closed". The section folds like the others; a grey
 *  board icon opens the board (the User, 2026-12-03, variant A). */
export const ChatTasksSection = (props: ChatTasksSectionProps): JSX.Element => {
  const [closedOpen, setClosedOpen] = useState(false);
  const now = Date.now();
  const statusOf = (task: TaskSummary): TaskStatusView => taskStatus(task, props.lives.get(task.id), now, "panel");
  const { open, closed } = chatTaskGroups(props.tasks, props.board, (task) => statusOf(task).tone);
  const waiting = open.filter((task) => statusOf(task).tone === "wait").length;
  const shown = props.fold?.open ?? true;
  return (
    <div className="chat-side-section chat-tasks" data-testid="chat-tasks">
      <div className="chat-tasks-head">
        {props.fold
          ? (
            <button type="button" className="chat-tasks-fold" aria-expanded={shown} onClick={props.fold.toggle} data-testid="chat-tasks-fold">
              <CaretRightIcon className="chat-tasks-fold-caret" size={12} aria-hidden="true" />
              <span>Tasks</span>
              {!shown && <span className="chat-tasks-fold-count">{open.length}</span>}
            </button>
          )
          : <h3 className="chat-side-heading">Tasks</h3>}
        {waiting > 0 && <span className="chat-tasks-waits" data-testid="chat-tasks-waits">{waiting} {waiting === 1 ? "waits" : "wait"} for you</span>}
        <span className="grow" />
        {props.onOpenBoard && (
          <IconButton icon={KanbanIcon} size="xs" label="Open board" tooltip="Open board" className="chat-tasks-board" onClick={props.onOpenBoard}
            data-testid="chat-tasks-open-board" />
        )}
      </div>
      {shown && (
        <>
          <ul className="chat-tasks-list">
            {open.map((task) => (
              <ChatTaskRow key={task.id} task={task} status={statusOf(task)} pressed={task.id === props.openTaskId} onOpen={() => props.onOpenTask(task.id)}>
                {task.members?.length ? (
                  <ChatTaskMembers task={task} lives={props.lives} now={now} kindOf={props.memberKind} onOpenMember={props.onOpenMember} />
                ) : null}
              </ChatTaskRow>
            ))}
          </ul>
          {props.closedTotal > 0 && (
            <div className="chat-tasks-closed" data-testid="chat-tasks-closed">
              <button type="button" className="chat-tasks-fold" aria-expanded={closedOpen} onClick={() => setClosedOpen((value) => !value)}>
                <CaretRightIcon className="chat-tasks-fold-caret" size={12} aria-hidden="true" />
                <span>Closed</span>
                <span className="chat-tasks-fold-count">{props.closedTotal}</span>
              </button>
              {closedOpen && (
                <ul className="chat-tasks-list">
                  {closed.map((task) => (
                    <li key={task.id}>
                      <button type="button" className="chat-task-row is-closed" aria-pressed={task.id === props.openTaskId} onClick={() => props.onOpenTask(task.id)}>
                        <span className="chat-task-title">
                          {task.labels.type && <span className="chat-task-type">{task.labels.type}</span>}
                          {task.title}
                        </span>
                        <span className="chat-task-aside">{taskDayLabel(task.columnAt, now)}</span>
                      </button>
                    </li>
                  ))}
                  {props.closedTotal > closed.length && props.onOpenBoard && (
                    <li>
                      <button type="button" className="message-link chat-tasks-more" onClick={props.onOpenBoard}>All {props.closedTotal} on the board</button>
                    </li>
                  )}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};

/** One task: "Title  handle" over "Type · Priority · Column · Running · 2/6 · step"
 *  ("3 members" for a split task, its members under it). */
const ChatTaskRow = (props: { task: TaskSummary; status: TaskStatusView; pressed: boolean; onOpen: () => void; children?: JSX.Element | null }): JSX.Element => {
  const { task, status } = props;
  const progress = task.members?.length ? taskMembersLabel(task.members.length)
    : task.progress && status.tone !== "wait" ? `${task.progress.done}/${task.progress.total}` : undefined;
  const parts: JSX.Element[] = [];
  if (task.labels.type) parts.push(<span key="type">{task.labels.type}</span>);
  if (task.labels.priority && task.labels.priorityRed) parts.push(<span key="priority" className="is-red">{task.labels.priority}</span>);
  // A split task's line is its column: each member's row says its own state (mockup v7, 16).
  parts.push(...taskStatusParts(task.members?.length ? { tone: "quiet", label: status.label } : status));
  if (progress) parts.push(<span key="progress" className="tabular-nums">{progress}</span>);
  if (task.commentCount) parts.push(<span key="comments" className="tabular-nums">{commentsLabel(task.commentCount)}</span>);
  if (status.detail && !task.members?.length) parts.push(<span key="detail" className="chat-task-detail">{status.detail}</span>);
  return (
    <li>
      <button type="button" className="chat-task-row" aria-pressed={props.pressed} onClick={props.onOpen} data-testid="chat-task-row" data-task-id={task.id}>
        <span className="chat-task-top">
          <span className="chat-task-title">{task.title}</span>
          {task.assignee && <span className="chat-task-aside">{task.assignee.handle}</span>}
        </span>
        <span className="chat-task-meta">{joined(parts)}</span>
      </button>
      {props.children}
    </li>
  );
};

/** A split task's members under its row (mockup v7, 14): mark and status
 *  dot, handle, how its part stands, its plan's count and step. A click
 *  opens the member's session; the arrow shows on hover. */
const ChatTaskMembers = (props: {
  task: TaskSummary;
  lives: ReadonlyMap<string, TaskLive>;
  now: number;
  kindOf?: (participantId: string) => ChatProviderKind | undefined;
  onOpenMember?: (participantId: string) => void;
}): JSX.Element => (
  <ul className="chat-task-members" data-testid="chat-task-members">
    {(props.task.members ?? []).map((member) => {
      const live = props.lives.get(memberLiveKey(props.task.id, member.participantId));
      const status = taskMemberStatus(member, live, props.now);
      const kind = props.kindOf?.(member.participantId);
      const parts = taskStatusParts(status);
      if (member.progress && status.tone !== "wait") parts.push(<span key="progress" className="tabular-nums">{member.progress.done}/{member.progress.total}</span>);
      if (status.detail) parts.push(<span key="detail" className="chat-task-detail">{status.detail}</span>);
      const content = (
        <>
          <span className="chat-agent-glyph">
            {kind ? <ChatProviderMark member={{ kind }} /> : <ChatProviderMarkSlot />}
            {(live?.state === "running" || live?.state === "waiting") && <span className={`chat-agent-dot is-${live.state}`} aria-hidden="true" />}
          </span>
          <span className="chat-task-member-handle">{member.handle}</span>
          <span className="chat-task-meta">{joined(parts)}</span>
        </>
      );
      return (
        <li key={member.participantId}>
          {props.onOpenMember
            ? (
              <button type="button" className="chat-task-member" onClick={() => props.onOpenMember!(member.participantId)}
                data-testid="chat-task-member" data-participant-id={member.participantId}>
                {content}
                <ArrowUpRightIcon className="chat-task-member-open" size={11} aria-hidden="true" />
              </button>
            )
            : <div className="chat-task-member" data-testid="chat-task-member" data-participant-id={member.participantId}>{content}</div>}
        </li>
      );
    })}
  </ul>
);
