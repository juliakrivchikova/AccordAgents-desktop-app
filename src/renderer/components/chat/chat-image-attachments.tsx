import { useContext, useEffect, useMemo, useState } from "react";
import { ImageIcon } from "@phosphor-icons/react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import type { PickedElement } from "../../../shared/pickedElements";
import type { ChatImageAttachment } from "../../../shared/types";
import { AttachmentPanelContext, FilePanelOriginContext } from "../files/file-panel-context";
import { formatBytes } from "./chat-format";
import { PickedElementChip } from "./picked-element-chip";

const NO_ELEMENTS: readonly PickedElement[] = [];

export function ChatImageAttachmentStrip(props: {
  conversationId: string;
  attachments: ChatImageAttachment[];
  /** The page elements some of them are pictures of: drawn as chips, those without a picture too. */
  elements?: readonly PickedElement[];
}): JSX.Element {
  const [dataById, setDataById] = useState<Record<string, { dataUrl?: string; error?: string }>>({});
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const signature = useMemo(
    () => props.attachments.map((attachment) => `${attachment.id}:${attachment.sizeBytes}`).join("|"),
    [props.attachments]
  );
  const selectedAttachment = useMemo(
    () => selectedId ? props.attachments.find((attachment) => attachment.id === selectedId) : undefined,
    [props.attachments, selectedId]
  );
  const selectedData = selectedId ? dataById[selectedId]?.dataUrl : undefined;
  // In a chat the image follows Default file open destination; elsewhere it opens in a dialog.
  const { requestOpenAttachment, openAttachment } = useContext(AttachmentPanelContext);
  const { threadRootId } = useContext(FilePanelOriginContext);

  useEffect(() => {
    let cancelled = false;
    setDataById({});
    for (const attachment of props.attachments) {
      void window.consensus.chatImagePreviewUrl({
        conversationId: props.conversationId,
        attachmentId: attachment.id
      }).then((dataUrl) => {
        if (cancelled) {
          return;
        }
        setDataById((current) => ({
          ...current,
          [attachment.id]: {
            dataUrl
          }
        }));
      }).catch((error) => {
        if (cancelled) {
          return;
        }
        setDataById((current) => ({
          ...current,
          [attachment.id]: {
            error: chatAttachmentErrorText(error)
          }
        }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [props.conversationId, signature]);

  const open = (attachment: ChatImageAttachment): void => {
    const dataUrl = dataById[attachment.id]?.dataUrl;
    const item = {
      attachmentId: attachment.id,
      filename: attachment.filename,
      dataUrl: dataUrl ?? "",
      description: `${attachment.width}x${attachment.height}, ${formatBytes(attachment.sizeBytes)}`,
      returnThreadRootId: threadRootId
    };
    if (requestOpenAttachment && dataUrl) void requestOpenAttachment({ ...item, kind: "image" });
    else if (openAttachment && dataUrl) openAttachment(item);
    else setSelectedId(attachment.id);
  };
  const elements = props.elements ?? NO_ELEMENTS;
  const pictures = props.attachments.filter((attachment) => !elements.some((element) => element.picture === attachment.filename));

  return (
    <>
      {elements.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Elements from the browser">
          {elements.map((element, index) => {
            const attachment = element.picture ? props.attachments.find((item) => item.filename === element.picture) : undefined;
            const picture = attachment && dataById[attachment.id]?.dataUrl;
            return <PickedElementChip key={index} element={element} picture={picture} onOpen={picture ? () => open(attachment) : undefined} />;
          })}
        </div>
      )}
      {pictures.length > 0 && <div className="chat-image-attachments" aria-label="Attached images">
        {pictures.map((attachment) => {
          const imageData = dataById[attachment.id];
          return (
            <button
              type="button"
              className={`chat-image-attachment ${imageData?.error ? "error" : ""}`}
              disabled={!imageData?.dataUrl}
              onClick={() => open(attachment)}
              title={imageData?.error ?? attachment.filename}
              key={attachment.id}
            >
              {imageData?.dataUrl ? (
                <img src={imageData.dataUrl} alt={attachment.filename} onError={() => {
                  setDataById((current) => ({ ...current, [attachment.id]: { error: "Image unavailable" } }));
                }} />
              ) : (
                <ImageIcon size={18} aria-hidden />
              )}
              <span>{attachment.filename}</span>
              <small>
                {imageData?.error
                  ? "Unavailable"
                  : `${attachment.width}x${attachment.height}, ${formatBytes(attachment.sizeBytes)}`}
              </small>
            </button>
          );
        })}
      </div>}
      <Dialog open={Boolean(selectedAttachment)} onOpenChange={(open) => {
        if (!open) {
          setSelectedId(undefined);
        }
      }}>
        <DialogContent className="chat-image-preview-dialog max-w-[min(92vw,1100px)] sm:max-w-[min(92vw,1100px)]">
          <DialogHeader>
            <DialogTitle>{selectedAttachment?.filename ?? "Image"}</DialogTitle>
            <DialogDescription>
              {selectedAttachment ? `${selectedAttachment.width}x${selectedAttachment.height}, ${formatBytes(selectedAttachment.sizeBytes)}` : ""}
            </DialogDescription>
          </DialogHeader>
          {selectedAttachment && selectedData && (
            <div className="chat-image-preview-frame">
              <img src={selectedData} alt={selectedAttachment.filename} />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function chatAttachmentErrorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
