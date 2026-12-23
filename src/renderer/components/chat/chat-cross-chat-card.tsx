import { ChatsCircleIcon } from "@phosphor-icons/react";
import { createContext, useContext } from "react";

import { crossChatFrom, type CrossChatNotice } from "../../../shared/crossChat";
import type { ChatMessage } from "../../../shared/types";
import { MarkdownText } from "../content/markdown-text";
import { ChatWaitingMessageActions, type ChatWaitingLine } from "./chat-waiting-message";

/** Opens another chat from a message, as the sidebar does. */
export const OpenChatContext = createContext<((conversationId: string) => void) | undefined>(undefined);

interface ChatCrossChatCardProps {
  message: Pick<ChatMessage, "id">;
  notice: CrossChatNotice;
  /** It waits for its member: send it now or take it back, as the User's own waiting message. */
  waiting?: readonly ChatWaitingLine[];
  onStopRun?: (runId: string) => void;
  onSendNow?: (runId: string, waitingRunId?: string) => void;
}

/** A message from a member of another chat, or the first message of a chat
 *  that member started, drawn as a task's comment is (chat-task-notice-card.tsx). */
export const ChatCrossChatCard = (props: ChatCrossChatCardProps): JSX.Element => {
  const { notice } = props;
  const openChat = useContext(OpenChatContext);
  const from = crossChatFrom(notice);
  const onTakeBack = props.onStopRun;
  return (
    <article data-message-id={props.message.id} className="chat-task-notice-card" data-testid="chat-cross-chat">
      <header className="chat-task-notice-head">
        <ChatsCircleIcon size={14} aria-hidden="true" />
        <span className="chat-task-notice-title">{notice.newChatDepth ? "Started by" : "Message from"} {from}</span>
        <span className="grow" />
        {openChat && <button type="button" className="message-link" onClick={() => openChat(notice.fromChatId)} data-testid="chat-cross-chat-open">Open chat</button>}
      </header>
      <div className="chat-task-notice-body"><MarkdownText content={notice.text} /></div>
      {onTakeBack && props.waiting?.map((line) => <ChatWaitingMessageActions key={line.runId} {...line} onTakeBack={onTakeBack} onSendNow={props.onSendNow} />)}
    </article>
  );
};
