import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { artifactSummaryStatusLabel } from "../../../shared/artifacts";
import { isDraft, paperStatusLabel } from "../../../shared/paperStatus";
import type { ArtifactDraftView, ArtifactReadResult, ArtifactSummary, PublishedArtifactReadResult } from "../../../shared/types";
import { artifactMemberText, formatArtifactRelativeTimestamp } from "./artifact-detail";
import { artifactSubtitleParts } from "./artifact-version-selector";
import type { ArtifactListStatus } from "./artifact-list-tabs";
import type { PanelMode } from "./use-artifact-mutations";
import { appSentence, t } from "../../lib/i18n";

/** The version in force of a paper that is there to be signed; on a server of before statuses the current one of any paper (the User, 2026-12-31), and an older one she was asked to sign. */
function canBeSigned({ summary: { headVersion, approval, paper }, version: { version } }: PublishedArtifactReadResult): boolean {
  if (paper) return paper.signable && paper.inForce?.version === version;
  return version === headVersion || approval.requiredSigners.includes(ARTIFACT_USER_MEMBER);
}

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
  // `!showDiff`: the button beside the text renders only over
  // the content, and diffBusy can only be true while the Changes view is open.
  const isTextRead = Boolean(publishedDetail && !isArchived && mode !== "revise" && !selectedDraft && !showDiff);
  const signVersion = publishedDetail && isTextRead && !signedViewed && canBeSigned(publishedDetail) ? publishedDetail.version.version : undefined;
  const isDraftRead = Boolean(publishedDetail && isTextRead && isDraft(publishedDetail.summary) && publishedDetail.version.version === publishedDetail.summary.headVersion);
  const subtitle = detail ? artifactSubtitleParts({
    lifecycle: detail.lifecycle,
    archived: isArchived,
    version: publishedDetail ? { version: publishedDetail.version.version, author: publishedDetail.version.author, draft: isDraft(publishedDetail.summary) && publishedDetail.version.version === publishedDetail.summary.headVersion ? true : undefined } : undefined,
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
    // Of a paper with a status the pill beside the title says it.
    : olderVersionOnScreen && !detail?.summary.paper ? `${isArchived ? `${t("Archived")} · ` : ""}${subtitle.strong}`
    : isArchived ? t("Archived") : undefined;
  const menuMeta = detail ? [
    detail.summary.name,
    t("Owned by {owner}", { owner: artifactMemberText(detail.summary.owner) }),
    `${t(detail.summary.paper && detail.lifecycle === "published" ? paperStatusLabel(detail.summary) : artifactSummaryStatusLabel(detail.summary))} · ${t("Updated {when}", { when: formatArtifactRelativeTimestamp(detail.summary.updatedAt) })}`
  ] : [];
  return {
    isArchived, canManageArtifact, canEdit, detailTitle, activeArtifacts, archivedArtifacts, visibleArtifacts,
    isListMode, publishedDetail, selectedDraft, signVersion, isDraftRead, subtitle, titleTag, menuMeta
  };
}
