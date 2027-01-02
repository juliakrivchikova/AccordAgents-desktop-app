import { ArrowsLeftRightIcon, ChatTextIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import { taskNoticeFrom, type TaskNotice } from "../../../shared/tasks";
import type { ChatMessage } from "../../../shared/types";
import { boardName } from "../tasks/board/board-icons";
import { AttachedToAnswer } from "./attached-to-answer";
import { ChatNoticeCard, ChatNoticeWaitingActions, type ChatNoticeWaiting } from "./chat-notice-card";

interface ChatTaskNoticeCardProps extends ChatNoticeWaiting {
  message: Pick<ChatMessage, "id" | "metadata">;
  /** The chat it is in. */
  conversationId: string;
  notice: TaskNotice;
}

/** What the User's server wrote into a member's chat about a task the
 *  member works on or follows: a comment under it, as a card with its text,
 *  or its move to a blocked or done column, as a line. Each opens the task
 *  on the board, which may be another chat's. */
export const ChatTaskNoticeCard = ({ notice, conversationId, ...props }: ChatTaskNoticeCardProps): JSX.Element => {
  useLocale();
  const openTask = (): void => {
    void window.consensus?.openTasksBoard?.({ project: notice.project, taskId: notice.taskId }).catch(() => undefined);
  };
  const from = taskNoticeFrom(notice);
  if (notice.kind === "moved") {
    return (
      <div data-message-id={props.message.id} className="chat-task-notice-line" data-testid="chat-task-notice">
        <ArrowsLeftRightIcon size={14} aria-hidden="true" />
        <span>{t("Task “{title}” moved to {column} by {from}", { title: notice.taskTitle, column: boardName(notice.column), from })}</span>
        <button type="button" className="message-link" onClick={openTask}>{t("Open task")}</button>
        <ChatNoticeWaitingActions {...props} />
      </div>
    );
  }
  return (
    <ChatNoticeCard
      {...props}
      icon={ChatTextIcon}
      title={t("Comment on task “{title}”", { title: notice.taskTitle })}
      from={from}
      action={<button type="button" className="message-link" onClick={openTask} data-testid="chat-task-notice-open">{t("Open task")}</button>}
      text={notice.body ?? ""}
      testId="chat-task-notice"
    >
      <AttachedToAnswer attached={props.message.metadata} conversationId={conversationId} />
    </ChatNoticeCard>
  );
};
