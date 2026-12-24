import { ChatCircleIcon } from "@phosphor-icons/react";
import { useContext, useMemo } from "react";

import { Button } from "@/components/ui/button";
import { chatReferencesOf } from "../../../shared/chatReferences";
import { finishedTurnBlocks } from "../../../shared/liveReplyOrder";
import type { ChatMessage } from "../../../shared/types";
import { OpenChatContext } from "./chat-cross-chat-card";
import { ChatProviderMark } from "./chat-member-mark";
import type { ChatMessageDerived } from "./chat-message-derived";
import { ListedChatsContext, type ListedChat } from "./listed-chats-context";

/** One chat, in the form of an artifact note's card (the User, 2026-12-24,
 *  variant G): the whole card opens it, its button is the keyboard's way. */
const ChatLinkCard = ({ chat, onOpen }: { chat: ListedChat; onOpen: () => void }): JSX.Element => (
  <div className="chat-artifact-note-card" data-testid="chat-link-card" onClick={onOpen}>
    <span className="chat-artifact-note-icon">
      {chat.mainSessionKind
        ? <ChatProviderMark member={{ kind: chat.mainSessionKind }} className="is-mini" />
        : <ChatCircleIcon size={16} aria-hidden />}
    </span>
    <span className="chat-artifact-note-text">
      <span className="chat-artifact-note-title">{chat.title}</span>
      <span className="chat-artifact-note-meta">Chat</span>
    </span>
    <Button size="sm" className="ml-auto" aria-label={`Open chat ${chat.title}`}>Open chat</Button>
  </div>
);

interface ChatLinkCardsProps {
  /** The chat on screen: a reference to it has nowhere to go. */
  conversationId?: string;
  /** The reply as it is drawn, text by text. */
  texts: readonly string[];
}

const NO_TEXTS: readonly string[] = [];

/** The texts a finished reply is drawn as, which its cards are read from: the
 *  words its turn wrote earlier (in the sessions view, or once the classic
 *  view's transcript is opened), its posts and its final text, unless a
 *  "Replied" row stands for that. None for an Accord's card and for what is
 *  no member's reply. */
export function replyTextsOf(role: ChatMessage["role"], d: ChatMessageDerived): readonly string[] {
  if (role !== "participant" || d.isStreaming || d.accordLaunch) return NO_TEXTS;
  const earlier = (d.sessionsTurn || d.processingTranscriptOpen) && d.processingTranscript?.content.includes("#chat:")
    ? finishedTurnBlocks(d.sessionsFoldView, d.placedActivityEvents).flatMap((block) => block.kind === "text" ? [block.text] : [])
    : NO_TEXTS;
  return [...earlier, ...d.interimPosts.map((post) => post.content), ...(d.repliedRows ? NO_TEXTS : [d.displayContent])];
}

/** The chats a reply refers to, a card each under it. One that is not in the
 *  chat list (deleted, a wrong id) has none: only its words stay. */
export const ChatLinkCards = ({ conversationId, texts }: ChatLinkCardsProps): JSX.Element | null => {
  const chats = useContext(ListedChatsContext);
  const openChat = useContext(OpenChatContext);
  const references = useMemo(() => chatReferencesOf(texts), [texts]);
  const listed = references.flatMap((id) => {
    const chat = id === conversationId ? undefined : chats.get(id);
    return chat ? [{ id, chat }] : [];
  });
  if (!openChat || listed.length === 0) return null;
  return (
    <div className="chat-link-cards">
      {listed.map(({ id, chat }) => <ChatLinkCard key={id} chat={chat} onOpen={() => openChat(id)} />)}
    </div>
  );
};
