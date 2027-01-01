import { useContext, useEffect, useMemo, useState } from "react";
import { ImageIcon } from "@phosphor-icons/react";

import { pairElementPictures, type PickedElement } from "../../../shared/pickedElements";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { ChatImageAttachment } from "../../../shared/types";
import { useReplyPictures } from "../comments/reply-pictures";
import { AttachmentPanelContext, FilePanelOriginContext, pictureFeedOf } from "../files/file-panel-context";
import { formatBytes } from "./chat-format";
import { PickedElementChip } from "./picked-element-chip";

const NO_ELEMENTS: readonly PickedElement[] = [];

export function ChatImageAttachmentStrip(props: {
  conversationId: string;
  attachments: ChatImageAttachment[];
  /** The page elements some of them are pictures of: drawn as chips, those without a picture too. */
  elements?: readonly PickedElement[];
}): JSX.Element {
  useLocale();
  const [dataById, setDataById] = useState<Record<string, { dataUrl?: string; error?: string }>>({});
  const signature = useMemo(
    () => props.attachments.map((attachment) => `${attachment.id}:${attachment.sizeBytes}`).join("|"),
    [props.attachments]
  );
  const { requestOpenAttachment } = useContext(AttachmentPanelContext);
  const origin = useContext(FilePanelOriginContext);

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

  // Over the window, flipped through its feed, or in the User's own program (Default file open destination).
  const open = (attachment: ChatImageAttachment): void => void requestOpenAttachment?.({
    attachmentId: attachment.id,
    kind: "image",
    filename: attachment.filename,
    feed: pictureFeedOf(origin),
    beside: props.attachments
  });
  const unavailable = (attachment: ChatImageAttachment): void =>
    setDataById((current) => ({ ...current, [attachment.id]: { error: "Image unavailable" } }));
  const { pairs, others: pictures } = pairElementPictures(props.elements ?? NO_ELEMENTS, props.attachments);
  const { framed, under } = useReplyPictures(pictures);

  return (
    <>
      {pairs.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5" aria-label={t("Elements from the browser")}>
          {pairs.map(({ element, picture: attachment }, index) => {
            const picture = attachment && dataById[attachment.id]?.dataUrl;
            return <PickedElementChip key={index} element={element} picture={picture}
              onPictureError={attachment && (() => unavailable(attachment))} onOpen={picture ? () => open(attachment) : undefined} />;
          })}
        </div>
      )}
      {pictures.length > 0 && <div className="chat-image-attachments" aria-label={t("Attached images")}>
        {pictures.map((attachment) => {
          const imageData = dataById[attachment.id];
          return framed(attachment, (
            <button
              type="button"
              className={`chat-image-attachment ${imageData?.error ? "error" : ""}`}
              disabled={!imageData?.dataUrl}
              onClick={() => open(attachment)}
              title={imageData?.error ? tMessage(imageData.error) : attachment.filename}
              key={attachment.id}
            >
              {imageData?.dataUrl ? (
                <img src={imageData.dataUrl} alt={attachment.filename} onError={() => unavailable(attachment)} />
              ) : (
                <ImageIcon size={18} aria-hidden />
              )}
              <span>{attachment.filename}</span>
              <small>
                {imageData?.error
                  ? t("Unavailable")
                  : `${attachment.width}x${attachment.height}, ${formatBytes(attachment.sizeBytes)}`}
              </small>
            </button>
          ));
        })}
      </div>}
      {under}
    </>
  );
}

function chatAttachmentErrorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
