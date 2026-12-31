import { useMemo, type KeyboardEvent } from "react";
import { FolderSimpleDashedIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { LoadingBar } from "@/components/ui/loading-bar";
import type { ProjectTreeGitStatus } from "../../../shared/types";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { EmptyState } from "../primitives";
import type { ProjectFilter } from "./project-filter";
import { flattenFilterMatches, type TreeEntryRow } from "./project-tree-rows";
import { ProjectTreeList, type ProjectTreeListProps } from "./project-tree-list";
import type { ProjectTree } from "./use-project-tree";

export interface ProjectTreeBodyProps {
  tree: ProjectTree;
  /** Set while the filter is open. */
  filter?: ProjectFilter;
  changes?: Readonly<Record<string, ProjectTreeGitStatus>>;
  projectPath: string;
  label: string;
  focusRef: React.MutableRefObject<(() => void) | undefined>;
  onActivate: (row: TreeEntryRow) => void;
  renderMenu: ProjectTreeListProps["renderMenu"];
  onCloseFilter: () => void;
}

const IGNORED_NOT_SEARCHED = "Ignored files (node_modules, dist and others git ignores) are not searched.";

/** The project folder could not be shown: no folder, or not on this computer. */
const RootProblem = (props: { code: string; message: string; path: string; onRetry: () => void }): JSX.Element => {
  useLocale();
  if (props.code === "no-project") {
    return (
      <EmptyState size="sm">
        <EmptyState.Body>{t("This chat has no project folder.")}</EmptyState.Body>
      </EmptyState>
    );
  }
  const missing = props.code === "root-missing";
  return (
    <EmptyState size="sm" data-testid="project-tree-root-problem">
      <EmptyState.Icon icon={FolderSimpleDashedIcon} />
      <EmptyState.Title>{missing ? t("Folder not found") : t("Cannot open this folder")}</EmptyState.Title>
      <EmptyState.Body className="pt-root-path">{props.path}</EmptyState.Body>
      <EmptyState.Body>
        {missing ? t("It may have been moved, renamed or deleted, or it is on a drive that is not connected now.") : tMessage(props.message)}
      </EmptyState.Body>
      <EmptyState.Actions>
        <Button variant="outline" size="sm" onClick={props.onRetry}>{t("Try again")}</Button>
      </EmptyState.Actions>
    </EmptyState>
  );
};

/** What the tree's area shows: the tree, the filter's results, or why there is nothing. */
export const ProjectTreeBody = (props: ProjectTreeBodyProps): JSX.Element => {
  useLocale();
  const { tree, filter } = props;
  const result = filter?.result;
  const filterRows = useMemo(
    () => (result ? flattenFilterMatches(result.matches, props.changes) : undefined),
    [result, props.changes]
  );
  const rootError = tree.state.rootError;
  if (rootError) {
    return <RootProblem code={rootError.code} message={rootError.message} path={props.projectPath} onRetry={tree.retry} />;
  }
  if (tree.rootLoading) {
    return <div className="pt-body"><LoadingBar label={t("Loading project files")} /></div>;
  }

  const onKeyDownRest = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Escape" || !filter) return;
    event.preventDefault();
    props.onCloseFilter();
    props.focusRef.current?.();
  };

  if (filter && filter.query.trim()) {
    if (filter.error) return <div className="pt-body"><p className="pt-message is-error">{tMessage(filter.error)}</p></div>;
    if (!result || !filterRows) {
      return <div className="pt-body">{filter.searching && <LoadingBar label={t("Searching the project")} />}</div>;
    }
    const foot = result.walked
      ? (result.capped
          ? t("This folder is not a git repository: its first 50,000 files are searched, without node_modules and dist.")
          : t("This folder is not a git repository: its files are searched, without node_modules and dist."))
      : t(IGNORED_NOT_SEARCHED);
    return (
      <div className="pt-body">
        {filter.searching && <LoadingBar label={t("Searching the project")} />}
        {filterRows.length ? (
          <ProjectTreeList
            key="filter"
            rows={filterRows}
            label={t("Files matching {query}", { query: filter.query.trim() })}
            selected={tree.state.selected}
            onActivate={props.onActivate}
            onToggle={() => undefined}
            onLoadMore={() => undefined}
            onSelect={tree.select}
            renderMenu={props.renderMenu}
            onKeyDownRest={onKeyDownRest}
            focusRef={props.focusRef}
          />
        ) : (
          <p className="pt-message">{t("No files match “{query}”.", { query: filter.query.trim() })}</p>
        )}
        <p className="pt-foot">{foot}</p>
      </div>
    );
  }

  return (
    <div className="pt-body">
      <ProjectTreeList
        key="tree"
        rows={tree.rows}
        label={props.label}
        selected={tree.state.selected}
        onActivate={props.onActivate}
        onToggle={tree.toggle}
        onLoadMore={tree.loadMore}
        onSelect={tree.select}
        renderMenu={props.renderMenu}
        settled={tree.settled}
        scrollTop={tree.scrollTop}
        onScrolled={tree.scrolled}
        reveal={tree.reveal}
        onRevealed={tree.revealDone}
        focusRef={props.focusRef}
      />
    </div>
  );
};
