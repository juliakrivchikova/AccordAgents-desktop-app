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

/** Whether a paper has the signatures it needs. */
export type PaperSignature = "signed" | "not-signed" | "not-needed";

/** Of the version in force, also while a Draft stands over it (the User, 2027-01-02); none of a paper from a server of before statuses. */
export function signatureOf(paper: ArtifactSummary["paper"]): PaperSignature | undefined {
  if (!paper) return undefined;
  const state = paper.inForce?.approval.state;
  if (!paper.signable || state === "none-required") return "not-needed";
  return state === "approved" ? "signed" : "not-signed";
}

const SIGNATURE_LABELS: Record<PaperSignature, AppText> = { signed: "Signed", "not-signed": "Not signed", "not-needed": "Signature not needed" };

/** What still has to be signed stands out, what never will stays in the background. */
export const PaperSignaturePill = ({ signature }: { signature: PaperSignature }): JSX.Element => {
  useLocale();
  return <StatusPill complete={signature === "signed"} outline={signature === "not-signed" ? "strong" : signature === "not-needed" ? "subtle" : undefined}>{t(SIGNATURE_LABELS[signature])}</StatusPill>;
};

export const PaperStatusPill = ({ status: { status, label } }: { status: ShownStatus }): JSX.Element => {
  useLocale();
  return <span data-testid="paper-status" data-status={status}><StatusPill complete={status === "signed"} quiet={status === "draft"}>{t(label)}</StatusPill></span>;
};
