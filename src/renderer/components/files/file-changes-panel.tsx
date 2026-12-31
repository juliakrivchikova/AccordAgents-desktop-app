import { useMemo, useState, type MouseEvent } from "react";
import { ArrowSquareOutIcon, CaretRightIcon } from "@phosphor-icons/react";

import { Fold } from "@/components/ui/fold";
import { fileChangeTotals } from "../../../shared/fileChanges";
import type { ChatFileChange, ChatFileChanges } from "../../../shared/types";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { CommentedChange } from "../comments/use-file-comments";
import { IconButton, type SharedSidePanelResize } from "../primitives";
import { FileChangeCounts, FileChangeIcon, FileChangeTag, fileChangeName } from "./file-change-parts";
import { fileChangesLabel } from "./file-changes-card";
import { RecordedChange } from "./file-panel-body";
import { PanelFrame, type PanelBackAction } from "./file-panel";
import { FilePanelToolbar, type FileChangeStep } from "./file-panel-toolbar";
import { patchRows } from "./recorded-patch-view";

export const CLOUD_CHANGE_NOTE = "This file is on the member's cloud machine. This is the change as the reply recorded it.";

/** Rows Review shows at first, about a screen: files open from the top until
 *  this many of their rows show; the file where they run out shows its first
 *  rows and "N more lines", the files after it start folded, as the approved
 *  mockup draws it (2026-12-06). A file opened by hand shows as many. */
export const REVIEW_ROWS = 23;

/** How each file first shows in Review: open with at most this many rows, or folded (null). */
export function reviewRowLimits(rowCounts: readonly number[], budget: number = REVIEW_ROWS): (number | null)[] {
  let left = budget;
  return rowCounts.map((rows) => {
    if (left <= 0) return null;
    const limit = left;
    left -= rows;
    return limit;
  });
}

const ReviewFile = (props: {
  file: ChatFileChange;
  of: CommentedChange;
  rowLimit: number | null;
  open: boolean;
  onToggle: () => void;
  onOpenFile: (path: string) => void;
}): JSX.Element => {
  useLocale();
  const { file } = props;
  const { name, folder } = fileChangeName(file);
  const openFile = (event: MouseEvent) => {
    event.stopPropagation();
    props.onOpenFile(file.path);
  };
  return (
    <section className="file-review-file" data-open={props.open ? "true" : undefined}>
      {/* The whole head folds the file; its name and the arrow open it. */}
      <div className="file-review-head" onClick={props.onToggle}>
        <IconButton
          size="xs"
          label={props.open ? t("Fold {name}", { name }) : t("Show the change in {name}", { name })}
          icon={CaretRightIcon}
          iconClassName="file-review-caret"
          aria-expanded={props.open}
          onClick={(event) => { event.stopPropagation(); props.onToggle(); }}
        />
        <FileChangeIcon name={name} />
        <button type="button" className="file-review-name file-changes-name" data-status={file.status} onClick={openFile}>{name}</button>
        <FileChangeTag status={file.status} />
        <span className="file-changes-folder"><bdi>{folder}</bdi></span>
        <FileChangeCounts additions={file.additions} deletions={file.deletions} />
        <IconButton size="xs" label={t("Open file")} tooltip={t("Open file")} icon={ArrowSquareOutIcon} onClick={openFile} />
      </div>
      <Fold open={props.open} motion="fade"><RecordedChange change={file} of={props.of} rowLimit={props.rowLimit ?? REVIEW_ROWS} /></Fold>
    </section>
  );
};

/** Review: every file a reply changed, one under another, as the reply
 *  recorded the change; each folds. A file's name opens it at its change. */
export const FileChangesReviewPanel = (props: {
  changes: ChatFileChanges;
  /** The reply that made them. */
  of: CommentedChange;
  /** Who made the change and when: "board · 14:32". */
  byline?: string;
  onOpenFile: (path: string) => void;
  onClose: () => void;
  back?: PanelBackAction;
  sharedResize?: SharedSidePanelResize;
}): JSX.Element => {
  useLocale();
  const totals = fileChangeTotals(props.changes);
  const limits = useMemo(
    () => reviewRowLimits(props.changes.files.map((file) => patchRows(file.patch).reduce((sum, rows) => sum + rows.length, 0))),
    [props.changes.files]
  );
  // What the User folded or opened by hand, over how the file first shows.
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  return (
    <PanelFrame
      title={fileChangesLabel(totals.files)}
      subtitle={props.byline}
      actions={<span className="file-review-totals"><FileChangeCounts additions={totals.additions} deletions={totals.deletions} /></span>}
      back={props.back}
      sharedResize={props.sharedResize}
      onClose={props.onClose}
    >
      <div className="file-panel-content file-review" data-testid="file-changes-review">
        <div className="file-review-files">
          {props.changes.files.map((file, index) => {
            const rowLimit = limits[index] ?? null;
            const open = toggled.get(file.path) ?? rowLimit !== null;
            return (
              <ReviewFile
                key={file.path}
                file={file}
                of={props.of}
                rowLimit={rowLimit}
                open={open}
                onToggle={() => setToggled((current) => new Map(current).set(file.path, !open))}
                onOpenFile={props.onOpenFile}
              />
            );
          })}
          {props.changes.omittedFiles ? (
            <p className="file-panel-note">{t("And {count} more files, not kept with the reply.", { count: props.changes.omittedFiles })}</p>
          ) : null}
        </div>
      </div>
    </PanelFrame>
  );
};

/** A file a cloud member changed: it is on that member's machine, so the
 *  panel shows the change as the reply recorded it (read-only), with the
 *  way to the reply's other files. */
export const RecordedFilePanel = (props: {
  change: FileChangeStep;
  onClose: () => void;
  back?: PanelBackAction;
  sharedResize?: SharedSidePanelResize;
}): JSX.Element => {
  useLocale();
  const { file } = props.change;
  return (
    <PanelFrame
      title={fileChangeName(file).name}
      subtitle={file.path}
      copyText={file.path}
      back={props.back}
      sharedResize={props.sharedResize}
      onClose={props.onClose}
    >
      <div className="file-panel-content">
        <FilePanelToolbar modes={["changes"]} mode="changes" onMode={() => undefined} change={props.change} />
        <RecordedChange change={file} of={props.change.of} note={t(CLOUD_CHANGE_NOTE)} />
      </div>
    </PanelFrame>
  );
};
