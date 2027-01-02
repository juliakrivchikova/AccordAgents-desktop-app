import { useMemo, type ReactNode } from "react";

import type { ChatParticipant, RepoFileOpenAction } from "../../../shared/types";
import { useChatLocalFileOpen } from "../chat/use-chat-local-file-open";
import { LocalFileLinkContext, LocalFileOpenChooser } from "../content/local-file-link";
import { AttachmentPanelContext } from "./file-panel-context";
import { PictureViewer } from "./picture-viewer";
import { usePictureViewer } from "./use-picture-viewer";

interface ChatFilesProps {
  conversationId: string;
  participants: ChatParticipant[];
  /** Where she opens files (Settings); unset, she is asked. */
  repoFileOpenAction: RepoFileOpenAction | null | undefined;
  children: ReactNode;
}

/** Where what a chat has stands outside its own view (the board, the window of papers): a picture opens over the window, a file where the User says. */
export const ChatFiles = ({ conversationId, participants, repoFileOpenAction, children }: ChatFilesProps): JSX.Element => {
  const pictures = usePictureViewer(conversationId);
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
