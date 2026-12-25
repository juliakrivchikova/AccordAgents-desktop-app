import { FileIcon, XIcon } from "@phosphor-icons/react";
import { IconButton } from "../kit/button";
import { StatusLine } from "../kit/status";
import type { PendingFile } from "../queue/entry";

interface FileTrayProps {
  files: readonly PendingFile[];
  /** More are being read. */
  reading: boolean;
  onRemove: (file: PendingFile) => void;
}

/** What goes with the message, in one line above its words that is drawn sideways. */
export const FileTray = ({ files, reading, onRemove }: FileTrayProps): JSX.Element => (
  <ul aria-label="Attached files" className="flex touch-pan-x gap-1 overflow-x-auto overscroll-contain text-note">
    {files.map((file, index) => (
      <li key={`${index} ${file.filename}`} className="flex min-h-11 max-w-4/5 shrink-0 items-center rounded-ui-8 bg-ui-subtle">
        {file.kind === "file"
          ? <span className="flex min-w-0 items-center gap-2 ps-2"><FileIcon size={20} aria-hidden className="shrink-0 text-ui-text-2" /><span dir="auto" className="truncate">{file.filename}</span></span>
          : <img src={`data:${file.mimeType};base64,${file.dataBase64}`} alt={file.filename} className="size-11 shrink-0 rounded-ui-6 object-cover" />}
        <IconButton icon={XIcon} label={`Remove ${file.filename}`} onClick={() => onRemove(file)} />
      </li>
    ))}
    {reading && <li className="flex min-h-11 shrink-0 items-center px-2"><StatusLine mark="busy">Reading files</StatusLine></li>}
  </ul>
);
