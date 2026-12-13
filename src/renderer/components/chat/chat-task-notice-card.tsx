import { ArrowsLeftRightIcon, ChatTextIcon } from "@phosphor-icons/react";

import { taskNoticeFrom, type TaskNotice } from "../../../shared/tasks";
import type { ChatMessage } from "../../../shared/types";
import { MarkdownText } from "../content/markdown-text";
import { ChatWaitingMessageActions, type ChatWaitingLine } from "./chat-waiting-message";

interface ChatTaskNoticeCardProps {
  message: Pick<ChatMessage, "id">;
  notice: TaskNotice;
  /** It waits for its member (one that cannot take it mid-turn): send it
   *  now or take it back, as the User's own waiting message. */
  waiting?: readonly ChatWaitingLine[];
  onStopRun?: (runId: string) => void;
  onSendNow?: (runId: string, waitingRunId?: string) => void;
}

/** What the User's server wrote into a member's chat about a task the
 *  member works on or follows: a comment under it, as a card with its text,
 *  or its move to a blocked or done column, as a line. Each opens the task
 *  on the board, which may be another chat's. */
export const ChatTaskNoticeCard = (props: ChatTaskNoticeCardProps): JSX.Element => {
  const { notice } = props;
  const openTask = (): void => {
    void window.consensus?.openTasksBoard?.({ project: notice.project, taskId: notice.taskId }).catch(() => undefined);
  };
  const from = taskNoticeFrom(notice);
  const onTakeBack = props.onStopRun;
  const waiting = onTakeBack
    ? props.waiting?.map((line) => <ChatWaitingMessageActions key={line.runId} {...line} onTakeBack={onTakeBack} onSendNow={props.onSendNow} />)
    : null;
  if (notice.kind === "moved") {
    return (
      <div data-message-id={props.message.id} className="chat-task-notice-line" data-testid="chat-task-notice">
        <ArrowsLeftRightIcon size={14} aria-hidden="true" />
        <span>Task “{notice.taskTitle}” moved to {notice.column} by {from}</span>
        <button type="button" className="message-link" onClick={openTask}>Open task</button>
        {waiting}
      </div>
    );
  }
  return (
    <article data-message-id={props.message.id} className="chat-task-notice-card" data-testid="chat-task-notice">
      <header className="chat-task-notice-head">
        <ChatTextIcon size={14} aria-hidden="true" />
        <span className="chat-task-notice-title">Comment on task “{notice.taskTitle}”</span>
        <span className="grow" />
        <button type="button" className="message-link" onClick={openTask} data-testid="chat-task-notice-open">Open task</button>
      </header>
      <p className="chat-task-notice-from" title={from}>{from}</p>
      <div className="chat-task-notice-body"><MarkdownText content={notice.body ?? ""} /></div>
      {waiting}
    </article>
  );
};
