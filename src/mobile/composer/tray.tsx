import { FileIcon, XIcon } from "@phosphor-icons/react";
import { useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { base64Bytes } from "../../shared/sessionSnapshot";
import { IconButton } from "../kit/button";
import { StatusLine } from "../kit/status";
import type { PendingFile } from "../queue/entry";
import { sizeWords } from "../view/file-size";

interface FilesProps {
  files: readonly PendingFile[];
  /** More are being read. */
  isReading: boolean;
  onRemove: (file: PendingFile) => void;
}

/** In one line that is drawn sideways, and goes to what has just come into it. */
const Files = ({ files, isReading, onRemove }: FilesProps): JSX.Element => {
  const line = useRef<HTMLUListElement>(null);
  const count = files.length + Number(isReading);
  const last = useRef(count);
  useLayoutEffect(() => {
    if (count > last.current) line.current!.scrollLeft = line.current!.scrollWidth;
    last.current = count;
  }, [count]);
  return (
    <ul ref={line} aria-label="Attached files" className="flex touch-pan-x gap-1 overflow-x-auto overscroll-contain text-note">
      {files.map((file, index) => (
        <li key={`${index} ${file.filename}`} className="flex min-h-11 max-w-4/5 shrink-0 items-center rounded-ui-8 bg-ui-subtle">
          {file.kind === "file" ? (
            <span className="flex min-w-0 items-center gap-2 ps-2">
              <FileIcon size={20} aria-hidden className="shrink-0 text-ui-text-2" />
              <span dir="auto" className="truncate">{file.filename}</span>
              <span className="shrink-0 text-caption text-quiet">{sizeWords(base64Bytes(file.dataBase64))}</span>
            </span>
          ) : <img src={`data:${file.mimeType};base64,${file.dataBase64}`} alt={file.filename} className="size-11 shrink-0 rounded-ui-6 object-cover" />}
          <IconButton icon={XIcon} label={`Remove ${file.filename}`} onClick={() => onRemove(file)} />
        </li>
      ))}
      {isReading && <li className="flex min-h-11 shrink-0 items-center px-2"><StatusLine mark="busy">Reading files</StatusLine></li>}
    </ul>
  );
};

interface TrayProps extends FilesProps {
  /** Why something did not go: hers to take away. */
  problem?: string;
  onDismiss: () => void;
  /** Why it cannot be sent as it stands. */
  blocked?: string;
  className?: string;
}

/** What stands over the words of a message: what is wrong with it, and what goes with it. It never takes the room of the words: more than a fifth of the screen scrolls here. */
export const Tray = ({ problem, onDismiss, blocked, className, ...files }: TrayProps): JSX.Element | null => {
  const hasFiles = files.files.length > 0 || files.isReading;
  if (!problem && !blocked && !hasFiles) return null;
  return (
    <div className={cn("phone-scroll max-h-[max(44px,22cqh)]", className)}>
      {problem ? (
        <div className="flex items-start">
          <div className="min-w-0 flex-1 py-2.5 ps-2"><StatusLine tone="danger"><span className="whitespace-pre-line">{problem}</span></StatusLine></div>
          <IconButton icon={XIcon} label="Dismiss" onClick={onDismiss} />
        </div>
      ) : blocked && <div className="px-2 py-2.5"><StatusLine>{blocked}</StatusLine></div>}
      {hasFiles && <Files {...files} />}
    </div>
  );
};
