import { useState, type ReactNode } from "react";
import { DotsThreeIcon, FolderSimpleIcon, PlusIcon } from "@phosphor-icons/react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FoldCaret } from "@/components/ui/fold";
import { cn } from "@/lib/utils";
import type { LocalFileOpenAction } from "../../../shared/types";
import { IconButton } from "../primitives";
import { CONTEXT_MENU_PARTS, DROPDOWN_MENU_PARTS, type MenuParts } from "../files/file-open-menu";
import { ProjectMenuItems } from "../project-files/project-menus";
import { ROW } from "./sidebar-row-classes";
import { t } from "../../lib/i18n";

export type SidebarProjectAction =
  | { kind: "panel" }
  | { kind: "terminal" }
  | { kind: "open"; action: LocalFileOpenAction }
  | { kind: "copy" };

/** What the project menu does, given by the app (it knows the chats and the terminal). */
export interface SidebarProjectActions {
  act: (repoPath: string, action: SidebarProjectAction) => void;
  /** Whether the project's folder is on this computer; asked when its menu opens. */
  present: (repoPath: string) => Promise<boolean>;
}

const HOVER_ONLY = "opacity-0 transition-opacity duration-120 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100";

/**
 * A project's row in the sidebar: it folds the project's chats; right click
 * (or … on hover) opens the folder's menu, the same list as a file's Open
 * in…; + starts a chat there. "No project" has no folder, so no menu.
 */
export const SidebarProjectRow = (props: {
  label: string;
  repoPath?: string;
  collapsed: boolean;
  busy?: boolean;
  onToggle: () => void;
  onNewChat: () => void;
  actions?: SidebarProjectActions;
}): JSX.Element => {
  const { repoPath, actions } = props;
  const [missing, setMissing] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const withMenu = Boolean(repoPath && actions);

  const checkFolder = (open: boolean): void => {
    if (!open || !repoPath || !actions) return;
    void actions.present(repoPath).then((present) => setMissing(!present), () => setMissing(false));
  };

  const items = (parts: MenuParts): ReactNode => repoPath && actions ? (
    <ProjectMenuItems
      parts={parts}
      missing={missing}
      onOpenInPanel={() => actions.act(repoPath, { kind: "panel" })}
      onOpen={(action) => actions.act(repoPath, { kind: "open", action })}
      onOpenTerminal={() => actions.act(repoPath, { kind: "terminal" })}
      onCopyPath={() => actions.act(repoPath, { kind: "copy" })}
      onNewChat={props.onNewChat}
    />
  ) : null;

  const row = (
    // The whole row lights up on hover, its buttons too (as Claude Code's).
    <div className={cn("group flex min-w-0 items-center gap-0.5 rounded-ui-8 pr-0.5 transition-colors duration-120 ease-ui-out hover:bg-ui-row-hover", (dropdownOpen || contextOpen) && "bg-ui-row-hover")}>
      {/* As Recents: the name, then its caret; its chats start under the name. */}
      <button type="button" onClick={props.onToggle} aria-expanded={!props.collapsed} data-testid="project-toggle" className={cn(ROW, "min-w-0 flex-1 gap-1.5 text-ui-text-2 hover:bg-transparent")}>
        <FolderSimpleIcon className="size-3.5 shrink-0 text-ui-text-3" aria-hidden />
        <span className="min-w-0 truncate">{props.label}</span>
        <FoldCaret className="text-ui-text-3" />
      </button>
      {withMenu && (
        <DropdownMenu open={dropdownOpen} onOpenChange={(open) => { setDropdownOpen(open); checkFolder(open); }}>
          <DropdownMenuTrigger asChild>
            <IconButton size="xs" icon={DotsThreeIcon} label={t("{name} folder", { name: props.label })} data-testid="project-menu" className={HOVER_ONLY} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">{items(DROPDOWN_MENU_PARTS)}</DropdownMenuContent>
        </DropdownMenu>
      )}
      <IconButton
        size="xs"
        icon={PlusIcon}
        label={t("New chat in {name}", { name: props.label })}
        onClick={props.onNewChat}
        disabled={props.busy}
        data-testid="project-new-session"
        className={cn(HOVER_ONLY, "disabled:opacity-30")}
      />
    </div>
  );
  if (!withMenu) return row;
  return (
    <ContextMenu onOpenChange={(open) => { setContextOpen(open); checkFolder(open); }}>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent>{items(CONTEXT_MENU_PARTS)}</ContextMenuContent>
    </ContextMenu>
  );
};
