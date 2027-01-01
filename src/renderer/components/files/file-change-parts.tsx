import { fileBasename } from "../../../shared/filePreview";
import type { ChatFileChange } from "../../../shared/types";
import { t, tc, useLocale } from "@/renderer/lib/i18n";
import { FileTypeIcon } from "./file-type-icon";

/** A changed file's name and the folder it is in, as the card shows them. */
export function fileChangeName(file: Pick<ChatFileChange, "displayPath">): { name: string; folder: string } {
  const path = file.displayPath.replace(/[\\/]+$/, "");
  const name = fileBasename(path);
  return { name, folder: path.slice(0, Math.max(0, path.length - name.length - 1)) };
}

export const FileChangeIcon = (props: { name: string }): JSX.Element => (
  <FileTypeIcon name={props.name} size={14} className="file-change-icon" />
);

/** "+12 −3": what a change adds and removes; nothing for a file without lines (a picture). `isBrief`: nothing for none of one kind either. */
export const FileChangeCounts = (props: { additions: number; deletions: number; isBrief?: boolean }): JSX.Element | null => {
  useLocale();
  if (props.additions === 0 && props.deletions === 0) return null;
  return (
    <span
      className="file-change-counts"
      aria-label={t("{additions} lines added, {deletions} removed", { additions: props.additions, deletions: props.deletions })}
    >
      {!(props.isBrief && props.additions === 0) && <span className="file-change-added">+{props.additions}</span>}
      {!(props.isBrief && props.deletions === 0) && <span className="file-change-removed">−{props.deletions}</span>}
    </span>
  );
};

/** "New" or "Deleted" after a file's name. */
export const FileChangeTag = (props: { status: ChatFileChange["status"] }): JSX.Element | null => {
  useLocale();
  if (props.status === "modified") return null;
  return <span className="file-change-tag">{props.status === "added" ? tc("file-status", "New") : t("Deleted")}</span>;
};
