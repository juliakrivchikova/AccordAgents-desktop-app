import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { CaretRightIcon, CheckIcon, FolderSimpleIcon } from "@phosphor-icons/react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { joinProjectPath, projectPathStatus, sortsAsFolder } from "../../../shared/projectTree";
import type { ProjectTreeEntry, ProjectTreeGitStatus } from "../../../shared/types";
import { t, useLocale } from "@/renderer/lib/i18n";
import { FileTypeIcon } from "../files/file-type-icon";
import { CopyButton } from "../primitives";

/** Entries a folder's list shows; a bigger folder is for the tree. */
const LIST_LIMIT = 500;

interface PathFolder {
  name: string;
  dir: string;
}

/**
 * How many folders from the start go into one "…" so the rest of the path
 * fits whole (VS Code's breadcrumbs keep the end): every folder when even the
 * nearest one does not fit, the file's name then shortened.
 */
export function foldedCrumbCount(widths: { steps: readonly number[]; ellipsis: number; file: number; gap: number }, available: number): number {
  for (let folded = 0; folded < widths.steps.length; folded += 1) {
    const shown = widths.steps.slice(folded);
    const items = shown.length + 1 + (folded ? 1 : 0);
    const width = (folded ? widths.ellipsis : 0) + shown.reduce((sum, step) => sum + step, 0) + widths.file + widths.gap * (items - 1);
    if (width <= available) return folded;
  }
  return widths.steps.length;
}

/** Each part's width is measured once with the whole path shown (a bar is made for each file), then the bar's width decides. */
function useFoldedCrumbs(nav: RefObject<HTMLElement>): { folded: number; measuring: boolean } {
  const [folded, setFolded] = useState(0);
  const [measuring, setMeasuring] = useState(true);
  useLayoutEffect(() => {
    const element = nav.current;
    if (!element) return undefined;
    const width = (selector: string): number => element.querySelector(selector)?.getBoundingClientRect().width ?? 0;
    const widths = {
      steps: [...element.querySelectorAll("[data-crumb-step]")].map((step) => step.getBoundingClientRect().width),
      ellipsis: width("[data-crumb-ellipsis]"),
      file: width("[data-crumb-file]"),
      gap: Number.parseFloat(getComputedStyle(element).columnGap) || 0
    };
    const fit = (): void => setFolded(foldedCrumbCount(widths, element.clientWidth));
    fit();
    setMeasuring(false);
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [nav]);
  return { folded, measuring };
}

/** The folders folded away at the start: each shows its place in the tree. */
const FoldedCrumbs = (props: { folders: readonly PathFolder[]; onShowInTree: (path: string) => void }): JSX.Element => {
  useLocale();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="pt-crumb" aria-label={t("Folders above: {folders}", { folders: props.folders.map((folder) => folder.name).join(", ") })}>…</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="pt-crumb-menu">
        {props.folders.map((folder) => (
          <DropdownMenuItem key={folder.dir || "\u0000root"} onSelect={() => props.onShowInTree(folder.dir)}>
            <FolderSimpleIcon size={14} aria-hidden />
            <span className="truncate">{folder.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

interface CrumbProps {
  conversationId: string;
  label: string;
  dir: string;
  filePath: string;
  changes?: Readonly<Record<string, ProjectTreeGitStatus>>;
  onOpenFile: (path: string) => void;
  onShowInTree: (path: string) => void;
}

/** One folder of the path: its list opens under it, with the file shown marked. */
const FolderCrumb = (props: CrumbProps): JSX.Element => {
  useLocale();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{ entries: ProjectTreeEntry[]; total: number }>();
  const onOpenChange = (next: boolean): void => {
    setOpen(next);
    if (!next) return;
    void window.consensus.listProjectTree({ conversationId: props.conversationId, dir: props.dir, limit: LIST_LIMIT }).then(
      (listing) => setList(listing.ok ? { entries: listing.entries, total: listing.total } : undefined),
      () => setList(undefined)
    );
  };
  const left = list ? list.total - list.entries.length : 0;
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="pt-crumb">{props.label}</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="pt-crumb-menu">
        <DropdownMenuLabel>{props.label}</DropdownMenuLabel>
        {(list?.entries ?? []).map((entry) => {
          const path = joinProjectPath(props.dir, entry.name);
          if (sortsAsFolder(entry.kind)) {
            return (
              <DropdownMenuItem key={entry.name} onSelect={() => props.onShowInTree(path)}>
                <FolderSimpleIcon size={14} aria-hidden />
                <span className="truncate">{entry.name}</span>
              </DropdownMenuItem>
            );
          }
          const status = props.changes ? projectPathStatus(path, props.changes) : undefined;
          return (
            <DropdownMenuItem key={entry.name} onSelect={() => props.onOpenFile(path)} className={status === "M" ? "st-mod" : status === "U" ? "st-new" : undefined}>
              <FileTypeIcon name={entry.name} size={14} />
              <span className="truncate">{entry.name}</span>
              <span className="pt-crumb-end">
                {status && <span className="pt-status">{status}</span>}
                {path === props.filePath && <CheckIcon size={12} aria-label={t("Shown")} />}
              </span>
            </DropdownMenuItem>
          );
        })}
        {left > 0 && <DropdownMenuLabel className="font-normal">{t("{count} more in project files", { count: left.toLocaleString("en-US") })}</DropdownMenuLabel>}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => props.onShowInTree(props.filePath)}>
          <FolderSimpleIcon size={14} aria-hidden />
          <span>{t("Show in project files")}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export interface ProjectPathBarProps {
  conversationId: string;
  projectName: string;
  filePath: string;
  absolutePath: string;
  changes?: Readonly<Record<string, ProjectTreeGitStatus>>;
  onOpenFile: (path: string) => void;
  onShowInTree: (path: string) => void;
}

/**
 * A file's place in the project, from its root (variant C, the User,
 * 2026-12-08): each folder opens its list, so a file next to this one is a
 * click away, and Show in project files goes back to the tree there. The
 * file's name and the folders nearest to it stay whole; the first folders
 * fold into one "…" when the panel is too narrow for all of them.
 */
export const ProjectPathBar = (props: ProjectPathBarProps): JSX.Element => {
  useLocale();
  const parts = props.filePath.split("/");
  const folders: PathFolder[] = [
    { name: props.projectName, dir: "" },
    ...parts.slice(0, -1).map((name, index) => ({ name, dir: parts.slice(0, index + 1).join("/") }))
  ];
  const nav = useRef<HTMLElement>(null);
  const { folded, measuring } = useFoldedCrumbs(nav);
  const crumb = (label: string, dir: string): JSX.Element => (
    <FolderCrumb
      conversationId={props.conversationId}
      label={label}
      dir={dir}
      filePath={props.filePath}
      changes={props.changes}
      onOpenFile={props.onOpenFile}
      onShowInTree={props.onShowInTree}
    />
  );
  return (
    <div className="file-panel-subtitle pt-path-bar" data-testid="project-path-bar">
      <nav ref={nav} className="pt-crumbs" aria-label={t("File path")} data-measuring={measuring || undefined}>
        {measuring && <span className="pt-crumb-step pt-crumb-measure" data-crumb-ellipsis aria-hidden><span className="pt-crumb">…</span></span>}
        {folded > 0 && <span className="pt-crumb-step"><FoldedCrumbs folders={folders.slice(0, folded)} onShowInTree={props.onShowInTree} /></span>}
        {folders.slice(folded).map((folder, index) => (
          <span key={folder.dir || "\u0000root"} className="pt-crumb-step" data-crumb-step>
            {(folded > 0 || index > 0) && <CaretRightIcon size={10} className="pt-crumb-sep" aria-hidden />}
            {crumb(folder.name, folder.dir)}
          </span>
        ))}
        <span className="pt-crumb-step is-file" data-crumb-file>
          <CaretRightIcon size={10} className="pt-crumb-sep" aria-hidden />
          <span className="pt-crumb is-current" aria-current="page">{parts[parts.length - 1]}</span>
        </span>
      </nav>
      <CopyButton text={props.absolutePath} label={t("Copy path")} size="xs" />
    </div>
  );
};
