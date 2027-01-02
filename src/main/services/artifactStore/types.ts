import type { ArtifactDecision, ArtifactFile, ArtifactLock, PaperPublished, PaperSignRequest, PaperState, VersionMarks } from "../../../shared/types";
import type { ArtifactRevision } from "../artifactRevisions";

/** Runs this store's SQL through another connection (the server's own
 *  database session) instead of a sqlite3 process per statement. */
export interface ArtifactSqlExecutor {
  queryJson<T>(sql: string): Promise<T[]>;
  queryText(sql: string): Promise<string>;
  runSql(sql: string): Promise<void>;
}

export interface ArtifactRecord {
  id: string;
  conversationId: string;
  name: string;
  owner: string;
  contributors: string[];
  requiredSigners: string[];
  labels: string[];
  lifecycle: "collecting_drafts" | "published";
  allowedDraftAuthors: string[];
  requiredDraftAuthors: string[];
  audiencePolicyByAuthor: Record<string, { allowedReaders: string[]; requiredReaders: string[] }>;
  draftRosterRevision: number;
  headVersion: number;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  /** The chat message this collection was started for (see types.ts). */
  originMessageId?: string;
  /** The unsigned rationale (HubArtifactRecord). */
  rationale?: string;
  /** What the document answers or is about, fixed at creation (HubArtifactRecord). */
  subject?: string;
  /** The locked text of the head version. */
  locks?: ArtifactLock[];
  /** The questions of the head version, with what the User answered. */
  decisions?: ArtifactDecision[];
  /** The files of the head version. */
  files?: ArtifactFile[];
  /** Where it stands; none in a copy of a paper on a server of before that. */
  paper?: StoredPaper;
}

/** What the server keeps of where a paper stands, beside what it tells devices of it. */
export interface StoredPaper extends PaperState {
  /** Of its last change: the next goes through only over the very state it was decided on. */
  edit?: string;
  /** The members, by handle, refused a change while the User was at the Draft: each is told once she is done. */
  refused?: string[];
  /** The Draft as she read it (`was`), where her own message has only given it another id since (`now`): what she sends next is still about what she read. */
  hers?: { was: string[]; now: string };
  /** The signature asked of her before she began to change an answer: asked again when she leaves the answers as they were. */
  asked?: PaperSignRequest;
  /** The signature asked of her before messages of hers (`by`) took the card down: asked again when the last of them is taken out of the queue. */
  takenDown?: { request: PaperSignRequest; by: string[] };
  /** The request for her signature (PaperSignRequest.id) she last said Not now to: a task's card that stood for it says so. */
  notNow?: { id: string; at: string };
}

/** One change of a paper: from the state it was decided on to the one it leaves (artifacts/paperMoves.ts). */
export interface PaperMove {
  from: { record: ArtifactRecord; head?: string };
  /** With a new `paper.edit`. */
  record: ArtifactRecord & { paper: StoredPaper };
  /** The revision the head version is. */
  head: string;
  /** Written by it, in their order. */
  revisions: ArtifactRevision[];
  /** What stands with the versions that are not the head any more. */
  frozen: FrozenMarks[];
  /** Made with it, on a version that is out. */
  signature?: Pick<ArtifactSignatureRecord, "versionEventId" | "contentHash" | "signer" | "signedAt">;
}

/** What a copy has of a revision, by the hashes the server lists (HubArtifactRevisionMeta). */
export interface HeldRevision { contentHash: string; marksHash?: string }

export interface FrozenMarks { versionEventId: string; marks: VersionMarks }

export interface ArtifactDraftRecord {
  id: string;
  artifactId: string;
  author: string;
  state: "editing" | "submitted" | "superseded" | "withdrawn";
  content: string;
  readers: string[];
  editRevision: number;
  supersedesDraftId?: string;
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
  /** The version it is proposed for; absent: the first. */
  forVersion?: number;
}

export interface ArtifactVersionSourceRecord {
  artifactId: string;
  version: number;
  draftId: string;
  author: string;
  submittedAt: string;
  contentHash: string;
  disposition: "considered" | "excluded";
  exclusionRationale?: string;
}

export interface ArtifactOperationRecord {
  conversationId: string;
  artifactId?: string;
  actor: string;
  operationKind: string;
  operationId: string;
  requestHash: string;
  resultJson: string;
  createdAt: string;
}

export interface ArtifactEventRecord {
  id: string;
  conversationId: string;
  artifactId: string;
  kind: string;
  actor: string;
  content: string;
  createdAt: string;
  deliveredAt?: string;
}

export interface ArtifactVersionRecord {
  artifactId: string;
  version: number;
  versionEventId?: string;
  contentHash?: string;
  baseVersionEventId?: string;
  content: string;
  author: string;
  note?: string;
  createdAt: string;
}

export interface ArtifactVersionMetaRecord {
  artifactId: string;
  version: number;
  versionEventId: string;
  contentHash: string;
  author: string;
  note?: string;
  createdAt: string;
  /** Of an earlier version: what stood with it, when that is known. */
  published?: PaperPublished;
}

export interface ArtifactSignatureRecord {
  artifactId: string;
  version?: number;
  versionEventId: string;
  contentHash: string;
  signer: string;
  signedAt: string;
}
