import { ChatsCircleIcon } from "@phosphor-icons/react";
import { useContext } from "react";

import { crossChatFrom, type CrossChatNotice } from "../../../shared/crossChat";
import { t, useLocale } from "@/renderer/lib/i18n";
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
  useLocale();
  const openChat = useContext(OpenChatContext);
  const from = crossChatFrom(notice);
  return (
    <ChatNoticeCard
      {...props}
      icon={ChatsCircleIcon}
      title={notice.newChatDepth ? t("Started by {from}", { from }) : t("Message from {from}", { from })}
      action={openChat && <button type="button" className="message-link" onClick={() => openChat(notice.fromChatId)} data-testid="chat-cross-chat-open">{t("Open chat")}</button>}
      text={notice.text}
      testId="chat-cross-chat"
    />
  );
};
