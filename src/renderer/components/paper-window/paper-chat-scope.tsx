import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import type { AppSettings, ArtifactFocus, ArtifactSummary, PaperChat } from "../../../shared/types";
import { ArtifactsContext, PaperLinkContext } from "../artifacts/artifacts-context";
import { ChatSessionsPresentationContext } from "../chat/chat-member-mark";
import { ChatSessionsLinksContext, ChatSessionsNamesContext } from "../chat/chat-sessions-links";
import { useChatLocalFileOpen } from "../chat/use-chat-local-file-open";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import { useChatComments } from "../comments/use-chat-comments";
import { LocalFileLinkContext, LocalFileOpenChooser } from "../content/local-file-link";
import { MessageLinkContext } from "../content/markdown-links";
import { AttachmentPanelContext } from "../files/file-panel-context";
import { PictureViewer } from "../files/picture-viewer";
import { usePictureViewer } from "../files/use-picture-viewer";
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
          <PaperChatFiles conversationId={conversationId} participants={participants} settings={settings}>{children(chat, byId)}</PaperChatFiles>
        </PaperLinkContext.Provider></ArtifactsContext.Provider>
      </MessageLinkContext.Provider></ChatCommentsContext.Provider>
    </ChatSessionsNamesContext.Provider></ChatSessionsLinksContext.Provider></ChatSessionsPresentationContext.Provider>
  );
};

/** The pictures and files that a paper of the chat has or names: pictures open over the window, a file where the User says. */
const PaperChatFiles = ({ conversationId, participants, settings, children }: Pick<PaperChatScopeProps, "conversationId" | "settings"> & { participants: NonNullable<PaperChat["metadata"]["participants"]>; children: ReactNode }): JSX.Element => {
  const pictures = usePictureViewer(conversationId);
  const repoFileOpenAction = settings?.repoFileOpenAction;
  const files = useChatLocalFileOpen({ conversationId, repoFileOpenAction, pictures });
  const attachments = useMemo(() => ({ defaultFileOpenAction: repoFileOpenAction ?? null, requestOpenAttachment: files.requestOpenAttachment }), [repoFileOpenAction, files.requestOpenAttachment]);
  return (
    <LocalFileLinkContext.Provider value={files.localFileLinkContext}><AttachmentPanelContext.Provider value={attachments}>
      {children}
      <LocalFileOpenChooser fileRef={files.chooserFileRef} open={files.chooserOpen} onChoose={(action) => void files.chooseLocalFileOpenAction(action)} onOpenChange={files.handleLocalFileChooserOpenChange} />
      {pictures.opened && <PictureViewer {...pictures.opened} conversationId={conversationId} participants={participants} onShow={pictures.show} onOpenIn={files.openPictureIn} onClose={pictures.close} />}
    </AttachmentPanelContext.Provider></LocalFileLinkContext.Provider>
  );
};

/** What she picked in Settings, as it was when the window opened. */
export function useWindowSettings(): AppSettings | undefined {
  const [settings, setSettings] = useState<AppSettings>();
  useEffect(() => { void window.consensus.getSettings().then(setSettings, () => undefined); }, []);
  return settings;
}
