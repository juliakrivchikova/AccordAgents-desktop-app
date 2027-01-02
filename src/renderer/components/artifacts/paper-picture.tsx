import { createContext, useContext } from "react";
import { ImageIcon } from "@phosphor-icons/react";

import { isPicture, paperFileNamed } from "../../../shared/paperFiles";
import type { ArtifactFile } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";
import { CommentablePicture, PictureCommentsContext } from "../comments/commentable-picture";
import { AttachmentPanelContext } from "../files/file-panel-context";
import { PicturePress } from "../files/picture-press";

/** The files of the paper on screen, for the pictures its text names. */
export const PaperFilesContext = createContext<{ conversationId: string; files: readonly ArtifactFile[] } | undefined>(undefined);

/** A tall picture (a phone's screen) takes no more of the text's height. */
const MAX_HEIGHT = "480px";

/** In the place of a picture the paper does not have. */
export const MissingPicture = ({ name }: { name: string }): JSX.Element => {
  useLocale();
  return <span className="paper-picture-missing"><ImageIcon size={16} aria-hidden /> {name} <small>{t("not in this paper")}</small></span>;
};

/** A picture in its place in the text, by the name the text gives. */
export const PaperPicture = ({ name, label }: { name: string; label: string }): JSX.Element => {
  const paper = useContext(PaperFilesContext);
  const file = paperFileNamed(paper?.files, name);
  if (!paper || !file || !isPicture(file)) return <MissingPicture name={name} />;
  return <LoadedPicture key={file.id} conversationId={paper.conversationId} file={file} beside={paper.files} alt={label || file.filename} />;
};

const LoadedPicture = ({ conversationId, file, beside, alt }: { conversationId: string; file: ArtifactFile; beside: readonly ArtifactFile[]; alt: string }): JSX.Element => {
  const { requestOpenAttachment } = useContext(AttachmentPanelContext);
  const comment = useContext(PictureCommentsContext);
  return (
    <CommentablePicture onComment={comment}>
      <PicturePress conversationId={conversationId} picture={file} alt={alt} maxHeight={MAX_HEIGHT} className="paper-picture"
        onOpen={() => void requestOpenAttachment?.({ attachmentId: file.id, kind: "image", filename: file.filename, beside: beside.filter(isPicture) })} />
    </CommentablePicture>
  );
};
