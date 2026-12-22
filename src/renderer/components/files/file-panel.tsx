import type { CSSProperties, KeyboardEventHandler, ReactNode } from "react";
import { ArrowLeftIcon, XIcon } from "@phosphor-icons/react";

import { fileBasename } from "../../../shared/filePreview";
import type { LocalFileOpenAction } from "../../../shared/types";
import type { PanelAttachmentTarget, PanelFileTarget } from "../artifacts/use-artifacts";
import { useArtifactsPanelResize } from "../artifacts/use-artifacts-panel-resize";
import { CopyButton, IconButton, type SharedSidePanelResize } from "../primitives";
import { FileOpenMenu } from "./file-open-menu";
import { FilePanelBody } from "./file-panel-body";
import { FilePanelToolbar, type FileChangeStep } from "./file-panel-toolbar";
import { ImageViewer } from "./image-viewer";
import { useFileDocument, type FileDocument } from "./use-file-document";
import { useFilePanelMode } from "./use-file-panel-mode";

export interface PanelBackAction {
  label: string;
  onClick: () => void;
}

export function PanelFrame(props: {
  title: string;
  subtitle?: string;
  copyText?: string;
  /** At the end of the subtitle's line (the project tree's branch). */
  subtitleEnd?: ReactNode;
  /** A line of its own in place of the subtitle (a file's path bar in the project tree). */
  pathBar?: ReactNode;
  closeLabel?: string;
  status?: string;
  actions?: JSX.Element;
  /** In place of the title (the browser's tabs). */
  header?: ReactNode;
  back?: PanelBackAction;
  sharedResize?: SharedSidePanelResize;
  onClose: () => void;
  /** Keys pressed anywhere in the panel, its title row included. */
  onKeyDown?: KeyboardEventHandler;
  children: JSX.Element;
}): JSX.Element {
  const ownResize = useArtifactsPanelResize();
  const panelWidth = props.sharedResize?.width ?? ownResize.panelWidth;
  const resizing = props.sharedResize?.isResizing ?? ownResize.resizing;
  const limits = props.sharedResize?.limits ?? ownResize.limits;
  const startResize = props.sharedResize?.startResize ?? ownResize.startResize;
  const resizeWithKeyboard = props.sharedResize?.resizeWithKeyboard ?? ownResize.resizeWithKeyboard;
  const resetWidth = props.sharedResize?.resetWidth ?? ownResize.resetWidth;
  return (
    <div
      ref={ownResize.panelRef}
      className="artifacts-panel file-panel"
      data-resizing={resizing ? "true" : undefined}
      data-testid="file-panel"
      style={{ width: `${panelWidth}px` } as CSSProperties}
      onKeyDown={props.onKeyDown}
    >
      <div
        className="artifacts-panel-resizer"
        role="separator"
        tabIndex={0}
        aria-label="Resize file panel"
        aria-orientation="vertical"
        aria-valuemin={limits.min}
        aria-valuemax={limits.max}
        aria-valuenow={panelWidth}
        title="Resize file panel"
        onPointerDown={startResize}
        onKeyDown={resizeWithKeyboard}
        onDoubleClick={resetWidth}
      />
      <div data-titlebar className="artifacts-panel-header file-panel-header">
        {props.back && (
          <IconButton label={props.back.label} tooltip={props.back.label} icon={ArrowLeftIcon} onClick={props.back.onClick} />
        )}
        {props.header ?? (
          <div className="artifacts-panel-title-block file-panel-title-block">
            <h3 className="artifacts-panel-title" title={props.subtitle ?? props.title}>
              <span>{props.title}</span>
            </h3>
          </div>
        )}
        {props.status && <span className="file-panel-status">{props.status}</span>}
        {props.actions}
        <IconButton label={props.closeLabel ?? "Close file"} icon={XIcon} onClick={props.onClose} />
      </div>
      {props.pathBar ?? (props.subtitle && (
        // The header row has the app's fixed title height, so the path gets its own line.
        <div className="file-panel-subtitle">
          {/* The end of a long path stays visible; bdi keeps its slashes in order. */}
          <span title={props.subtitle}><bdi>{props.subtitle}</bdi></span>
          {props.copyText && <CopyButton text={props.copyText} label="Copy path" size="xs" />}
          {props.subtitleEnd}
        </div>
      ))}
      <div className="file-panel-body">{props.children}</div>
    </div>
  );
}

function saveStatus(document: FileDocument): string | undefined {
  const buffer = document.buffer;
  if (!buffer || !document.preview?.editable) return undefined;
  if (buffer.conflict) return "Not saved";
  if (document.saving) return "Saving…";
  if (buffer.error) return "Not saved";
  return buffer.dirty ? "Edited" : "Saved";
}

function FileNotices(props: { document: FileDocument; isAttachment?: boolean }): JSX.Element | null {
  const { document, isAttachment } = props;
  const buffer = document.buffer;
  const preview = document.preview;
  const notices: JSX.Element[] = [];
  if (buffer?.conflict === "deleted" || (document.deleted && buffer?.dirty)) {
    notices.push(
      <div key="deleted" className="file-panel-banner" role="alert">
        <span>This file was deleted on disk. Your text is still here.</span>
        <CopyButton text={buffer?.text ?? ""} label="Copy text" />
      </div>
    );
  } else if (buffer?.conflict) {
    notices.push(
      <div key="conflict" className="file-panel-banner" role="alert" data-testid="file-conflict-banner">
        <span>This file changed on disk while you were editing it.</span>
        <button type="button" className="file-viewer-text-button" onClick={() => void document.keepMine()}>Keep mine</button>
        <button type="button" className="file-viewer-text-button" onClick={() => void document.takeDiskVersion()}>Use the file on disk</button>
      </div>
    );
  } else if (document.deleted) {
    notices.push(<p key="gone" className="file-panel-note" role="status">This file was deleted on disk.</p>);
  }
  if (buffer?.restored && !buffer.conflict) {
    notices.push(
      <div key="restored" className="file-panel-banner" role="status">
        <span>Unsaved edits from your last session.</span>
        <button type="button" className="file-viewer-text-button" onClick={document.saveNow}>Save</button>
        <button type="button" className="file-viewer-text-button" onClick={() => void document.takeDiskVersion()}>Discard</button>
      </div>
    );
  }
  if (buffer?.error && !buffer.conflict) {
    notices.push(<p key="error" className="file-panel-note" role="alert">Could not save: {buffer.error}</p>);
  }
  if (preview && !preview.editable && preview.readOnlyReason && !preview.tooLarge) {
    notices.push(
      <p key="readonly" className="file-panel-note">
        {isAttachment
          ? (preview.truncated ? "Attached file, read-only. Only its start is shown." : "Attached file, read-only.")
          : preview.readOnlyReason}
      </p>
    );
  }
  return notices.length ? <div className="file-panel-notices">{notices}</div> : null;
}

/** A local file in the side panel. */
export function FilePanel(props: {
  conversationId: string;
  target: PanelFileTarget;
  onClose: () => void;
  back?: PanelBackAction;
  sharedResize?: SharedSidePanelResize;
  /** Opens the file the OS way (the same as a link click with an OS choice). */
  openOutside: (target: { path: string; line?: number; column?: number }, action: LocalFileOpenAction) => void;
  /** Opened from a reply's changes: which of them, and the way to the others. */
  change?: FileChangeStep;
  /** Opened from the project tree: its path bar in place of the path. */
  pathBar?: ReactNode;
}): JSX.Element {
  const document = useFileDocument(props.conversationId, props.target.path);
  const view = useFilePanelMode(document, props.target.line, props.change?.file);
  const preview = document.preview;
  const outsideTarget = { path: preview?.absolutePath ?? props.target.path, line: props.target.line, column: props.target.column };
  const title = props.target.displayTitle ?? fileBasename(preview?.realPath ?? props.target.path);
  return (
    <PanelFrame
      title={title}
      subtitle={props.target.displayTitle ? undefined : (preview?.absolutePath ?? props.target.path)}
      copyText={props.target.displayTitle ? undefined : (preview?.absolutePath ?? props.target.path)}
      pathBar={props.pathBar}
      status={saveStatus(document)}
      back={props.back}
      sharedResize={props.sharedResize}
      onClose={props.onClose}
      actions={(
        <FileOpenMenu
          label={`Open ${title} in…`}
          testId="file-panel-open-in"
          onSelect={(action) => {
            if (action !== "panel") props.openOutside(outsideTarget, action);
          }}
        />
      )}
    >
      <div className="file-panel-content">
        <FilePanelToolbar modes={view.modes} mode={view.mode} onMode={view.setMode} change={props.change} />
        {/* A file the change deleted is not on disk: that is the change, not a problem to report. */}
        {props.change?.file.status !== "deleted" && <FileNotices document={document} isAttachment={Boolean(props.target.displayTitle)} />}
        <FilePanelBody
          document={document}
          mode={view.mode}
          line={props.target.line}
          column={props.target.column}
          change={props.change?.file}
          original={view.original}
        />
      </div>
    </PanelFrame>
  );
}

/** An image attached to a message, in the side panel. */
export function AttachmentPanel(props: {
  target: PanelAttachmentTarget;
  onOpenOutside?: (action: LocalFileOpenAction) => void;
  onClose: () => void;
  back?: PanelBackAction;
  sharedResize?: SharedSidePanelResize;
}): JSX.Element {
  return (
    <PanelFrame
      title={props.target.filename}
      subtitle={props.target.description}
      back={props.back}
      sharedResize={props.sharedResize}
      onClose={props.onClose}
      actions={props.onOpenOutside ? (
        <FileOpenMenu
          label={`Open ${props.target.filename} in…`}
          testId="attachment-panel-open-in"
          onSelect={(action) => {
            if (action !== "panel") props.onOpenOutside?.(action);
          }}
        />
      ) : undefined}
    >
      <ImageViewer src={props.target.dataUrl} alt={props.target.filename} />
    </PanelFrame>
  );
}
