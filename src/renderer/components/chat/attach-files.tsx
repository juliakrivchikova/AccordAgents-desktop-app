import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { PaperclipIcon } from "@phosphor-icons/react";

import { useLocale } from "@/renderer/lib/i18n";
import { IconButton } from "../primitives";
import { extractDroppedFiles, type useChatComposerImages } from "./use-chat-composer-images";

type AddFiles = ReturnType<typeof useChatComposerImages>["addFiles"];

interface AttachFilesButtonProps {
  /** In the User's language. */
  label: string;
  /** The types the file dialog offers; none, all. */
  accept?: string;
  disabled?: boolean;
  addFiles: AddFiles;
}

/** The paperclip of a composer: picks files from the disk. */
export const AttachFilesButton = ({ label, accept, disabled, addFiles }: AttachFilesButtonProps): JSX.Element => {
  useLocale();
  const field = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={field}
        type="file"
        multiple
        hidden
        accept={accept}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void addFiles(files);
        }}
      />
      <IconButton label={label} tooltip={label} icon={PaperclipIcon} disabled={disabled} onClick={() => field.current?.click()} />
    </>
  );
};

/** What takes files dropped on a composer (`target`, its frame) or pasted into its text. */
export function useDroppedFiles(addFiles: AddFiles): {
  target: Pick<JSX.IntrinsicElements["div"], "onDragOver" | "onDragLeave" | "onDrop"> & { "data-drag-over"?: "true" };
  onPaste: (event: ClipboardEvent) => void;
} {
  const [isOver, setOver] = useState(false);
  const take = (event: ClipboardEvent | DragEvent, data: DataTransfer): void => {
    const { files, directoryNames } = extractDroppedFiles(data);
    if (files.length === 0 && directoryNames.length === 0) return;
    event.preventDefault();
    void addFiles(files, directoryNames);
  };
  return {
    target: {
      "data-drag-over": isOver ? "true" : undefined,
      onDragOver: (event) => {
        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
        event.preventDefault();
        setOver(true);
      },
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (event) => {
        setOver(false);
        take(event, event.dataTransfer);
      }
    },
    onPaste: (event) => take(event, event.clipboardData)
  };
}
