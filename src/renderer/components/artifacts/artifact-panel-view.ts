import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { artifactSummaryStatusLabel } from "../../../shared/artifacts";
import type { ArtifactDraftView, ArtifactReadResult, ArtifactSummary } from "../../../shared/types";
import { artifactMemberText, formatArtifactRelativeTimestamp } from "./artifact-detail";
import { artifactSubtitleParts } from "./artifact-version-selector";
import type { ArtifactListStatus } from "./artifact-list-tabs";
import type { PanelMode } from "./use-artifact-mutations";
import { appSentence, t } from "../../lib/i18n";

/** What the panel shows, worked out from what it holds: permissions, the list, the draft and the title. */
export function deriveArtifactPanelView(props: {
  detail: ArtifactReadResult | undefined;
  selectedSummary: ArtifactSummary | undefined;
  artifacts: ArtifactSummary[];
  selectedId: string | undefined;
  listStatus: ArtifactListStatus;
  mode: PanelMode;
  drafts: ArtifactDraftView[];
  selectedDraftId: string | undefined;
  showDiff: boolean;
}) {
  const { detail, selectedSummary, listStatus, mode, drafts, selectedDraftId, showDiff } = props;
  const me = ARTIFACT_USER_MEMBER;
  const isArchived = Boolean(detail?.summary.archivedAt);
  const canManageArtifact = detail ? me === ARTIFACT_USER_MEMBER || detail.summary.owner === me : false;
  const canEdit = detail && !isArchived ? me === ARTIFACT_USER_MEMBER || detail.summary.owner === me || detail.summary.contributors.includes(me) : false;
  const detailTitle = detail?.summary.name ?? selectedSummary?.name ?? "Paper";
  const activeArtifacts = props.artifacts.filter((artifact) => !artifact.archivedAt);
  const archivedArtifacts = props.artifacts.filter((artifact) => artifact.archivedAt);
  const visibleArtifacts = listStatus === "archived" ? archivedArtifacts : activeArtifacts;
  const isListMode = !props.selectedId && mode !== "create";
  const publishedDetail = detail?.lifecycle === "published" ? detail : undefined;
  const selectedDraft = !detail
    ? undefined
    : detail.lifecycle === "collecting_drafts"
      ? detail.drafts.find((draft) => draft.id === selectedDraftId) ?? detail.drafts[0]
      : drafts.find((draft) => draft.id === selectedDraftId);
  const signedViewed = publishedDetail ? publishedDetail.version.signatures.some((signature) => signature.signer === me) : false;
  // The current version of any paper is hers to sign (the User, 2026-12-31), an older one
  // only when she was asked to. `!showDiff`: the button beside the text renders only over
  // the content, and diffBusy can only be true while the Changes view is open.
  const signVersion = publishedDetail && !isArchived && mode !== "revise" && !selectedDraft && !showDiff && !signedViewed
    && (publishedDetail.version.version === publishedDetail.summary.headVersion || publishedDetail.summary.approval.requiredSigners.includes(me))
    ? publishedDetail.version.version : undefined;
  const subtitle = detail ? artifactSubtitleParts({
    lifecycle: detail.lifecycle,
    archived: isArchived,
    version: publishedDetail ? { version: publishedDetail.version.version, author: publishedDetail.version.author } : undefined,
    draft: selectedDraft,
    submittedDraftCount: detail.summary.submittedDraftCount,
    requiredDraftCount: detail.summary.requiredDraftCount,
    updatedLabel: appSentence(`Updated ${formatArtifactRelativeTimestamp(detail.summary.updatedAt)}`)
  }) : undefined;
  // Shown after the title only when the screen is not simply the current
  // version. A draft keeps its state ("Withdrawn") and draft collection its
  // progress, so neither can read as the live version; an older version is
  // just its number, the body announces the rest.
  const draftOnScreen = Boolean(detail && (selectedDraft || detail.lifecycle === "collecting_drafts"));
  const olderVersionOnScreen = Boolean(publishedDetail && publishedDetail.version.version !== publishedDetail.summary.headVersion);
  const titleTag = !subtitle ? undefined
    : draftOnScreen ? `${subtitle.prefix}${subtitle.strong}${subtitle.suffix}`
    : olderVersionOnScreen ? `${isArchived ? `${t("Archived")} · ` : ""}${subtitle.strong}`
    : isArchived ? t("Archived") : undefined;
  const menuMeta = detail ? [
    detail.summary.name,
    t("Owned by {owner}", { owner: artifactMemberText(detail.summary.owner) }),
    `${t(artifactSummaryStatusLabel(detail.summary))} · ${t("Updated {when}", { when: formatArtifactRelativeTimestamp(detail.summary.updatedAt) })}`
  ] : [];
  return {
    isArchived, canManageArtifact, canEdit, detailTitle, activeArtifacts, archivedArtifacts, visibleArtifacts,
    isListMode, publishedDetail, selectedDraft, signVersion, subtitle, titleTag, menuMeta
  };
}
