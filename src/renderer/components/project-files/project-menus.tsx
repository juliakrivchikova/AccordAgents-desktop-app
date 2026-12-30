import { AtIcon, CodeIcon, CopyIcon, FolderOpenIcon, PlusIcon, TerminalWindowIcon } from "@phosphor-icons/react";

import { FILE_EDITOR_LABELS } from "../../../shared/fileEditors";
import type { LocalFileOpenAction, RepoFileOpenAction } from "../../../shared/types";
import { t, useLocale } from "@/renderer/lib/i18n";
import { isMacPlatform } from "../../lib/platform";
import { CONTEXT_MENU_PARTS, FileOpenItems, type MenuParts } from "../files/file-open-menu";
import { useFileOpenTargets } from "../files/use-file-open-targets";
import { SidePanelIcon } from "../primitives";
import { folderOpenLabel } from "./project-files-actions";

/** Project files' shortcut as the platform writes it (VS Code's Explorer). */
export function projectFilesShortcut(): string {
  return isMacPlatform() ? "⇧⌘E" : "Ctrl+Shift+E";
}

function EditorItems(props: { parts: MenuParts; editors: readonly (keyof typeof FILE_EDITOR_LABELS)[]; disabled?: boolean; onOpen: (action: LocalFileOpenAction) => void }): JSX.Element {
  useLocale();
  const { Item } = props.parts;
  return (
    <>
      {props.editors.map((editor) => (
        <Item key={editor} disabled={props.disabled} onSelect={() => props.onOpen(editor)}>
          <CodeIcon size={14} aria-hidden />
          <span>{t("Open in {app}", { app: FILE_EDITOR_LABELS[editor] })}</span>
        </Item>
      ))}
    </>
  );
}

export interface ProjectMenuItemsProps {
  parts: MenuParts;
  /** The project's folder is not on this computer: only what needs no folder stays. */
  missing?: boolean;
  /** The sidebar's menu: show the project's tree in the side panel. */
  onOpenInPanel?: () => void;
  onOpen: (action: LocalFileOpenAction) => void;
  onOpenTerminal: () => void;
  onCopyPath: () => void;
  onNewChat?: () => void;
}

/** A project's folder menu: the sidebar's project row, and Open in… over its tree. */
export const ProjectMenuItems = (props: ProjectMenuItemsProps): JSX.Element => {
  useLocale();
  const targets = useFileOpenTargets(true);
  const { Item, Separator, Label, Shortcut } = props.parts;
  return (
    <>
      {props.missing && <Label>{t("Folder not found on this computer")}</Label>}
      {props.onOpenInPanel && (
        <Item disabled={props.missing} onSelect={props.onOpenInPanel} data-testid="project-menu-open-in-panel">
          <SidePanelIcon size={14} />
          <span>{t("Open in side panel")}</span>
          <Shortcut>{projectFilesShortcut()}</Shortcut>
        </Item>
      )}
      <EditorItems parts={props.parts} editors={targets.editors} disabled={props.missing} onOpen={props.onOpen} />
      <Item disabled={props.missing} onSelect={props.onOpenTerminal} data-testid="project-menu-open-terminal">
        <TerminalWindowIcon size={14} aria-hidden />
        <span>{t("Open in Terminal")}</span>
      </Item>
      <Item disabled={props.missing} onSelect={() => props.onOpen("open")}>
        <FolderOpenIcon size={14} aria-hidden />
        <span>{t(folderOpenLabel(targets.revealLabel))}</span>
      </Item>
      <Separator />
      <Item onSelect={props.onCopyPath}>
        <CopyIcon size={14} aria-hidden />
        <span>{t("Copy path")}</span>
      </Item>
      {props.onNewChat && (
        <>
          <Separator />
          <Item onSelect={props.onNewChat}>
            <PlusIcon size={14} aria-hidden />
            <span>{t("New chat")}</span>
          </Item>
        </>
      )}
    </>
  );
};

/** A folder row's ways to open it: its editors, a terminal in it, the system's file manager. */
const FolderOpenItems = (props: { onOpen: (action: LocalFileOpenAction) => void; onOpenTerminal: () => void }): JSX.Element => {
  useLocale();
  const targets = useFileOpenTargets(true);
  const { Item, Separator } = CONTEXT_MENU_PARTS;
  return (
    <>
      <EditorItems parts={CONTEXT_MENU_PARTS} editors={targets.editors} onOpen={props.onOpen} />
      <Item onSelect={props.onOpenTerminal}>
        <TerminalWindowIcon size={14} aria-hidden />
        <span>{t("Open in Terminal")}</span>
      </Item>
      <Item onSelect={() => props.onOpen("reveal")}>
        <FolderOpenIcon size={14} aria-hidden />
        <span>{t(targets.revealLabel)}</span>
      </Item>
      <Separator />
    </>
  );
};

export interface TreeRowMenuItemsProps {
  folder: boolean;
  /** "panel" comes from a file's menu only. */
  onOpen: (action: RepoFileOpenAction) => void;
  onOpenTerminal: () => void;
  onCopyPath: () => void;
  onCopyRelativePath: () => void;
  onAddToChat: () => void;
}

/** One menu for every row of the tree: a file's (the chat's own Open in… items), or a folder's (no Add to chat: mentions take files only). */
export const TreeRowMenuItems = (props: TreeRowMenuItemsProps): JSX.Element => {
  useLocale();
  const { Item, Separator } = CONTEXT_MENU_PARTS;
  return (
    <>
      {props.folder
        ? <FolderOpenItems onOpen={props.onOpen} onOpenTerminal={props.onOpenTerminal} />
        : <FileOpenItems parts={CONTEXT_MENU_PARTS} inApp="panel" onSelect={props.onOpen} />}
      <Item onSelect={props.onCopyPath}>
        <CopyIcon size={14} aria-hidden />
        <span>{t("Copy path")}</span>
      </Item>
      <Item onSelect={props.onCopyRelativePath}>
        <CopyIcon size={14} aria-hidden />
        <span>{t("Copy relative path")}</span>
      </Item>
      {!props.folder && (
        <>
          <Separator />
          <Item onSelect={props.onAddToChat} data-testid="project-tree-add-to-chat">
            <AtIcon size={14} aria-hidden />
            <span>{t("Add to chat")}</span>
          </Item>
        </>
      )}
    </>
  );
};
