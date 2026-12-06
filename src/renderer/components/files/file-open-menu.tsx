import { useState } from "react";
import { ArrowSquareOutIcon, CodeIcon, FolderOpenIcon } from "@phosphor-icons/react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { FILE_EDITOR_LABELS } from "../../../shared/fileEditors";
import type { LocalFileOpenAction, RepoFileOpenAction } from "../../../shared/types";
import { IconButton, SidePanelIcon } from "../primitives";
import { useFileOpenTargets } from "./use-file-open-targets";

export interface FileOpenMenuProps {
  /** Accessible label for the trigger button, e.g. "Open address.md in…". */
  label: string;
  size?: "xs" | "sm";
  disabled?: boolean;
  includePanel?: boolean;
  testId?: string;
  onSelect: (action: RepoFileOpenAction) => void;
}

/** Shared "Open in…" menu used by the file/image preview header and side-panel file rows. */
export const FileOpenMenu = ({
  label,
  size = "sm",
  disabled,
  includePanel = false,
  testId,
  onSelect
}: FileOpenMenuProps): JSX.Element => {
  const [open, setOpen] = useState(false);
  const targets = useFileOpenTargets(open);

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
          tooltip="Open in…"
          disabled={disabled}
          data-testid={testId}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {includePanel && (
          <DropdownMenuItem onSelect={() => choose("panel")}>
            <SidePanelIcon size={14} />
            <span>Open in side panel</span>
          </DropdownMenuItem>
        )}
        {targets.editors.map((editorId) => (
          <DropdownMenuItem key={editorId} onSelect={() => choose(editorId)}>
            <CodeIcon size={14} />
            <span>Open in {FILE_EDITOR_LABELS[editorId]}</span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onSelect={() => choose("open")}>
          <ArrowSquareOutIcon size={14} />
          <span>Open with default app</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => choose("reveal")}>
          <FolderOpenIcon size={14} />
          <span>{targets.revealLabel}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
