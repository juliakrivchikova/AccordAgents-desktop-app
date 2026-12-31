import { useContext, useRef, useState } from "react";
import { DownloadSimpleIcon, PlusIcon, XIcon } from "@phosphor-icons/react";
import { toast } from "sonner";

import { Delayed } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { isPicture, listedFiles } from "../../../shared/paperFiles";
import type { ArtifactFile } from "../../../shared/types";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { formatBytes } from "../chat/chat-format";
import { AttachmentPanelContext } from "../files/file-panel-context";
import { FileTypeIcon } from "../files/file-type-icon";
import { IconButton } from "../primitives";
import { PaperFilesContext } from "./paper-picture";
import type { AddingFile } from "./use-paper-files";

/** The button that adds files: what the User picks in the system's window. */
export const FilePicker = ({ accept, onPick, children }: {
  accept?: string;
  onPick: (files: File[]) => void;
  children: (open: () => void) => JSX.Element;
}): JSX.Element => {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" multiple hidden accept={accept} onChange={({ currentTarget }) => {
        const files = Array.from(currentTarget.files ?? []);
        currentTarget.value = "";
        if (files.length) onPick(files);
      }} />
      {children(() => input.current?.click())}
    </>
  );
};

const FileRow = ({ file, onRemove }: { file: ArtifactFile; onRemove?: (fileId: string) => void }): JSX.Element => {
  useLocale();
  const { requestOpenAttachment } = useContext(AttachmentPanelContext);
  const paper = useContext(PaperFilesContext);
  const [saving, setSaving] = useState(false);
  const { id, filename, sizeBytes } = file;

  const open = (): void => void requestOpenAttachment?.(isPicture(file)
    ? { attachmentId: id, kind: "image", filename, beside: paper?.files.filter(isPicture) }
    : { attachmentId: id, kind: "file", filename });
  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      await window.consensus.saveArtifactFile({ conversationId: paper?.conversationId ?? "", attachmentId: id });
    } catch (cause) {
      toast.error(tMessage(cleanIpcError(cause)) || t("Could not save the file."));
    }
    setSaving(false);
  };

  const name = <><FileTypeIcon name={filename} size={16} /><span>{filename}</span></>;
  return (
    <li className="paper-file">
      {onRemove ? <span className="paper-file-name">{name}</span> : <button type="button" className="paper-file-name" onClick={open}>{name}</button>}
      <small>{formatBytes(sizeBytes)}</small>
      {onRemove
        ? <IconButton size="xs" icon={XIcon} label={t("Remove {name}", { name: filename })} tooltip={t("Remove")} onClick={() => onRemove(id)} />
        : <IconButton size="xs" icon={DownloadSimpleIcon} label={t("Download {name}", { name: filename })} tooltip={t("Download")} disabled={saving} onClick={() => void save()} />}
    </li>
  );
};

/** What goes with a paper, under its text: its files, but for the pictures that stand in the text. */
export const PaperFilesList = ({ content, files, adding, onAdd, onRemove }: {
  content: string;
  files: readonly ArtifactFile[];
  adding: readonly AddingFile[];
  onAdd?: (files: File[]) => void;
  /** While the paper is edited: its files are taken out here, not opened. */
  onRemove?: (fileId: string) => void;
}): JSX.Element | null => {
  useLocale();
  const listed = listedFiles(content, files);
  if (!listed.length && !onAdd) return null;
  return (
    <section className="paper-files" aria-label={t("Attachments")}>
      {listed.length > 0 && <h5>{t("Attachments")}</h5>}
      <ul>
        {listed.map((file) => <FileRow key={file.id} file={file} onRemove={onRemove} />)}
        {adding.map(({ id, filename }) => (
          <Delayed key={id}>
            <li className="paper-file">
              <span className="paper-file-name"><FileTypeIcon name={filename} size={16} /><span>{filename}</span></span>
              <Spinner size={12} label={t("Adding")} />
            </li>
          </Delayed>
        ))}
      </ul>
      {onAdd && <FilePicker onPick={onAdd}>{(open) => <button type="button" className="task-add" onClick={open}><PlusIcon size={12} aria-hidden /> {t("Add files")}</button>}</FilePicker>}
    </section>
  );
};
