import { ChatsCircleIcon } from "@phosphor-icons/react";
import { useContext } from "react";

import { crossChatFrom, type CrossChatNotice } from "../../../shared/crossChat";
import type { ChatMessage } from "../../../shared/types";
import { ChatNoticeCard, type ChatNoticeWaiting } from "./chat-notice-card";
import { OpenChatContext } from "./listed-chats-context";

interface ChatCrossChatCardProps extends ChatNoticeWaiting {
  message: Pick<ChatMessage, "id">;
  notice: CrossChatNotice;
}

/** A message from a member of another chat, or the first message of a chat
 *  that member started. */
export const ChatCrossChatCard = ({ notice, ...props }: ChatCrossChatCardProps): JSX.Element => {
  const openChat = useContext(OpenChatContext);
  return (
    <ChatNoticeCard
      {...props}
      icon={ChatsCircleIcon}
      title={`${notice.newChatDepth ? "Started by" : "Message from"} ${crossChatFrom(notice)}`}
      action={openChat && <button type="button" className="message-link" onClick={() => openChat(notice.fromChatId)} data-testid="chat-cross-chat-open">Open chat</button>}
      text={notice.text}
      testId="chat-cross-chat"
    />
  );
};
