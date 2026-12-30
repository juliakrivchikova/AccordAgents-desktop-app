import { useEffect, useMemo, useRef } from "react";
import { FolderSimpleIcon } from "@phosphor-icons/react";

import { chatActivityTime } from "../../shared/chatLastMessage";
import { normalizeProjectPath } from "../../shared/newChat";
import type { Conversation, ConversationSummary } from "../../shared/types";
import type { ArtifactsState } from "../components/artifacts/use-artifacts";
import { setChatSlotPanel } from "../components/chat/chat-right-panel-store";
import { IconButton } from "../components/primitives";
import { copyPath, openProjectFolder, type ProjectFilesAppActions } from "../components/project-files/project-files-actions";
import { projectFilesShortcut } from "../components/project-files/project-menus";
import type { ProjectSessionGroup } from "../components/shell";
import type { SidebarProjectActions } from "../components/shell/sidebar-project-row";
import type { TerminalPanelState } from "../components/terminal/use-terminal-panel";
import { isMacPlatform } from "../lib/platform";
import { t } from "../lib/i18n";

function mostRecentChat(sessions: readonly ConversationSummary[]): ConversationSummary | undefined {
  let latest: ConversationSummary | undefined;
  for (const session of sessions) {
    if (!latest || chatActivityTime(session) > chatActivityTime(latest)) latest = session;
  }
  return latest;
}

/** ⇧⌘E on a Mac, Ctrl+Shift+E elsewhere (VS Code's Explorer). */
function isProjectFilesChord(event: KeyboardEvent): boolean {
  const command = isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return command && event.shiftKey && !event.altKey && event.code === "KeyE";
}

/**
 * Project files in the app: the top bar's button and its shortcut, the
 * sidebar's project menu, and the terminal tabs the tree opens. The tree
 * always shows the open chat's project (the User, 2026-12-08), so a project
 * other than the open chat's opens its most recent chat first.
 */
export function useProjectFiles(args: {
  activeChat?: Conversation;
  projectGroups: readonly ProjectSessionGroup[];
  artifacts: ArtifactsState;
  terminal: TerminalPanelState;
  openChat: (conversationId: string) => void;
  /** Settings or New chat is on screen: the shortcut does nothing. */
  enabled: boolean;
}): { toggle: JSX.Element | null; sidebarActions: SidebarProjectActions; appActions: ProjectFilesAppActions } {
  const latest = useRef(args);
  latest.current = args;
  const repoPath = args.activeChat?.repoPath?.trim();
  const open = args.artifacts.fileTarget?.kind === "project";

  const toggleTree = (): void => {
    const { artifacts, activeChat } = latest.current;
    if (!activeChat?.repoPath?.trim()) return;
    if (artifacts.fileTarget?.kind === "project") artifacts.closePanel();
    else artifacts.openProjectFiles();
  };
  const toggleRef = useRef(toggleTree);
  toggleRef.current = toggleTree;

  useEffect(() => {
    if (!args.enabled) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isProjectFilesChord(event)) return;
      event.preventDefault();
      toggleRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [args.enabled]);

  const sidebarActions = useMemo<SidebarProjectActions>(() => {
    const project = (path: string): { current?: string; latestId?: string } => {
      const { activeChat, projectGroups } = latest.current;
      const folder = normalizeProjectPath(path);
      const group = projectGroups.find((item) => normalizeProjectPath(item.repoPath) === folder);
      return {
        current: activeChat && normalizeProjectPath(activeChat.repoPath) === folder ? activeChat.id : undefined,
        latestId: group ? mostRecentChat(group.sessions)?.id : undefined
      };
    };
    return {
      act: (path, action) => {
        const { current, latestId } = project(path);
        const { artifacts, terminal, openChat } = latest.current;
        switch (action.kind) {
          case "panel":
            if (current) artifacts.openProjectFiles();
            else if (latestId) {
              setChatSlotPanel(latestId, { kind: "project" });
              openChat(latestId);
            }
            return;
          case "terminal":
            terminal.newTerminalIn(path, "");
            if (!current && latestId) openChat(latestId);
            return;
          case "open": {
            const chatId = current ?? latestId;
            if (chatId) void openProjectFolder(chatId, "", action.action);
            return;
          }
          case "copy":
            void copyPath(path);
            return;
        }
      },
      present: async (path) => {
        const { current, latestId } = project(path);
        const chatId = current ?? latestId;
        if (!chatId) return true;
        const listing = await window.consensus.listProjectTree({ conversationId: chatId, dir: "", limit: 1 });
        return listing.ok || listing.error !== "root-missing";
      }
    };
  }, []);

  const appActions = useMemo<ProjectFilesAppActions>(() => ({
    openTerminal: (path, folder) => latest.current.terminal.newTerminalIn(path, folder)
  }), []);

  const shortcut = projectFilesShortcut();
  const toggle = args.activeChat ? (
    <IconButton
      label={t("Project files")}
      icon={FolderSimpleIcon}
      data-testid="project-files-toggle"
      pressed={open}
      disabled={!repoPath}
      onClick={toggleTree}
      tooltip={repoPath ? `${t("Project files")} (${shortcut})` : t("This chat has no project folder")}
    />
  ) : null;

  return { toggle, sidebarActions, appActions };
}
