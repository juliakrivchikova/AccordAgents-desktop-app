import { createContext, memo, useContext } from "react";
import { ArrowSquareOutIcon, CodeIcon, FolderOpenIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { t, useLocale } from "@/renderer/lib/i18n";
import { FILE_EDITOR_LABELS } from "../../../shared/fileEditors";
import type { RepoFileOpenAction } from "../../../shared/types";
import {
  CLOUD_FILE_LINK_TITLE,
  FileLinkAuthorContext,
  FilePanelOriginContext,
  type ChatAttachmentOpenItem
} from "../files/file-panel-context";
import { useFileOpenTargets } from "../files/use-file-open-targets";
import { SidePanelIcon } from "../primitives";

export interface FileLinkRef {
  path: string;
  absolutePath?: string;
  insideWorkspace?: boolean;
  line?: number;
  column?: number;
  /** Clicked inside this thread; the panel offers to go back to it. */
  returnThreadRootId?: string;
  /** A kind the side panel does not show (the chooser then offers only outside opens). */
  panelCannotShow?: boolean;
  /** Pressed in a window without a side panel (a paper's own). */
  hasNoPanel?: boolean;
  /** Set when choosing how to open a verified chat attachment. */
  attachment?: ChatAttachmentOpenItem;
  /** Opened from the project files tree: the side panel shows it there, in place of the tree. */
  inProjectFiles?: boolean;
}

// Provided by the chat view so file links inside rendered markdown can request an open action.
// When absent (e.g. the review view), file links render as static, non-clickable text.
export const LocalFileLinkContext = createContext<{
  conversationId?: string;
  requestOpenFile?: (ref: FileLinkRef) => void;
}>({});

function fileLinkTitle(ref: FileLinkRef): string {
  if (ref.line && ref.column) {
    return `${ref.path}:${ref.line}:${ref.column}`;
  }
  if (ref.line) {
    return `${ref.path}:${ref.line}`;
  }
  return ref.path;
}

export function FileLink({
  path,
  label,
  line,
  column,
  variant
}: FileLinkRef & { label: string; variant?: "inline-code" }): JSX.Element {
  useLocale();
  const { requestOpenFile } = useContext(LocalFileLinkContext);
  const { cloud } = useContext(FileLinkAuthorContext);
  const { threadRootId } = useContext(FilePanelOriginContext);
  const ref: FileLinkRef = { path, line, column, returnThreadRootId: threadRootId };
  const className = variant === "inline-code"
    ? "message-link file-link file-link-inline-code"
    : "message-link file-link";

  // A member on a cloud machine names a file on that machine: it does not open here.
  if (!requestOpenFile || cloud) {
    return (
      <span
        className={variant === "inline-code" ? "file-link file-link-static file-link-inline-code" : "file-link file-link-static"}
        title={cloud ? `${fileLinkTitle(ref)}\n${t(CLOUD_FILE_LINK_TITLE)}` : fileLinkTitle(ref)}
        data-cloud-file-link={cloud ? "true" : undefined}
      >
        {label}
      </span>
    );
  }

  return (
    <a
      className={className}
      role="button"
      tabIndex={0}
      title={fileLinkTitle(ref)}
      onClick={(event) => {
        event.preventDefault();
        requestOpenFile(ref);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          requestOpenFile(ref);
        }
      }}
    >
      {label}
    </a>
  );
}

export const LocalFileOpenChooser = memo(function LocalFileOpenChooser(props: {
  fileRef?: FileLinkRef | null;
  open: boolean;
  onChoose: (action: RepoFileOpenAction) => void;
  onOpenChange: (open: boolean) => void;
}): JSX.Element {
  useLocale();
  const targets = useFileOpenTargets(props.open);
  const isAttachment = Boolean(props.fileRef?.attachment);
  const isOutsideWorkspace = !isAttachment && props.fileRef?.insideWorkspace === false;
  const displayPath = props.fileRef?.attachment?.filename
    ?? (isOutsideWorkspace
      ? props.fileRef?.absolutePath ?? props.fileRef?.path ?? ""
      : props.fileRef?.path ?? "");
  const [howBefore, howAfter = ""] = t("How should AccordAgents open {file}?").split("{file}");

  const openButton = (
    <Button variant="outline" onClick={() => props.onChoose("open")}>
      <ArrowSquareOutIcon size={16} />
      {t("Open with default app")}
    </Button>
  );
  const revealButton = (
    <Button variant="outline" onClick={() => props.onChoose("reveal")}>
      <FolderOpenIcon size={16} />
      {t(targets.revealLabel)}
    </Button>
  );
  const panelButton = (
    <Button variant="outline" onClick={() => props.onChoose("panel")}>
      <SidePanelIcon size={16} />
      {t("Open in side panel")}
    </Button>
  );

  // Always render the Dialog and drive it by `open` so Radix owns the close lifecycle (exit
  // animation + body pointer-events/focus cleanup). Radix skips the portal entirely while
  // closed, so an absent `fileRef` is harmless. Do not unmount this by nulling `fileRef`.
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Open file")}</DialogTitle>
          <DialogDescription>
            {howBefore}<code>{displayPath}</code>{howAfter}{" "}
            {isOutsideWorkspace
              ? t("This file is outside the selected workspace.")
              : props.fileRef?.panelCannotShow
                ? t("The side panel does not show this kind of file.")
                : t("You can change the default in Settings.")}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          {!props.fileRef?.panelCannotShow && !props.fileRef?.hasNoPanel && panelButton}
          {isOutsideWorkspace ? revealButton : openButton}
          {isOutsideWorkspace ? openButton : revealButton}
          {targets.editors.map((editorId) => (
            <Button key={editorId} variant="outline" onClick={() => props.onChoose(editorId)}>
              <CodeIcon size={16} />
              {t("Open in {editor}", { editor: FILE_EDITOR_LABELS[editorId] })}
            </Button>
          ))}
        </div>
        <p className="text-ui-12 text-ui-text-3">
          {t("To change the default app for this file type, reveal it in your file manager and update the system Open with setting.")}
        </p>
      </DialogContent>
    </Dialog>
  );
});
