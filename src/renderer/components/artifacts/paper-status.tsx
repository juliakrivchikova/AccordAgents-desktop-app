import { computeArtifactApproval } from "../../../shared/artifacts";
import { paperStatusLabel } from "../../../shared/paperStatus";
import type { ArtifactApproval, ArtifactReadResult, ArtifactSummary, PaperStatus, PublishedArtifactReadResult } from "../../../shared/types";
import { appSentence, t, useLocale, type AppText } from "../../lib/i18n";
import { StatusPill } from "../members/member-chips";

export interface ShownStatus {
  status: PaperStatus;
  label: AppText;
}

/** Who signs the version on screen, and who did: an older one keeps its own signatures. */
export function shownApproval(detail: ArtifactReadResult): ArtifactApproval {
  const { summary } = detail;
  if (detail.lifecycle !== "published" || detail.version.version === summary.headVersion) return summary.approval;
  return computeArtifactApproval(summary.approval.requiredSigners, detail.version.signatures);
}

/** Where the version on screen stands; none of a paper from a server of before statuses. */
export function shownStatus(detail: PublishedArtifactReadResult): ShownStatus | undefined {
  const { summary, version: { version } } = detail;
  if (!summary.paper) return undefined;
  if (version === summary.headVersion) return statusOfPaper(summary);
  const isSigned = summary.paper.signable && shownApproval(detail).state === "approved";
  return { status: isSigned ? "signed" : "published", label: appSentence(`v${version} · ${isSigned ? "Signed" : "Published"}`) };
}

/** Where a paper stands now. */
export const statusOfPaper = (summary: Pick<ArtifactSummary, "headVersion" | "paper">): ShownStatus | undefined =>
  summary.paper && { status: summary.paper.status, label: paperStatusLabel(summary) };

export const PaperStatusPill = ({ status: { status, label } }: { status: ShownStatus }): JSX.Element => {
  useLocale();
  return <span data-testid="paper-status" data-status={status}><StatusPill complete={status === "signed"} quiet={status === "draft"}>{t(label)}</StatusPill></span>;
};
