import { CaretLeftIcon, CaretRightIcon, CodeIcon, EyeIcon, GitDiffIcon } from "@phosphor-icons/react";

import type { ChatFileChange } from "../../../shared/types";
import type { CommentedChange } from "../comments/use-file-comments";
import { IconButton, type IconButtonIcon } from "../primitives";
import { FileChangeCounts } from "./file-change-parts";

/** How the panel shows a file: the change a reply made to it, the file as
 *  it reads (Markdown, a page, a table), or its text to edit. */
export type FilePanelMode = "changes" | "view" | "edit";

const MODES: Record<FilePanelMode, { label: string; icon: IconButtonIcon }> = {
  changes: { label: "Changes", icon: GitDiffIcon },
  view: { label: "View", icon: EyeIcon },
  edit: { label: "Edit", icon: CodeIcon }
};

/** A file opened from a reply's changes: which of them it is, and the way to the others. */
export interface FileChangeStep {
  file: ChatFileChange;
  /** The reply that made it. */
  of: CommentedChange;
  index: number;
  count: number;
  step: (delta: 1 | -1) => void;
}

/**
 * The row under a file's path: the ways to show it (only those its kind
 * has; a code file has Edit alone, as in Orca), what the reply's change
 * added and removed, and the reply's other files.
 */
export const FilePanelToolbar = (props: {
  modes: readonly FilePanelMode[];
  mode: FilePanelMode;
  onMode: (mode: FilePanelMode) => void;
  change?: FileChangeStep;
}): JSX.Element | null => {
  const { change } = props;
  if (props.modes.length < 2 && !change) return null;
  return (
    <div className="file-panel-toolbar" data-testid="file-panel-toolbar">
      {props.modes.length > 1 && (
        <div className="file-mode-switch" role="group" aria-label="Show as">
          {props.modes.map((mode) => (
            <IconButton
              key={mode}
              size="xs"
              label={MODES[mode].label}
              tooltip={MODES[mode].label}
              icon={MODES[mode].icon}
              pressed={props.mode === mode}
              onClick={() => props.onMode(mode)}
            />
          ))}
        </div>
      )}
      {change && <FileChangeCounts additions={change.file.additions} deletions={change.file.deletions} />}
      {change && change.count > 1 && (
        <div className="file-panel-stepper">
          <IconButton size="xs" label="Previous file" tooltip="Previous file" icon={CaretLeftIcon} disabled={change.index === 0} onClick={() => change.step(-1)} />
          <span className="file-panel-stepper-count">{change.index + 1} of {change.count}</span>
          <IconButton size="xs" label="Next file" tooltip="Next file" icon={CaretRightIcon} disabled={change.index === change.count - 1} onClick={() => change.step(1)} />
        </div>
      )}
    </div>
  );
};
