import { useMemo, type ReactNode } from "react";

import type { ChatParticipant } from "../../../shared/types";
import { AttachmentPanelContext, type ChatAttachmentOpenItem } from "./file-panel-context";
import { PictureViewer } from "./picture-viewer";
import { usePictureViewer } from "./use-picture-viewer";

/** Where a chat's cards stand outside its own view (the board): their pictures open large here too. */
export const ChatPictures = ({ conversationId, participants, children }: { conversationId: string; participants: ChatParticipant[]; children: ReactNode }): JSX.Element => {
  const { opened, openAttachment, show, close } = usePictureViewer(conversationId);
  const context = useMemo(() => ({ requestOpenAttachment: async (item: ChatAttachmentOpenItem) => openAttachment(item) }), [openAttachment]);
  return (
    <AttachmentPanelContext.Provider value={context}>
      {children}
      {opened && <PictureViewer {...opened} conversationId={conversationId} participants={participants} onShow={show} onClose={close} />}
    </AttachmentPanelContext.Provider>
  );
};
