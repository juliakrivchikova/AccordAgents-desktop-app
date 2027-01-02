import { useCallback, useMemo, type ReactNode } from "react";

import type { AppSettings, ArtifactFocus, ArtifactSummary, PaperChat } from "../../../shared/types";
import { ArtifactsContext, PaperLinkContext } from "../artifacts/artifacts-context";
import { ChatSessionsPresentationContext } from "../chat/chat-member-mark";
import { ChatSessionsLinksContext, ChatSessionsNamesContext } from "../chat/chat-sessions-links";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import { useChatComments } from "../comments/use-chat-comments";
import { MessageLinkContext } from "../content/markdown-links";
import { ChatFiles } from "../files/chat-files";
import { openTaskChat } from "../tasks/open-task-chat";
import { useChatPapers, usePaperChat, usePaperChatNames } from "./use-paper-chat";

const NO_PAPERS: readonly ArtifactSummary[] = [];

interface PaperChatScopeProps {
  conversationId: string;
  settings: Pick<AppSettings, "repoFileOpenAction"> | undefined;
  /** Opens a paper of any chat in a tab beside the one on screen, at a place in it if one is asked for. */
  openPaper: (artifactId: string, focus?: ArtifactFocus) => void;
  children: (chat: PaperChat, papers: ReadonlyMap<string, ArtifactSummary>) => ReactNode;
}

/** Around the open papers of one chat: who is in it, its papers, and the User's comments and answers to them. */
export const PaperChatScope = (props: PaperChatScopeProps): JSX.Element | null => {
  const chat = usePaperChat(props.conversationId);
  return chat ? <PaperChatContexts {...props} chat={chat} /> : null;
};

const PaperChatContexts = ({ conversationId, settings, openPaper, children, chat }: PaperChatScopeProps & { chat: PaperChat }): JSX.Element => {
  const papers = useChatPapers(conversationId) ?? NO_PAPERS;
  const sessions = usePaperChatNames(chat);
  const participants = useMemo(() => chat.metadata.participants ?? [], [chat]);
  const comments = useChatComments({ conversation: chat, participants, names: sessions?.names, papers });
  const byId = useMemo(() => new Map(papers.map((paper) => [paper.id, paper])), [papers]);
  const artifacts = useMemo(() => ({ byId, openArtifact: openPaper }), [byId, openPaper]);
  const goToMessage = useCallback((messageId: string) => {
    void openTaskChat({ conversationId, messageId });
    return true;
  }, [conversationId]);
  return (
    <ChatSessionsPresentationContext.Provider value={sessions !== undefined}><ChatSessionsLinksContext.Provider value={sessions?.links}><ChatSessionsNamesContext.Provider value={sessions?.names}>
      <ChatCommentsContext.Provider value={comments}><MessageLinkContext.Provider value={goToMessage}>
        <ArtifactsContext.Provider value={artifacts}><PaperLinkContext.Provider value={openPaper}>
          <ChatFiles conversationId={conversationId} participants={participants} repoFileOpenAction={settings?.repoFileOpenAction}>{children(chat, byId)}</ChatFiles>
        </PaperLinkContext.Provider></ArtifactsContext.Provider>
      </MessageLinkContext.Provider></ChatCommentsContext.Provider>
    </ChatSessionsNamesContext.Provider></ChatSessionsLinksContext.Provider></ChatSessionsPresentationContext.Provider>
  );
};
