import { memo, type ReactNode } from "react";
import { CaretRightIcon, FolderSimpleIcon, FolderSimpleLockIcon, LinkSimpleIcon } from "@phosphor-icons/react";

import { Delayed } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { opensAsFolder, sortsAsFolder } from "../../../shared/projectTree";
import type { ProjectTreeEntryKind, ProjectTreeGitStatus } from "../../../shared/types";
import { t, tMessage, useLocale, type AppText } from "@/renderer/lib/i18n";
import { FileTypeIcon } from "../files/file-type-icon";
import { moreRowLabel, type TreeRow } from "./project-tree-rows";

export const TREE_ROW_HEIGHT = 24;
const INDENT = 12;

const STATUS_LABELS: Record<ProjectTreeGitStatus, AppText> = { M: "Modified", U: "Untracked" };

/** The row's id for aria-activedescendant: paths can hold any character. */
export function treeRowId(treeId: string, index: number): string {
  return `${treeId}-row-${index}`;
}

function Highlighted(props: { name: string; ranges?: Array<[number, number]> }): JSX.Element {
  if (!props.ranges?.length) return <>{props.name}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  props.ranges.forEach(([start, end], index) => {
    if (start > at) parts.push(props.name.slice(at, start));
    parts.push(<mark key={index}>{props.name.slice(start, end)}</mark>);
    at = end;
  });
  if (at < props.name.length) parts.push(props.name.slice(at));
  return <>{parts}</>;
}

function Guides(props: { depth: number }): JSX.Element {
  return <>{Array.from({ length: props.depth }, (_, level) => <i key={level} className="pt-guide" style={{ left: INDENT + INDENT * level }} aria-hidden />)}</>;
}

function linkNote(kind: ProjectTreeEntryKind, target?: string): string | undefined {
  if (kind === "broken-link") return t("Target not found");
  if (kind === "outside-link") return target ? t("{target} (outside the project)", { target }) : t("Outside the project");
  if (kind === "dir-link" || kind === "file-link" || kind === "loop-link") return target;
  return undefined;
}

interface RowViewProps {
  row: TreeRow;
  treeId: string;
  index: number;
  start: number;
  selected: boolean;
  active: boolean;
  menuOpen: boolean;
}

/** One row of the project tree; the list handles its clicks and keys (event delegation). */
export const ProjectTreeRowView = memo(function ProjectTreeRowView({ row, treeId, index, start, selected, active, menuOpen }: RowViewProps): JSX.Element {
  useLocale();
  const style = { transform: `translateY(${start}px)`, paddingLeft: 4 + INDENT * row.depth };
  if (row.type === "note") {
    return (
      <div className={`pt-row pt-note${row.tone === "error" ? " is-error" : ""}`} style={{ ...style, paddingLeft: 4 + INDENT * row.depth + 18 }} role="none">
        <Guides depth={row.depth} />
        <span className="pt-name">{tMessage(row.text)}</span>
      </div>
    );
  }
  if (row.type === "more") {
    return (
      <div id={treeRowId(treeId, index)} className={`pt-row pt-more${active ? " is-active" : ""}`} style={{ ...style, paddingLeft: 4 + INDENT * row.depth + 18 }}
        role="treeitem" aria-level={row.depth + 1} data-row-index={index}>
        <Guides depth={row.depth} />
        <span className="pt-name">{t(moreRowLabel(row.left))}</span>
      </div>
    );
  }
  const folder = sortsAsFolder(row.kind);
  const opens = opensAsFolder(row.kind);
  const note = linkNote(row.kind, row.target);
  const classes = [
    "pt-row",
    folder ? "is-dir" : "is-file",
    row.status === "M" ? "st-mod" : row.status === "U" ? "st-new" : "",
    row.ignored || row.kind === "broken-link" ? "is-ignored" : "",
    selected ? "is-selected" : "",
    active ? "is-active" : "",
    menuOpen ? "is-context" : ""
  ].filter(Boolean).join(" ");
  return (
    <div
      id={treeRowId(treeId, index)}
      className={classes}
      style={style}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-setsize={row.setSize}
      aria-posinset={row.posInSet}
      aria-selected={selected}
      aria-expanded={opens ? row.open : undefined}
      data-row-index={index}
    >
      <Guides depth={row.depth} />
      <span className="pt-chev" aria-hidden>{opens && <CaretRightIcon size={12} className={row.open ? "is-open" : undefined} />}</span>
      {folder
        ? (row.locked ? <FolderSimpleLockIcon size={14} className="pt-icon" aria-hidden /> : <FolderSimpleIcon size={14} className="pt-icon" aria-hidden />)
        : <FileTypeIcon name={row.name} size={14} className="pt-icon" />}
      <span className="pt-name"><Highlighted name={row.name} ranges={row.highlight} /></span>
      <span className="pt-end">
        {note && <span className="pt-link"><LinkSimpleIcon size={12} aria-hidden />{note}</span>}
        {row.loading && <Delayed><Spinner size={12} label={t("Loading folder")} /></Delayed>}
        {row.status && !folder && <span className="pt-status" aria-label={t(STATUS_LABELS[row.status])}>{row.status}</span>}
        {row.mark && (
          <i
            className={`pt-dot ${row.mark === "M" ? "st-mod" : "st-new"}`}
            aria-label={row.mark === "M" ? t("Has modified files") : t("Has untracked files")}
          />
        )}
      </span>
    </div>
  );
});
