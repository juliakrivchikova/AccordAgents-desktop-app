import type { Icon } from "@phosphor-icons/react";
import type { ReactNode } from "react";

import type { ChatMessage } from "../../../shared/types";
import { MarkdownText } from "../content/markdown-text";
import { ChatWaitingMessageActions, type ChatWaitingLine } from "./chat-waiting-message";

/** What can be done with a card's message while its member has not taken it. */
export interface ChatNoticeWaiting {
  /** It waits for its member: send it now or take it back, as the User's own waiting message. */
  waiting?: readonly ChatWaitingLine[];
  onStopRun?: (runId: string) => void;
  onSendNow?: (runId: string, waitingRunId?: string) => void;
}

interface ChatNoticeCardProps extends ChatNoticeWaiting {
  message: Pick<ChatMessage, "id">;
  icon: Icon;
  title: string;
  /** Who wrote it, on its own line, when the title does not say. */
  from?: string;
  /** At the right end of its head. */
  action?: ReactNode;
  /** Its words, whole. */
  text: string;
  /** What came with them. */
  children?: ReactNode;
  testId: string;
}

/** What somebody other than the User wrote to a member, as a card: a comment
 *  under its task, a message from another chat, a request of another member. */
export const ChatNoticeCard = (props: ChatNoticeCardProps): JSX.Element => {
  const { icon: CardIcon } = props;
  return (
    <article data-message-id={props.message.id} className="chat-task-notice-card" data-testid={props.testId}>
      <header className="chat-task-notice-head">
        <CardIcon size={14} aria-hidden="true" />
        <span className="chat-task-notice-title">{props.title}</span>
        <span className="grow" />
        {props.action}
      </header>
      {props.from && <p className="chat-task-notice-from" title={props.from}>{props.from}</p>}
      <div className="chat-task-notice-body"><MarkdownText content={props.text} />{props.children}</div>
      <ChatNoticeWaitingActions {...props} />
    </article>
  );
};

export const ChatNoticeWaitingActions = ({ waiting, onStopRun, onSendNow }: ChatNoticeWaiting): JSX.Element | null =>
  onStopRun && waiting ? <>{waiting.map((line) => <ChatWaitingMessageActions key={line.runId} {...line} onTakeBack={onStopRun} onSendNow={onSendNow} />)}</> : null;
