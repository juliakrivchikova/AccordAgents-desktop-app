import { createContext, useContext, useEffect, useState } from "react";
import { ImageBrokenIcon, ImageIcon } from "@phosphor-icons/react";

import { isPicture, paperFileNamed } from "../../../shared/paperFiles";
import type { ArtifactFile } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";
import { CommentablePicture, PictureCommentsContext } from "../comments/commentable-picture";
import { AttachmentPanelContext } from "../files/file-panel-context";

/** The files of the paper on screen, for the pictures its text names. */
export const PaperFilesContext = createContext<{ conversationId: string; files: readonly ArtifactFile[] } | undefined>(undefined);

/** A tall picture (a phone's screen) takes no more of the text's height. */
const MAX_HEIGHT = 480;

interface Size {
  width: number;
  height: number;
}

const sizeOf = ({ width, height }: Partial<Size>): Size | undefined => (width && height ? { width, height } : undefined);
const isSameShape = (one: Size, other: Size): boolean => Math.abs(one.width / one.height - other.width / other.height) < 0.02;

/** A picture in its place in the text, by the name the text gives. */
export const PaperPicture = ({ name, label }: { name: string; label: string }): JSX.Element => {
  useLocale();
  const paper = useContext(PaperFilesContext);
  const file = paperFileNamed(paper?.files, name);
  if (!paper || !file || !isPicture(file)) {
    return <span className="paper-picture-missing"><ImageIcon size={16} aria-hidden /> {name} <small>{t("not in this paper")}</small></span>;
  }
  return <LoadedPicture key={file.id} conversationId={paper.conversationId} file={file} beside={paper.files} alt={label || file.filename} />;
};

const LoadedPicture = ({ conversationId, file, beside, alt }: { conversationId: string; file: ArtifactFile; beside: readonly ArtifactFile[]; alt: string }): JSX.Element => {
  useLocale();
  const { requestOpenAttachment } = useContext(AttachmentPanelContext);
  const comment = useContext(PictureCommentsContext);
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [size, setSize] = useState(() => sizeOf(file));

  useEffect(() => {
    let isCurrent = true;
    window.consensus.chatImagePreviewUrl({ conversationId, attachmentId: file.id })
      .then((url) => { if (isCurrent) setSrc(url); }, () => { if (isCurrent) setFailed(true); });
    return () => { isCurrent = false; };
  }, [conversationId, file.id, tries]);

  const open = (): void => {
    if (failed) {
      setFailed(false);
      setTries(tries + 1);
      return;
    }
    void requestOpenAttachment?.({ attachmentId: file.id, kind: "image", filename: file.filename, beside: beside.filter(isPicture) });
  };

  // Its place is kept while it loads. A photo's bytes may lie on their side: then its own shape is the right one.
  const settle = ({ naturalWidth: width, naturalHeight: height }: HTMLImageElement): void => {
    const natural = sizeOf({ width, height });
    if (natural && !(size && isSameShape(size, natural))) setSize(natural);
  };

  return (
    <CommentablePicture onComment={comment && ((drawn) => comment({ id: file.id, filename: file.filename }, drawn))}>
      <button
        type="button"
        className="paper-picture"
        aria-label={failed ? t("Load {name} again", { name: alt }) : t("Open {name}", { name: alt })}
        style={size && { width: Math.min(size.width, (MAX_HEIGHT * size.width) / size.height), aspectRatio: `${size.width} / ${size.height}` }}
        onClick={open}
      >
        {failed
          ? <span className="paper-picture-failed"><ImageBrokenIcon size={16} aria-hidden /> {t("Could not load {name}", { name: alt })}</span>
          : src && <img key={tries} src={src} alt={alt} draggable={false} onLoad={(event) => settle(event.currentTarget)} onError={() => setFailed(true)} />}
      </button>
    </CommentablePicture>
  );
};
