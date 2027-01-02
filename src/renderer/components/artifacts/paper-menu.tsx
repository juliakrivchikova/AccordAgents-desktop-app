import type { ReactNode, Ref } from "react";

import { ArtifactActionsMenu } from "./artifact-actions-menu";
import { ArtifactVersionSubmenu } from "./artifact-version-selector";
import { shownStatus } from "./paper-status";
import type { OpenPaper } from "./use-open-paper";

interface PaperMenuProps {
  paper: OpenPaper;
  triggerRef?: Ref<HTMLButtonElement>;
  /** In a tab of the window of papers: what that adds. What is done with the text, and who wrote it, stands there on its own. */
  tabItems?: ReactNode;
}

/** The name of an open paper, which opens its menu. */
export const PaperMenu = ({ paper, triggerRef, tabItems }: PaperMenuProps): JSX.Element | null => {
  const { detail, publishedDetail, selectedDraft, subtitle, mode, showDiff } = paper;
  if (!detail || !subtitle) return null;
  const isInTab = tabItems !== undefined;
  return (
    <ArtifactActionsMenu
      title={detail.summary.name}
      tag={isInTab ? undefined : paper.titleTag}
      approved={!isInTab && !(publishedDetail && shownStatus(publishedDetail)) && detail.summary.approval.state === "approved"}
      meta={isInTab ? [] : paper.menuMeta}
      versionMenu={(
        <ArtifactVersionSubmenu
          key={detail.summary.id}
          label={isInTab ? subtitle.strong : `${subtitle.prefix}${subtitle.strong}${subtitle.suffix}`}
          selectedVersion={selectedDraft ? undefined : publishedDetail?.version.version}
          headVersion={publishedDetail?.summary.headVersion}
          history={publishedDetail?.history ?? []}
          drafts={detail.lifecycle === "collecting_drafts" ? detail.drafts : paper.drafts}
          selectedDraftId={selectedDraft?.id}
          requiredSigners={detail.summary.approval.requiredSigners}
          hasStatus={Boolean(detail.summary.paper)}
          disabled={mode === "revise"}
          onShowVersion={paper.showVersion}
          onShowDraft={paper.showDraft}
        />
      )}
      view={!isInTab && publishedDetail && mode !== "revise" && !selectedDraft && publishedDetail.version.version > 1
        ? { showDiff, fromVersion: publishedDetail.version.version - 1, onChange: paper.changeShowDiff }
        : undefined}
      signVersion={isInTab ? undefined : paper.signVersion}
      publish={isInTab ? undefined : paper.publish}
      archived={paper.isArchived}
      canRename={Boolean(paper.canEdit)}
      canManage={paper.canManageArtifact}
      busy={paper.busy || paper.diffBusy}
      triggerRef={triggerRef}
      onSign={paper.submitSign}
      onRename={paper.startRename}
      onOpenAccess={paper.toggleAccess}
      onArchivedChange={paper.submitArchived}
      tabItems={tabItems}
    />
  );
};
