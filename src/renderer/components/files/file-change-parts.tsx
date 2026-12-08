import { FileCodeIcon, FileImageIcon, FileTextIcon } from "@phosphor-icons/react";

import type { ChatFileChange } from "../../../shared/types";

const TEXT_EXTENSIONS = new Set(["md", "markdown", "mdx", "txt", "rst", "adoc", "csv", "tsv"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "avif"]);

/** A changed file's name and the folder it is in, as the card shows them. */
export function fileChangeName(file: Pick<ChatFileChange, "displayPath">): { name: string; folder: string } {
  const path = file.displayPath.replace(/\/+$/, "");
  const cut = path.lastIndexOf("/");
  return cut < 0 ? { name: path, folder: "" } : { name: path.slice(cut + 1), folder: path.slice(0, cut) };
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export const FileChangeIcon = (props: { name: string }): JSX.Element => {
  const extension = extensionOf(props.name);
  const Icon = IMAGE_EXTENSIONS.has(extension) ? FileImageIcon : TEXT_EXTENSIONS.has(extension) ? FileTextIcon : FileCodeIcon;
  return <Icon size={14} className="file-change-icon" aria-hidden />;
};

/** "+12 −3": what a change adds and removes; nothing for a file without lines (a picture). */
export const FileChangeCounts = (props: { additions: number; deletions: number }): JSX.Element | null => {
  if (props.additions === 0 && props.deletions === 0) return null;
  return (
    <span className="file-change-counts" aria-label={`${props.additions} lines added, ${props.deletions} removed`}>
      <span className="file-change-added">+{props.additions}</span>
      <span className="file-change-removed">−{props.deletions}</span>
    </span>
  );
};

/** "New" or "Deleted" after a file's name. */
export const FileChangeTag = (props: { status: ChatFileChange["status"] }): JSX.Element | null => {
  if (props.status === "modified") return null;
  return <span className="file-change-tag">{props.status === "added" ? "New" : "Deleted"}</span>;
};
