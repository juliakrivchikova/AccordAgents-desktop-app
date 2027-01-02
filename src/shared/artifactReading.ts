import { artifactApprovalShortLabel, artifactMemberLabel, artifactSummaryStatusLabel, computeArtifactApproval, versionSigners } from "./artifacts";
import type { HubArtifactState } from "./hubOps";
import { paperStatusLabel } from "./paperStatus";
import { paperSummary, standingOfState, versionLabel, versionsOfState } from "./paperSummary";
import type { PaperSummary } from "./types";

/** A document as a device that only reads it shows it (the phone): its name,
 *  its status line, its subject and who signs the version on screen, read
 *  from the server's copy by the desktop's rules (summaryFromRecord). */
export interface ArtifactReading {
  name: string;
  status: string;
  /** Who signs the version, in order, and whether each has. */
  signers: { handle: string; signed: boolean }[];
  /** What the document answers or is about, fixed when it was created. */
  subject?: string;
  /** The version, whose body is read by its id; none while drafts are collected. */
  head?: { versionEventId: string; contentHash: string };
  /** Where the paper stands; absent, its server is older than that. */
  paper?: PaperSummary;
  /** What the content rests on: shown apart, nobody signed it. */
  rationale?: string;
  /** The document asks for signatures, so its rationale is marked as not signed. */
  asksSignatures?: boolean;
}

/** `version`: an earlier one that is on screen, in place of the current one. */
export function artifactReading(state: HubArtifactState, version = state.record.headVersion): ArtifactReading {
  const record = state.record;
  const paper = paperSummary(record, standingOfState(state));
  const isCurrent = version === record.headVersion;
  const head = record.lifecycle === "published" ? versionsOfState(state).find((listed) => listed.version === version) : undefined;
  const approval = computeArtifactApproval(paper?.signable === false ? [] : record.requiredSigners, head?.signatures ?? []);
  const submitted = new Set(state.drafts.filter((draft) => draft.state === "submitted").map((draft) => draft.author));
  const status = head
    ? paper ? isCurrent ? paperStatusLabel({ headVersion: version, paper }) : versionLabel(head, record.requiredSigners)
      : `v${version} by ${artifactMemberLabel(head.author)}${approval.state === "none-required" ? "" : ` · ${artifactApprovalShortLabel(approval)}`}`
    : artifactSummaryStatusLabel({
      lifecycle: record.lifecycle, headVersion: record.headVersion, approval,
      requiredDraftCount: record.requiredDraftAuthors.length,
      submittedDraftCount: record.requiredDraftAuthors.filter((author) => submitted.has(author)).length
    });
  const signers = versionSigners(approval);
  return {
    name: record.name,
    status: `${record.archivedAt ? "Archived · " : ""}${status}`,
    signers,
    ...(record.subject ? { subject: record.subject } : {}),
    ...(head ? { head: { versionEventId: head.versionEventId, contentHash: head.contentHash } } : {}),
    ...(paper ? { paper } : {}),
    ...(head && isCurrent && record.rationale ? { rationale: record.rationale, asksSignatures: signers.length > 0 } : {})
  };
}
