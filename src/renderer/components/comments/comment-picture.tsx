import { useContext } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ChatImageAttachment, CommentedPicture } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";
import { AttachmentPanelContext, FilePanelOriginContext, pictureFeedOf } from "../files/file-panel-context";
import { usePicturePreview } from "../files/use-picture-preview";

interface CommentPictureProps {
  conversationId: string;
  picture: CommentedPicture;
  /** As the chat shows an attached picture in a message, or as the composer does in a line. */
  size: "message" | "line";
  /** Those next to it: the viewer goes on to them. */
  beside?: readonly CommentedPicture[];
}

const LOOK = {
  message: "chat-image-attachment",
  line: "comment-batch-picture size-6.5 cursor-pointer overflow-hidden rounded-ui-6 border border-ui-border-subtle bg-ui-bg p-0 focus-visible:ring-2 focus-visible:ring-ui-focus-ring focus-visible:outline-none"
};

/** The picture a comment is on, in the place of its name (the User, 2027-01-01); pressed, it opens large. One that cannot be read leaves the name, where the picture would stand. */
export const CommentPicture = ({ conversationId, picture: { id, filename }, size, beside }: CommentPictureProps): JSX.Element => {
  useLocale();
  const { requestOpenAttachment } = useContext(AttachmentPanelContext);
  const origin = useContext(FilePanelOriginContext);
  const { src, failed, fail } = usePicturePreview(conversationId, id);
  if (failed && size === "line") return <span className="comment-batch-place">{filename}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className={LOOK[size]} disabled={!src} aria-label={t("Open {name}", { name: filename })} data-testid="comment-picture"
          onClick={() => void requestOpenAttachment?.({ attachmentId: id, kind: "image", filename, feed: pictureFeedOf(origin), beside })}>
          {failed ? <span>{filename}</span> : src && <img src={src} alt="" draggable={false} onError={fail} className="size-full object-cover" />}
        </button>
      </TooltipTrigger>
      <TooltipContent>{filename}</TooltipContent>
    </Tooltip>
  );
};

interface CommentImagesProps extends Pick<CommentPictureProps, "conversationId" | "size"> {
  images: readonly ChatImageAttachment[] | undefined;
}

/** The pictures the User attached to a comment of hers. */
export const CommentImages = ({ images = [], ...shown }: CommentImagesProps): JSX.Element | null => {
  useLocale();
  if (images.length === 0) return null;
  return (
    <span className="comment-images" aria-label={t("Attached images")} role="group" data-testid="comment-images">
      {images.map((image) => <CommentPicture key={image.id} {...shown} picture={image} beside={images} />)}
    </span>
  );
};
