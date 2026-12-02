import { useState } from "react";
import { ArrowUpRightIcon, CaretRightIcon } from "@phosphor-icons/react";

import { chatTaskGroups, commentsLabel, taskDayLabel, taskStatus, type TaskStatusView } from "../../../shared/taskView";
import type { TaskBoard, TaskLive, TaskSummary } from "../../../shared/tasks";

export interface ChatTasksSectionProps {
  tasks: readonly TaskSummary[];
  board: TaskBoard;
  /** Closed tasks of the chat in all (the list gives the newest few). */
  closedTotal: number;
  lives: ReadonlyMap<string, TaskLive>;
  /** The open task (pressed). */
  openTaskId?: string;
  onOpenTask: (taskId: string) => void;
  /** The board, filtered to this chat. */
  onOpenBoard?: () => void;
}

/** The chat's tasks on top of its side panel (mockup v5, the User's concept
 *  2026-12-01): each on two lines, its title and assignee, then its type,
 *  a red priority, its status in words and its plan's progress; how many
 *  wait for her answer; the closed ones folded under "Closed". */
export const ChatTasksSection = (props: ChatTasksSectionProps): JSX.Element => {
  const [closedOpen, setClosedOpen] = useState(false);
  const now = Date.now();
  const statusOf = (task: TaskSummary): TaskStatusView => taskStatus(task, props.lives.get(task.id), now, "panel");
  const { open, closed } = chatTaskGroups(props.tasks, props.board, (task) => statusOf(task).tone);
  const waiting = open.filter((task) => statusOf(task).tone === "wait").length;
  return (
    <div className="chat-side-section chat-tasks" data-testid="chat-tasks">
      <div className="chat-tasks-head">
        <h3 className="chat-side-heading">Tasks</h3>
        {waiting > 0 && <span className="chat-tasks-waits" data-testid="chat-tasks-waits">{waiting} {waiting === 1 ? "waits" : "wait"} for you</span>}
        <span className="grow" />
        {props.onOpenBoard && (
          <button type="button" className="message-link chat-tasks-board-link" onClick={props.onOpenBoard} data-testid="chat-tasks-open-board">
            Open board<ArrowUpRightIcon size={11} aria-hidden="true" />
          </button>
        )}
      </div>
      <ul className="chat-tasks-list">
        {open.map((task) => (
          <ChatTaskRow key={task.id} task={task} status={statusOf(task)} pressed={task.id === props.openTaskId} onOpen={() => props.onOpenTask(task.id)} />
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
    </div>
  );
};

/** One task: "Title  handle" over "Type · Priority · Status · 2/6 · step". */
const ChatTaskRow = (props: { task: TaskSummary; status: TaskStatusView; pressed: boolean; onOpen: () => void }): JSX.Element => {
  const { task, status } = props;
  const progress = task.progress && status.tone !== "wait" ? `${task.progress.done}/${task.progress.total}` : undefined;
  const parts: JSX.Element[] = [];
  if (task.labels.type) parts.push(<span key="type">{task.labels.type}</span>);
  if (task.labels.priority && task.labels.priorityRed) parts.push(<span key="priority" className="is-red">{task.labels.priority}</span>);
  if (status.label) parts.push(<span key="status" className={`chat-task-status is-${status.tone}`}>{status.label}</span>);
  if (progress) parts.push(<span key="progress" className="tabular-nums">{progress}</span>);
  if (task.commentCount) parts.push(<span key="comments" className="tabular-nums">{commentsLabel(task.commentCount)}</span>);
  if (status.detail) parts.push(<span key="detail" className="chat-task-detail">{status.detail}</span>);
  return (
    <li>
      <button type="button" className="chat-task-row" aria-pressed={props.pressed} onClick={props.onOpen} data-testid="chat-task-row" data-task-id={task.id}>
        <span className="chat-task-top">
          <span className="chat-task-title">{task.title}</span>
          {task.assignee && <span className="chat-task-aside">{task.assignee.handle}</span>}
        </span>
        <span className="chat-task-meta">
          {parts.map((part, index) => index === 0 ? part : [<span key={`sep-${index}`} className="chat-task-sep" aria-hidden="true">·</span>, part])}
        </span>
      </button>
    </li>
  );
};
