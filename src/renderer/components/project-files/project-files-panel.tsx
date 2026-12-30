import { useContext, useEffect, useRef, useState } from "react";
import { ArrowsInLineVerticalIcon, ArrowSquareOutIcon, DesktopIcon, GitBranchIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { homeRelativePath, projectLabelForPath } from "../../../shared/newChat";
import { opensAsFolder, sortsAsFolder } from "../../../shared/projectTree";
import type { ChatParticipant, LocalFileOpenAction } from "../../../shared/types";
import { t, useLocale } from "@/renderer/lib/i18n";
import { requestComposerFocus } from "../../app/composer-focus-request";
import { isMacPlatform } from "../../lib/platform";
import { LocalFileLinkContext } from "../content/local-file-link";
import { DROPDOWN_MENU_PARTS } from "../files/file-open-menu";
import { FilePanel, PanelFrame, type PanelBackAction } from "../files/file-panel";
import { useFileOpenTargets } from "../files/use-file-open-targets";
import { IconButton, type SharedSidePanelResize } from "../primitives";
import {
  absoluteProjectPath,
  addFileToChat,
  copyPath,
  openProjectFolder,
  ProjectFilesAppContext
} from "./project-files-actions";
import { ProjectFilterBar, useProjectFilter } from "./project-filter";
import { ProjectMenuItems, TreeRowMenuItems } from "./project-menus";
import { ProjectPathBar } from "./project-path-bar";
import { ProjectTreeBody } from "./project-tree-body";
import type { AfterMenuClose } from "./project-tree-list";
import type { TreeEntryRow } from "./project-tree-rows";
import { useProjectTree } from "./use-project-tree";

export interface ProjectFilesPanelProps {
  conversationId: string;
  /** The chat's project folder, as the chat names it. */
  repoPath: string;
  /** Members working in their own copies elsewhere (cloud, other machines), by handle. */
  remoteHandles: string[];
  /** The file shown in place of the tree (variant C), if any. */
  file?: { path: string; line?: number; column?: number };
  onShowFile: (path: string | undefined) => void;
  onClose: () => void;
  back?: PanelBackAction;
  sharedResize?: SharedSidePanelResize;
  openFileOutside: (target: { path: string; line?: number; column?: number }, action: LocalFileOpenAction) => void;
}

/** Members whose work is not in this computer's folder, as the tree names them. */
export function remoteMemberHandles(participants: readonly ChatParticipant[], runsHere: (participant: ChatParticipant) => boolean): string[] {
  return participants.filter((participant) => !runsHere(participant)).map((participant) => participant.handle).filter(Boolean);
}

function cloudLine(handles: readonly string[]): string {
  const names = handles.map((handle) => `@${handle}`);
  if (names.length === 1) {
    return t("Files on this computer. {member} works in its own copy; its changes reach you as a pull request.", {
      member: names[0]
    });
  }
  return t("Files on this computer. {members} and {lastMember} work in their own copies; their changes reach you as pull requests.", {
    members: names.slice(0, -1).join(", "),
    lastMember: names[names.length - 1]
  });
}

/**
 * The chat's project folder as a tree in the side panel (docs/design/project-files).
 * A file opened from it takes the panel's place with a path bar, and going
 * back brings the tree as it was: the tree's state lives here, above both.
 */
export const ProjectFilesPanel = (props: ProjectFilesPanelProps): JSX.Element => {
  useLocale();
  const { conversationId } = props;
  const tree = useProjectTree(conversationId);
  const [filterOpen, setFilterOpen] = useState(false);
  const filter = useProjectFilter(conversationId, filterOpen);
  const app = useContext(ProjectFilesAppContext);
  const { requestOpenFile } = useContext(LocalFileLinkContext);
  // Asked for once the tree is shown, so its first row menu has its editors when it opens.
  useFileOpenTargets(true);
  const focusTree = useRef<(() => void) | undefined>();
  const projectName = projectLabelForPath(props.repoPath);
  const root = tree.state.root ?? props.repoPath;
  const changes = tree.state.git?.repo ? tree.state.git.changes : undefined;

  // Option+Command+F (Ctrl+Alt+F elsewhere) opens the filter while the tree is shown, as VS Code's Explorer find.
  useEffect(() => {
    if (props.file) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      const chord = isMacPlatform() ? event.metaKey && event.altKey && !event.ctrlKey : event.ctrlKey && event.altKey && !event.metaKey;
      if (!chord || event.shiftKey || event.code !== "KeyF") return;
      event.preventDefault();
      setFilterOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props.file]);

  // Opened as a file link in the chat opens: the default destination (the panel being this view),
  // the chooser for "Ask every time", and its question for a link that leads out of the project.
  const openFile = (path: string): void => {
    if (requestOpenFile) requestOpenFile({ path, inProjectFiles: true });
    else props.onShowFile(path);
  };

  // Back removes the button that had the focus: the tree takes it, on the row of the file just shown.
  const backToTree = useRef(false);
  useEffect(() => {
    if (props.file || !backToTree.current) return;
    backToTree.current = false;
    focusTree.current?.();
  }, [props.file]);

  const showInTree = (path: string): void => {
    setFilterOpen(false);
    filter.setQuery("");
    props.onShowFile(undefined);
    // The project itself (folded into the path bar's "…") is the tree as it was.
    if (path) tree.revealPath(path);
    else backToTree.current = true;
  };

  if (props.file) {
    return (
      <FilePanel
        key={props.file.path}
        conversationId={conversationId}
        target={{ kind: "file", path: props.file.path, line: props.file.line, column: props.file.column }}
        onClose={props.onClose}
        back={props.back && { onClick: () => { backToTree.current = true; props.back?.onClick(); } }}
        sharedResize={props.sharedResize}
        openOutside={props.openFileOutside}
        pathBar={(
          <ProjectPathBar
            conversationId={conversationId}
            projectName={projectName}
            filePath={props.file.path}
            absolutePath={absoluteProjectPath(root, props.file.path)}
            changes={changes}
            onOpenFile={(path) => {
              // Back then comes to the file picked here, not the one the tree opened.
              tree.select(path);
              props.onShowFile(path);
            }}
            onShowInTree={showInTree}
          />
        )}
      />
    );
  }

  const activate = (row: TreeEntryRow): void => {
    if (opensAsFolder(row.kind)) {
      if (!filter.result) tree.toggle(row.path);
      return;
    }
    // A link that never opens (a loop, outside the project) or leads nowhere has nothing to show.
    if (sortsAsFolder(row.kind) || row.kind === "broken-link") return;
    openFile(row.path);
  };

  const renderMenu = (row: TreeEntryRow, afterClose: AfterMenuClose): JSX.Element => {
    const folder = sortsAsFolder(row.kind);
    return (
      <TreeRowMenuItems
        folder={folder}
        onOpen={(action) => {
          if (action === "panel") props.onShowFile(row.path);
          else if (folder) void openProjectFolder(conversationId, row.path, action);
          else props.openFileOutside({ path: row.path }, action);
        }}
        onOpenTerminal={() => app.openTerminal(props.repoPath, row.path)}
        onCopyPath={() => void copyPath(absoluteProjectPath(root, row.path))}
        onCopyRelativePath={() => void copyPath(row.path)}
        onAddToChat={() => {
          const caret = addFileToChat(conversationId, row.path);
          afterClose(() => requestComposerFocus(conversationId, caret));
        }}
      />
    );
  };

  const branch = tree.state.git?.branch;
  return (
    <PanelFrame
      title={projectName}
      subtitle={homeRelativePath(props.repoPath)}
      copyText={props.repoPath}
      subtitleEnd={branch ? <span className="pt-branch"><GitBranchIcon size={12} aria-hidden />{branch}</span> : undefined}
      closeLabel={t("Close project files")}
      back={props.back}
      sharedResize={props.sharedResize}
      onClose={props.onClose}
      actions={(
        <>
          <IconButton
            label={t("Filter")}
            tooltip={isMacPlatform() ? t("Filter (⌥⌘F)") : t("Filter (Ctrl+Alt+F)")}
            icon={MagnifyingGlassIcon}
            pressed={filterOpen}
            onClick={() => {
              if (filterOpen) filter.setQuery("");
              setFilterOpen(!filterOpen);
            }}
            data-testid="project-tree-filter-toggle"
          />
          <IconButton label={t("Collapse all")} tooltip={t("Collapse all")} icon={ArrowsInLineVerticalIcon} onClick={tree.collapseAll} disabled={!tree.state.expanded.size} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label={t("Open {name} in…", { name: projectName })} tooltip={t("Open in…")} icon={ArrowSquareOutIcon} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <ProjectMenuItems
                parts={DROPDOWN_MENU_PARTS}
                missing={tree.state.rootError?.code === "root-missing"}
                onOpen={(action) => void openProjectFolder(conversationId, "", action)}
                onOpenTerminal={() => app.openTerminal(props.repoPath, "")}
                onCopyPath={() => void copyPath(props.repoPath)}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    >
      <div className="pt-panel" data-testid="project-files-panel">
        {props.remoteHandles.length > 0 && <p className="pt-cloud-line"><DesktopIcon size={14} aria-hidden /><span>{cloudLine(props.remoteHandles)}</span></p>}
        {filterOpen && (
          <ProjectFilterBar
            filter={filter}
            onClose={() => {
              setFilterOpen(false);
              filter.setQuery("");
              focusTree.current?.();
            }}
            onFocusResults={() => focusTree.current?.()}
          />
        )}
        <ProjectTreeBody
          tree={tree}
          filter={filterOpen ? filter : undefined}
          changes={changes}
          projectPath={props.repoPath}
          label={t("{project} files", { project: projectName })}
          focusRef={focusTree}
          onActivate={activate}
          renderMenu={renderMenu}
          onCloseFilter={() => {
            setFilterOpen(false);
            filter.setQuery("");
          }}
        />
      </div>
    </PanelFrame>
  );
};
