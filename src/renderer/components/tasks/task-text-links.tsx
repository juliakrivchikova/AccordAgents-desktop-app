import { useCallback, useContext, useMemo, type ReactNode } from "react";

import { sessionsMemberTitle } from "../../../shared/mainSessionView";
import { leaveByLink } from "../chat/chat-reading-place";
import { ChatSessionsLinksContext, useStableSessionsLinks, type ChatSessionsLinks } from "../chat/chat-sessions-links";
import { ListedChatsContext, MessageChatContext, type ListedChat } from "../chat/listed-chats-context";

interface TaskTextLinksProps {
  /** The task's chat, once it has one. */
  conversationId: string | undefined;
  /** The chat the task is shown in; none on the board. */
  shownChatId?: string;
  children: ReactNode;
}

/** Around what is written on a task (its description, checklist, comments): a chat it links to and a member of the
 *  task's chat are the chips of a message (the User, 2027-01-01), and open there. */
export const TaskTextLinks = ({ conversationId, shownChatId, children }: TaskTextLinksProps): JSX.Element => {
  const here = useContext(ChatSessionsLinksContext);
  const chat = useContext(ListedChatsContext).get(conversationId ?? "");
  const sessions = Boolean(chat?.mainSessionId);
  // A classic chat has no sessions: the chat itself opens. So does the main session's, which is the chat.
  const openMember = useCallback((participantId: string) => {
    if (!conversationId) return;
    leaveByLink(conversationId);
    void window.consensus.openTaskChat({ conversationId, ...(sessions ? { participantId } : {}) });
  }, [conversationId, sessions]);
  const links = useStableSessionsLinks(useMemo(() => memberLinks(chat, openMember), [chat, openMember]));
  return (
    <MessageChatContext.Provider value={shownChatId ?? null}>
      {/* Beside its own chat its members are named as in that chat's messages. */}
      <ChatSessionsLinksContext.Provider value={conversationId && conversationId === shownChatId ? here : links}>{children}</ChatSessionsLinksContext.Provider>
    </MessageChatContext.Provider>
  );
};

/** Around a comment written in another chat: a handle both chats have may be a member of either, so it stays as written. */
export const CommentTextLinks = ({ chatId, children }: { chatId: string; children: ReactNode }): JSX.Element => {
  const links = useContext(ChatSessionsLinksContext);
  const author = useContext(ListedChatsContext).get(chatId);
  const sure = useMemo(() => links && sureLinks(links, author), [links, author]);
  return <ChatSessionsLinksContext.Provider value={sure}>{children}</ChatSessionsLinksContext.Provider>;
};

/** Without the handles the author's chat has too; without any when that chat is not known here. */
function sureLinks({ mainHandle, byHandle, ...links }: ChatSessionsLinks, author: ListedChat | undefined): ChatSessionsLinks {
  const theirs = new Set((author?.chatParticipants ?? []).map((member) => member.handle.toLowerCase()));
  const isSure = (handle: string): boolean => Boolean(author) && !theirs.has(handle.toLowerCase());
  return { ...links, ...(mainHandle && isSure(mainHandle) ? { mainHandle } : {}), byHandle: new Map([...byHandle].filter(([handle]) => isSure(handle))) };
}

/** The members a task's text can name, by handle; a handle of nobody stays as written. The main session is named by
 *  its chat, as the chat list names it; a member of a classic chat by its handle, as that chat's messages do. */
function memberLinks(chat: ListedChat | undefined, openMember: ChatSessionsLinks["openMember"]): ChatSessionsLinks {
  const mainSessionId = chat?.mainSessionId ?? "";
  return {
    mainSessionId,
    byHandle: new Map((chat?.chatParticipants ?? []).flatMap((member) => {
      if (!member.id) return [];
      const title = !mainSessionId ? `@${member.handle}` : member.id === mainSessionId ? chat!.title : sessionsMemberTitle(member);
      return [[member.handle.toLowerCase(), { id: member.id, title, kind: member.kind }]];
    })),
    openMember
  };
}
