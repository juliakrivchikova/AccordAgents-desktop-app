import type { RefObject } from "react";
import { FilePlusIcon, XIcon } from "@phosphor-icons/react";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { ArtifactDraftView, ArtifactReadResult, PublishedArtifactReadResult } from "../../../shared/types";
import { IconButton, PanelBackButton } from "../primitives";
import { ArtifactActionsMenu } from "./artifact-actions-menu";
import { ArtifactVersionSubmenu, type ArtifactSubtitleParts } from "./artifact-version-selector";
import type { PanelMode } from "./use-artifact-mutations";

export function ArtifactsPanelHeader(props: {
  selectedId?: string;
  mode: PanelMode;
  isListMode: boolean;
  detail?: ArtifactReadResult;
  detailTitle: string;
  subtitle?: ArtifactSubtitleParts;
  titleTag?: string;
  menuMeta: string[];
  publishedDetail?: PublishedArtifactReadResult;
  drafts: ArtifactDraftView[];
  selectedDraft?: ArtifactDraftView;
  showDiff: boolean;
  menuSignVersion?: number;
  isArchived: boolean;
  canEdit: boolean;
  canManageArtifact: boolean;
  busy: boolean;
  renaming: boolean;
  renameValue: string;
  accessButtonRef: RefObject<HTMLButtonElement>;
  onRenameValueChange: (value: string) => void;
  /** None where there is nowhere to go back to. */
  onBack?: () => void;
  onNew: () => void;
  onClose: () => void;
  onSubmitRename: () => void;
  onCancelRename: () => void;
  onShowVersion: (version: number) => void;
  onShowDraft: (draftId: string) => void;
  onShowDiffChange: (showDiff: boolean) => void;
  onSign: () => void;
  onStartRename: () => void;
  onOpenAccess: () => void;
  onArchivedChange: (archived: boolean) => void;
}): JSX.Element {
  useLocale();
  const { selectedId, mode, detail, subtitle, publishedDetail, selectedDraft, drafts } = props;
  return (
  <div data-titlebar className={`artifacts-panel-header${selectedId ? " is-detail" : ""}${props.isListMode ? " is-list" : ""}`}>
    <PanelBackButton onBack={props.onBack} />
    <div className="artifacts-panel-title-block">
      {props.renaming && detail ? (
        <div className="artifact-rename-row">
          <input value={props.renameValue} onChange={(event) => props.onRenameValueChange(event.target.value)} aria-label={t("New artifact name")} />
          <button type="button" className="artifact-primary-action" disabled={props.busy || !props.renameValue.trim()} onClick={props.onSubmitRename}>{t("Save")}</button>
          <button type="button" className="artifact-secondary-action" onClick={props.onCancelRename}>{t("Cancel")}</button>
        </div>
      ) : selectedId && mode !== "create" && detail && subtitle ? (
        <>
          <h3 className="artifacts-panel-title">
            <ArtifactActionsMenu
              title={detail.summary.name}
              tag={props.titleTag ? t(props.titleTag) : undefined}
              approved={detail.summary.approval.state === "approved"}
              meta={props.menuMeta}
              versionMenu={(
                <ArtifactVersionSubmenu
                  key={detail.summary.id}
                  label={`${subtitle.prefix}${subtitle.strong}${subtitle.suffix}`}
                  selectedVersion={selectedDraft ? undefined : publishedDetail?.version.version}
                  headVersion={publishedDetail?.summary.headVersion}
                  history={publishedDetail?.history ?? []}
                  drafts={detail.lifecycle === "collecting_drafts" ? detail.drafts : drafts}
                  selectedDraftId={selectedDraft?.id}
                  requiredSigners={detail.summary.approval.requiredSigners}
                  disabled={mode === "revise"}
                  onShowVersion={props.onShowVersion}
                  onShowDraft={props.onShowDraft}
                />
              )}
              view={publishedDetail && mode !== "revise" && !selectedDraft && publishedDetail.version.version > 1
                ? { showDiff: props.showDiff, fromVersion: publishedDetail.version.version - 1, onChange: props.onShowDiffChange }
                : undefined}
              signVersion={props.menuSignVersion}
              archived={props.isArchived}
              canRename={Boolean(props.canEdit)}
              canManage={props.canManageArtifact}
              busy={props.busy}
              triggerRef={props.accessButtonRef}
              onSign={props.onSign}
              onRename={props.onStartRename}
              onOpenAccess={props.onOpenAccess}
              onArchivedChange={props.onArchivedChange}
            />
          </h3>
        </>
      ) : (
        <h3 className="artifacts-panel-title">
          <span>{mode === "create" ? t("New artifact") : selectedId ? t(props.detailTitle) : t("Artifacts")}</span>
        </h3>
      )}
    </div>
    {!selectedId && mode !== "create" && (
      <IconButton
        label={t("New artifact")}
        icon={FilePlusIcon}
        tooltip={t("New artifact")}
        onClick={props.onNew}
      />
    )}
    <IconButton label={t("Close artifacts")} icon={XIcon} onClick={props.onClose} />
  </div>
  );
}
