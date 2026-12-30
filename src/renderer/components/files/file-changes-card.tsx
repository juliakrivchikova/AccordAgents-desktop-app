import { useContext, useState } from "react";
import { CaretRightIcon, GitDiffIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { fileChangeTotals } from "../../../shared/fileChanges";
import type { ChatFileChanges } from "../../../shared/types";
import { t, useLocale } from "@/renderer/lib/i18n";
import { FileChangeCounts, FileChangeIcon, FileChangeTag, fileChangeName } from "./file-change-parts";
import { FileChangesPanelContext, FilePanelOriginContext } from "./file-panel-context";

export function fileChangesLabel(count: number): string {
  return count === 1 ? t("1 file changed") : t("{count} files changed", { count });
}

/**
 * The files a member's turn changed, under its reply (as Antigravity, Codex
 * and Orca show a turn's changes): folded to "N files changed +A −D", open to
 * one row per file. A row opens the file in the side panel at its changes;
 * Review opens all of them one under another.
 */
export const FileChangesCard = (props: { messageId: string; changes: ChatFileChanges }): JSX.Element => {
  useLocale();
  const { openFileChange, openChangesReview } = useContext(FileChangesPanelContext);
  const { threadRootId } = useContext(FilePanelOriginContext);
  const [open, setOpen] = useState(false);
  const totals = fileChangeTotals(props.changes);
  return (
    <section className="file-changes-card" data-testid="file-changes-card" data-open={open ? "true" : "false"}>
      <div className="file-changes-head">
        <button type="button" className="file-changes-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="file-changes-label">{fileChangesLabel(totals.files)}</span>
          <FileChangeCounts additions={totals.additions} deletions={totals.deletions} />
          <CaretRightIcon size={12} className="file-changes-caret" aria-hidden />
        </button>
        {openChangesReview && (
          <Button variant="outline" size="sm" onClick={() => openChangesReview({ messageId: props.messageId, returnThreadRootId: threadRootId })}>
            <GitDiffIcon aria-hidden />
            {t("Review")}
          </Button>
        )}
      </div>
      <Fold open={open} motion="fade">
        {() => (
          <ul className="file-changes-list">
            {props.changes.files.map((file) => {
              const { name, folder } = fileChangeName(file);
              const body = (
                <>
                  <FileChangeIcon name={name} />
                  <span className="file-changes-name" data-status={file.status}>{name}</span>
                  <FileChangeTag status={file.status} />
                  {/* The end of a long folder stays visible; bdi keeps its slashes in order. */}
                  <span className="file-changes-folder"><bdi>{folder}</bdi></span>
                  <FileChangeCounts additions={file.additions} deletions={file.deletions} />
                </>
              );
              return (
                <li key={file.path}>
                  {openFileChange ? (
                    <button
                      type="button"
                      className="file-changes-row"
                      onClick={() => openFileChange({ messageId: props.messageId, path: file.path, returnThreadRootId: threadRootId })}
                    >
                      {body}
                    </button>
                  ) : <div className="file-changes-row">{body}</div>}
                </li>
              );
            })}
            {props.changes.omittedFiles ? (
              <li className="file-changes-more">{t("and {count} more", { count: props.changes.omittedFiles })}</li>
            ) : null}
          </ul>
        )}
      </Fold>
    </section>
  );
};
