import { ChatCircleIcon } from "@phosphor-icons/react";
import { useContext } from "react";

import { ListedChatsContext, MessageChatContext, OpenChatContext } from "../chat/listed-chats-context";

/** A reference to another chat in a message, `[title](#chat:<id>)`: a chip in
 *  the text, as a member's mention is, with the chat's title as it is now; it
 *  opens the chat (the User, 2026-12-24). Only its words where there is
 *  nothing to open: the chat on screen, or one not in the list. */
export const ChatLink = ({ conversationId, label }: { conversationId: string; label: string }): JSX.Element => {
  const messageChat = useContext(MessageChatContext);
  const chat = useContext(ListedChatsContext).get(conversationId);
  const openChat = useContext(OpenChatContext);
  if (!messageChat || messageChat === conversationId || !chat || !openChat) return <>{label}</>;
  return (
    <button type="button" className="chat-member-chip" aria-label={`Open chat ${chat.title}`} data-testid="chat-link" onClick={() => openChat(conversationId)}>
      <ChatCircleIcon size={14} aria-hidden />
      <span>{chat.title}</span>
    </button>
  );
};
