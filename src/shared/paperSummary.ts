import { computeArtifactApproval } from "./artifacts";
import type { HubArtifactRecord, HubArtifactState } from "./hubOps";
import { askedLocks, isUnsettled } from "./lockedChange";
import { joinedNotes, unsentDecisions, versionName } from "./paperStatus";
import { ARTIFACT_USER_MEMBER } from "./types";
import type { ArtifactSignature, ArtifactVersionMeta, PaperPublished, PaperStatus, PaperSummary } from "./types";

/**
 * Where a paper and each of its versions stand, from what the server keeps of
 * it: the same on the server, on each device's copy and on the phone, which
 * reads the server's state itself (HubArtifactState).
 */
export interface SignatureOfVersion {
  /** The number its version shows; none of a text that shows none any more. */
  version?: number;
  versionEventId: string;
  contentHash: string;
  signer: string;
  signedAt: string;
}

/** Who signed a paper's versions, and which one is in force; no version is, before the first. */
export interface PaperStanding {
  signatures: readonly SignatureOfVersion[];
  inForce?: { version: number; versionEventId: string };
}

/** A version without its text, as its revision has it. */
export interface ListedVersion {
  version: number;
  versionEventId: string;
  contentHash: string;
  author: string;
  note?: string;
  createdAt: string;
  /** Of an earlier version, when that is known. */
  published?: PaperPublished;
}

type PaperRecord = Pick<HubArtifactRecord, "headVersion" | "requiredSigners" | "decisions" | "locks" | "paper">;

/** What the members say of the changes of locked text they ask for. */
const whyAsked = ({ locks, decisions }: PaperRecord): string | undefined =>
  joinedNotes(askedLocks(locks).flatMap((lock) => (isUnsettled(lock, decisions) && lock.asked.why ? [lock.asked.why] : []))) || undefined;

export const signaturesOf = (signatures: readonly SignatureOfVersion[], versionEventId: string | undefined): ArtifactSignature[] =>
  signatures.filter((signature) => signature.versionEventId === versionEventId).map(({ signer, signedAt, contentHash }) => ({ signer, signedAt, versionEventId, contentHash }));

/** Nothing of a paper on a server of before statuses. */
export function paperSummary({ paper, requiredSigners, decisions }: PaperRecord, { signatures, inForce }: PaperStanding): PaperSummary | undefined {
  if (!paper) return undefined;
  const { head, signable, signableBy, signRequest, change, removed } = paper;
  const approval = computeArtifactApproval(signable ? requiredSigners : [], signable ? signaturesOf(signatures, inForce?.versionEventId) : []);
  const last = signable ? signatures.reduce<SignatureOfVersion | undefined>((newest, one) => (
    one.signer === ARTIFACT_USER_MEMBER && one.version !== undefined && one.version <= (inForce?.version ?? 0) && (newest?.version ?? 0) < one.version ? one : newest), undefined) : undefined;
  const unsent = unsentDecisions(decisions).length;
  return {
    status: head === "draft" ? "draft" : approval.state === "approved" ? "signed" : "published", signable, ...(signableBy ? { signableBy } : {}),
    ...(inForce ? { inForce: { ...inForce, approval } } : {}),
    ...(last ? { signedByUser: { version: last.version!, versionEventId: last.versionEventId, at: last.signedAt } } : {}),
    ...(unsent ? { unsentAnswers: unsent } : {}), ...(signRequest ? { signRequest } : {}), ...(change ? { change } : {}), ...(removed?.length ? { removed: removed.map(({ was: _was, ...question }) => question) } : {})
  };
}

/** A version as it is listed. What it is, is what was said as it was published; of a Draft whose text nobody changed yet, what is asked in it. */
export function versionMeta(record: PaperRecord, version: ListedVersion, signatures: readonly SignatureOfVersion[]): ArtifactVersionMeta {
  const { headVersion, paper } = record;
  const isHead = version.version === headVersion;
  const isDraft = isHead && paper?.head === "draft";
  const published = isHead ? paper?.published : version.published;
  const { version: number, versionEventId, contentHash, author } = version;
  return {
    version: number, versionEventId, contentHash, author, note: published?.note ?? version.note ?? (isDraft ? whyAsked(record) : undefined), createdAt: published?.at ?? version.createdAt,
    // Off, a paper's signatures are kept and shown nowhere; nobody signs a Draft.
    signatures: isDraft || paper?.signable === false ? [] : signaturesOf(signatures.filter((signature) => signature.contentHash === contentHash), versionEventId),
    ...(isDraft ? { draft: true } : {}), ...(published ? { publishedBy: published.by } : {})
  };
}

/** Where one version of a paper stands, in its lists of versions: signed, by everyone who signs the paper now. */
export const versionStatus = ({ draft, signatures }: Pick<ArtifactVersionMeta, "draft" | "signatures">, requiredSigners: readonly string[]): PaperStatus =>
  (draft ? "draft" : computeArtifactApproval([...requiredSigners], signatures).state === "approved" ? "signed" : "published");

/** One version in a list of them: "Draft", "v1 · Signed". */
export const versionLabel = (listed: ArtifactVersionMeta, requiredSigners: readonly string[]): string =>
  `${versionName(listed.version, listed.draft)}${listed.draft ? "" : ` · ${versionStatus(listed, requiredSigners) === "signed" ? "Signed" : "Published"}`}`;

const numbered = ({ projection, signatures }: HubArtifactState): SignatureOfVersion[] => {
  const numbers = new Map(projection.map(({ version, versionEventId }) => [versionEventId, version]));
  return signatures.map((signature) => ({ ...signature, ...(numbers.has(signature.versionEventId) ? { version: numbers.get(signature.versionEventId)! } : {}) }));
};

/** The same of a paper as the server's state has it. */
export function standingOfState(state: HubArtifactState): PaperStanding {
  const { record: { headVersion, paper }, projection } = state;
  const inForce = projection.find(({ version }) => version === headVersion - (paper?.head === "draft" ? 1 : 0));
  return { signatures: numbered(state), ...(inForce ? { inForce } : {}) };
}

/** Its versions, the first one first. */
export function versionsOfState(state: HubArtifactState): ArtifactVersionMeta[] {
  const signatures = numbered(state);
  return state.projection.flatMap(({ version, versionEventId }) => {
    const revision = state.revisions.find((one) => one.versionEventId === versionEventId);
    return revision ? [versionMeta(state.record, { ...revision, version }, signatures)] : [];
  });
}
