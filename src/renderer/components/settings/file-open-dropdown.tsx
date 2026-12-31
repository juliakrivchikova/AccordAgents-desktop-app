import type { ComponentType } from "react";
import { ArrowSquareOutIcon, CodeIcon, FolderOpenIcon, QuestionIcon, type IconProps } from "@phosphor-icons/react";
import { t, useLocale } from "@/renderer/lib/i18n";

import { FILE_EDITOR_LABELS, isFileEditorId } from "../../../shared/fileEditors";
import type { FileOpenTargets, RepoFileOpenAction } from "../../../shared/types";
import { useFileOpenTargets } from "../files/use-file-open-targets";
import { AppSelect, SidePanelIcon } from "../primitives";

export interface FileOpenOption {
  key: RepoFileOpenAction | "ask";
  value: RepoFileOpenAction | null;
  label: string;
  icon: ComponentType<IconProps>;
}

export const buildFileOpenOptions = (
  targets: FileOpenTargets,
  savedAction: RepoFileOpenAction | null
): FileOpenOption[] => {
  const options: FileOpenOption[] = [
    { key: "panel", value: "panel", label: t("Open in side panel"), icon: SidePanelIcon },
    { key: "open", value: "open", label: t("Open with default app"), icon: ArrowSquareOutIcon },
    { key: "reveal", value: "reveal", label: t(targets.revealLabel), icon: FolderOpenIcon }
  ];

  for (const editorId of targets.editors) {
    options.push({
      key: editorId,
      value: editorId,
      label: t("Open in {editor}", { editor: FILE_EDITOR_LABELS[editorId] }),
      icon: CodeIcon
    });
  }

  // Keep an unavailable saved editor selected in Settings until the user changes it.
  if (savedAction && isFileEditorId(savedAction) && !targets.editors.includes(savedAction)) {
    options.push({
      key: savedAction,
      value: savedAction,
      label: t("Open in {editor} (not found)", { editor: FILE_EDITOR_LABELS[savedAction] }),
      icon: CodeIcon
    });
  }

  options.push({ key: "ask", value: null, label: t("Ask every time"), icon: QuestionIcon });
  return options;
};

interface FileOpenDropdownProps {
  action: RepoFileOpenAction | null;
  ariaLabel: string;
  onChange: (action: RepoFileOpenAction | null) => Promise<void>;
}

/** The same select as every other settings row, populated with detected local editors. */
export const FileOpenDropdown = ({ action, ariaLabel, onChange }: FileOpenDropdownProps): JSX.Element => {
  useLocale();
  const targets = useFileOpenTargets(true);
  const options = buildFileOpenOptions(targets, action);
  const current = options.find((option) => option.value === action)
    ?? options.find((option) => option.key === "ask")
    ?? options[0];
  return (
    <AppSelect
      size="sm"
      value={current.key}
      placeholder={current.label}
      ariaLabel={ariaLabel}
      options={options.map(({ key, label, icon: Icon }) => ({ value: key, label, icon: <Icon size={14} /> }))}
      onValueChange={(key) => {
        const chosen = options.find((option) => option.key === key);
        if (chosen) void onChange(chosen.value);
      }}
    />
  );
};
