import { t, useLocale } from "@/renderer/lib/i18n";
import type { ArtifactDraftContent, CollectingArtifactReadResult } from "../../../shared/types";
import { ArtifactContentSurface, PaperActions } from "./artifact-content-surface";

// Title, actions and the picker of proposals live in the panel header; the body is the
// chosen one's content. The first is shown until another is picked.
export function ArtifactDraftInbox(props: { detail: CollectingArtifactReadResult; selectedDraftId?: string }): JSX.Element {
  useLocale();
  const { detail } = props;
  const selectedDraft = detail.drafts.find((draft) => draft.id === props.selectedDraftId) ?? detail.drafts[0];
  const selectedContent = selectedDraft?.hasContent ? selectedDraft as ArtifactDraftContent : undefined;

  return (
    <div className="artifacts-panel-body artifact-detail artifact-draft-inbox" data-testid="artifact-draft-inbox">
      {detail.drafts.length === 0 ? (
        <div className="artifacts-empty artifact-draft-empty">{t("No proposals yet.")}</div>
      ) : selectedContent ? (
        <ArtifactContentSurface content={selectedContent.content} testId="artifact-draft-content" actions={<PaperActions floating content={selectedContent.content} />} />
      ) : (
        <div className="artifact-draft-unavailable">{t("Proposal content is unavailable.")}</div>
      )}
    </div>
  );
}
