import { artifactApprovalShortLabel, artifactMemberLabel, artifactSummaryStatusLabel, computeArtifactApproval } from "./artifacts";
import type { HubArtifactState } from "./hubOps";

/** A document as a device that only reads it shows it (the phone): its name,
 *  its status line, its subject and who signs the current version, read
 *  from the server's copy by the desktop's rules (summaryFromRecord). */
export interface ArtifactReading {
  name: string;
  status: string;
  /** Who signs the current version, in order, and whether each has. */
  signers: { handle: string; signed: boolean }[];
  /** What the document answers or is about, fixed when it was created. */
  subject?: string;
  /** The current version, whose body is read by its id; none while drafts are collected. */
  head?: { versionEventId: string };
  /** What the content rests on: shown apart, nobody signed it. */
  rationale?: string;
  /** The document asks for signatures, so its rationale is marked as not signed. */
  asksSignatures?: boolean;
}

export function artifactReading(state: HubArtifactState): ArtifactReading {
  const record = state.record;
  const headId = record.lifecycle === "published"
    ? state.projection.find((row) => row.version === record.headVersion)?.versionEventId : undefined;
  const head = headId ? state.revisions.find((revision) => revision.versionEventId === headId) : undefined;
  const signatures = head
    ? state.signatures.filter((signature) => signature.versionEventId === head.versionEventId && signature.contentHash === head.contentHash) : [];
  const approval = computeArtifactApproval(record.requiredSigners, signatures);
  const submitted = new Set(state.drafts.filter((draft) => draft.state === "submitted").map((draft) => draft.author));
  const status = head
    ? `v${record.headVersion} by ${artifactMemberLabel(head.author)}${approval.state === "none-required" ? "" : ` · ${artifactApprovalShortLabel(approval)}`}`
    : artifactSummaryStatusLabel({
      lifecycle: record.lifecycle, headVersion: record.headVersion, approval,
      requiredDraftCount: record.requiredDraftAuthors.length,
      submittedDraftCount: record.requiredDraftAuthors.filter((author) => submitted.has(author)).length
    });
  return {
    name: record.name,
    status: `${record.archivedAt ? "Archived · " : ""}${status}`,
    signers: approval.requiredSigners.map((handle) => ({ handle, signed: approval.signedCurrent.includes(handle) })),
    ...(record.subject ? { subject: record.subject } : {}),
    ...(head ? { head: { versionEventId: head.versionEventId } } : {}),
    ...(head && record.rationale ? { rationale: record.rationale, asksSignatures: approval.requiredSigners.length > 0 } : {})
  };
}
