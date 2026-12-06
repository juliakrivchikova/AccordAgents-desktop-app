import { fileChangeTotals } from "../../../shared/fileChanges";
import type { ChatFileChanges } from "../../../shared/types";
import type { SharedSidePanelResize } from "../primitives";
import { FileChangeCounts, FileChangeIcon, FileChangeTag, fileChangeName } from "./file-change-parts";
import { fileChangesLabel } from "./file-changes-card";
import { RecordedChange } from "./file-panel-body";
import { PanelFrame, type PanelBackAction } from "./file-panel";
import { FilePanelToolbar, type FileChangeStep } from "./file-panel-toolbar";

export const CLOUD_CHANGE_NOTE = "This file is on the member's cloud machine. This is the change as the reply recorded it.";

/** Review: every file a reply changed, one under another, as the reply
 *  recorded the change. A file's name opens it at its change. */
export const FileChangesReviewPanel = (props: {
  changes: ChatFileChanges;
  onOpenFile: (path: string) => void;
  onClose: () => void;
  back?: PanelBackAction;
  sharedResize?: SharedSidePanelResize;
}): JSX.Element => {
  const totals = fileChangeTotals(props.changes);
  return (
    <PanelFrame title={fileChangesLabel(totals.files)} back={props.back} sharedResize={props.sharedResize} onClose={props.onClose}>
      <div className="file-panel-content file-review" data-testid="file-changes-review">
        <div className="file-panel-toolbar">
          <FileChangeCounts additions={totals.additions} deletions={totals.deletions} />
        </div>
        <div className="file-review-files">
          {props.changes.files.map((file) => {
            const { name, folder } = fileChangeName(file);
            return (
              <section key={file.path} className="file-review-file">
                <button type="button" className="file-review-head" onClick={() => props.onOpenFile(file.path)}>
                  <FileChangeIcon name={name} />
                  <span className="file-changes-name" data-status={file.status}>{name}</span>
                  <FileChangeTag status={file.status} />
                  <span className="file-changes-folder"><bdi>{folder}</bdi></span>
                  <FileChangeCounts additions={file.additions} deletions={file.deletions} />
                </button>
                <RecordedChange change={file} />
              </section>
            );
          })}
          {props.changes.omittedFiles ? <p className="file-panel-note">And {props.changes.omittedFiles} more files, not kept with the reply.</p> : null}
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
        <RecordedChange change={file} note={CLOUD_CHANGE_NOTE} />
      </div>
    </PanelFrame>
  );
};
