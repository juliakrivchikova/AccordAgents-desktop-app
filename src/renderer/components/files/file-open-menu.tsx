import { useState, type ComponentType, type ReactNode } from "react";
import { ArrowSquareOutIcon, CodeIcon, FolderOpenIcon, ImageIcon } from "@phosphor-icons/react";

import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { FILE_EDITOR_LABELS } from "../../../shared/fileEditors";
import type { LocalFileOpenAction, RepoFileOpenAction } from "../../../shared/types";
import { t, useLocale } from "@/renderer/lib/i18n";
import { IconButton, SidePanelIcon } from "../primitives";
import { useFileOpenTargets } from "./use-file-open-targets";

interface MenuItemProps {
  onSelect?: (event: Event) => void;
  disabled?: boolean;
  children: ReactNode;
  "data-testid"?: string;
}

/** The kit's parts of one kind of menu: the same items open from a right click or from a button. */
export interface MenuParts {
  Item: ComponentType<MenuItemProps>;
  Separator: ComponentType<object>;
  Label: ComponentType<{ children: ReactNode }>;
  Shortcut: ComponentType<{ children: ReactNode }>;
}

export const CONTEXT_MENU_PARTS: MenuParts = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
  Label: ContextMenuLabel,
  Shortcut: ContextMenuShortcut
};

export const DROPDOWN_MENU_PARTS: MenuParts = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
  Label: DropdownMenuLabel,
  Shortcut: DropdownMenuShortcut
};

/** Where the app shows a file itself: the side panel, or a picture over the whole window. */
export type FileOpenInApp = "panel" | "picture";

export interface FileOpenItemsProps {
  parts: MenuParts;
  /** Offer to open the file in the app too. */
  inApp?: FileOpenInApp;
  onSelect: (action: RepoFileOpenAction) => void;
}

/** The ways to open a file, the same in every menu that offers them (mounted with its menu, so editors are asked for then). */
export const FileOpenItems = ({ parts, inApp, onSelect }: FileOpenItemsProps): JSX.Element => {
  useLocale();
  const targets = useFileOpenTargets(true);
  const { Item, Separator } = parts;
  return (
    <>
      {inApp && (
        <Item onSelect={() => onSelect("panel")}>
          {inApp === "panel" ? <SidePanelIcon size={14} /> : <ImageIcon size={14} />}
          <span>{inApp === "panel" ? t("Open in side panel") : t("Open here")}</span>
        </Item>
      )}
      {targets.editors.map((editorId) => (
        <Item key={editorId} onSelect={() => onSelect(editorId)}>
          <CodeIcon size={14} />
          <span>{t("Open in {app}", { app: FILE_EDITOR_LABELS[editorId] })}</span>
        </Item>
      ))}
      <Item onSelect={() => onSelect("open")}>
        <ArrowSquareOutIcon size={14} />
        <span>{t("Open with default app")}</span>
      </Item>
      <Separator />
      <Item onSelect={() => onSelect("reveal")}>
        <FolderOpenIcon size={14} />
        <span>{t(targets.revealLabel)}</span>
      </Item>
    </>
  );
};

export interface FileOpenMenuProps {
  /** Accessible label for the trigger button, e.g. "Open address.md in…". */
  label: string;
  size?: "xs" | "sm";
  disabled?: boolean;
  inApp?: FileOpenInApp;
  testId?: string;
  onSelect: (action: RepoFileOpenAction) => void;
}

/** Shared "Open in…" menu used by the file/image preview header and side-panel file rows. */
export const FileOpenMenu = ({
  label,
  size = "sm",
  disabled,
  inApp,
  testId,
  onSelect
}: FileOpenMenuProps): JSX.Element => {
  useLocale();
  const [open, setOpen] = useState(false);

  const choose = (action: LocalFileOpenAction | "panel"): void => {
    setOpen(false);
    onSelect(action);
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <IconButton
          size={size}
          icon={ArrowSquareOutIcon}
          label={label}
          tooltip={t("Open in…")}
          disabled={disabled}
          data-testid={testId}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <FileOpenItems parts={DROPDOWN_MENU_PARTS} inApp={inApp} onSelect={choose} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
