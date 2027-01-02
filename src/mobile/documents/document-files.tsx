import { ImageIcon } from "@phosphor-icons/react";
import { createContext, useContext } from "react";
import { isPicture, listedFiles, paperFileNamed } from "../../shared/paperFiles";
import type { ArtifactFile } from "../../shared/types";
import { FileParts, FilePicture } from "../chat/message-files";

/** The files of the document on screen, for the pictures its text names. */
export const DocumentFilesContext = createContext<{ chatId: string; files: readonly ArtifactFile[] }>({ chatId: "", files: [] });

/** What the texts of a comparison show: the files of the newer one, and those only the other still has. */
export const filesOf = (now: readonly ArtifactFile[] = [], before: readonly ArtifactFile[] = []): ArtifactFile[] => [...now, ...before.filter(({ id }) => !now.some((file) => file.id === id))];

export const drawPicture = (name: string): JSX.Element => <DocumentPicture name={name} />;

/** In its place in the text, by the name the text gives. */
const DocumentPicture = ({ name }: { name: string }): JSX.Element => {
  const { chatId, files } = useContext(DocumentFilesContext);
  const file = paperFileNamed(files, name);
  return file && isPicture(file) ? <FilePicture place="text" file={file} chatId={chatId} /> : <MissingPicture name={name} />;
};

/** In the place of a picture the document does not have. */
export const MissingPicture = ({ name }: { name: string }): JSX.Element => (
  <span className="inline-flex max-w-full items-center gap-1.5 rounded-ui-8 border border-dashed border-ui-border px-2.5 py-1.5 align-middle text-note text-quiet wrap-anywhere">
    <ImageIcon size={16} aria-hidden className="shrink-0" />{name}<span className="shrink-0 text-caption">not in this paper</span>
  </span>
);

/** What goes with a document, under its text: its files, but for the pictures that stand in the text. */
export const DocumentFiles = ({ text }: { text: string }): JSX.Element | null => {
  const { chatId, files } = useContext(DocumentFilesContext);
  const listed = listedFiles(text, files).map((file) => ({ file, chatId }));
  if (listed.length === 0) return null;
  return (
    <section className="flex flex-col gap-2 border-t border-ui-border pt-3" aria-label="Attachments">
      <h2 className="text-heading">Attachments</h2>
      <FileParts pictures={listed.filter(({ file }) => isPicture(file))} others={listed.filter(({ file }) => !isPicture(file))} />
    </section>
  );
};
