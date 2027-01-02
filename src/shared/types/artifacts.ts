import type { Passage } from "./chatComments";
import type { ChatFileAttachment, ChatFileInput } from "./messages";
import type { PaperSummary } from "./papers";

// --- Artifacts -------------------------------------------------------------
// Named, versioned, signable work products scoped to one chat. Artifacts live
// in their own SQLite tables (not in conversation payloads) so they survive
// context compaction, agent session resets, and app restarts. The User's
// server owns them and decides every change; each device keeps a copy it
// reads. Members are addressed by normalized handle ("gera") or the reserved
// "user" for the human.

export const ARTIFACT_USER_MEMBER = "user";

export type ArtifactLifecycle = "collecting_drafts" | "published";

export type ArtifactDraftState = "editing" | "submitted" | "superseded" | "withdrawn";

export type ArtifactSourceDisposition = "considered" | "excluded";

export interface ArtifactDraftAudiencePolicy {
  allowedReaders: string[];
  requiredReaders: string[];
}

export type ArtifactDraftAudiencePolicyByAuthor = Record<string, ArtifactDraftAudiencePolicy>;

export interface ArtifactSignature {
  signer: string;
  signedAt: string;
  versionEventId?: string;
  contentHash?: string;
}

export interface ArtifactVersionMeta {
  version: number;
  versionEventId: string;
  contentHash: string;
  author: string;
  note?: string;
  createdAt: string;
  signatures: ArtifactSignature[];
  /** It is the Draft: shown as "Draft", without its number. */
  draft?: true;
  /** Who made it a version, where that is known: a member by handle, or the User. */
  publishedBy?: string;
}

export interface ArtifactVersionContent extends ArtifactVersionMeta {
  content: string;
}

export interface ArtifactVersionSource {
  draftId: string;
  author: string;
  submittedAt: string;
  contentHash: string;
  disposition: ArtifactSourceDisposition;
  exclusionRationale?: string;
}

/** Text of the current version only the User lets change: every new version
 *  must keep it as it is (lockedText.ts). The User sets and removes it. */
export interface ArtifactLock {
  id: string;
  setAt: string;
  /** Where it stands in the current version. */
  passage: Passage;
  /** A member asks to change it whole (lockedChange.ts). */
  asked?: LockedChangeAsked;
  /** Members ask to change pieces of it (askedPiece.ts), each a question of its own; no piece meets another. */
  asks?: LockedPieceAsked[];
  /** The changes of its pieces the User allowed, as the server made them, oldest first: her computer follows them from the text it agreed to last. */
  made?: LockedPieceMade[];
  /** It reads as it does because the User allowed that from her phone: her computer checks it. */
  allowed?: LockedChangeAllowed;
  /** How many letters beside its ends the User unlocked out of the same lock: locked again, they are one lock with it. */
  opened?: { before?: number; after?: number };
}

/** One change of a locked text that a member asks the User for. What she
 *  answers is a decision of the paper, as with its other questions. */
export interface LockedChangeAsked {
  id: string;
  /** The piece of the locked text it is about, as it is written; absent, all of that text. */
  from?: string;
  /** What that would become, as markdown. */
  to: string;
  why?: string;
  /** The member, by handle. */
  by: string;
  at: string;
}

export interface LockedPieceAsked extends LockedChangeAsked {
  from: string;
  /** Where the piece stands in the current version. */
  passage: Passage;
}

/** A change of a piece of locked text, in its place since `version`: who allowed it, when and with what (DecisionAnswer). */
export interface LockedPieceMade extends Pick<LockedPieceAsked, "id" | "from" | "to">, Pick<DecisionAnswer, "at" | "messageId" | "confirmation"> {
  version: number;
  /** The text it was made in, by its id; absent, the version before. */
  base?: string;
  /** Where the piece began: words of the locked text before it. */
  start: number;
}

/** What came of a change of a piece of locked text the User allowed: the version it is in (`draft`: that one is not out yet), or why it is in none. */
export type LockedChangeOutcome = { version: number; draft?: true } | { problem: string };

/** A request about locked text that her message declined, as it stood: taken out of the queue, the message gives it back. */
export interface DeclinedRequest {
  lockId: string;
  asked: LockedChangeAsked;
  /** Its place among the requests about pieces of that text. */
  index: number;
}

export interface LockedChangeAllowed {
  /** The change it was (LockedChangeAsked.id), and the text it made. */
  id: string;
  to: string;
  confirmation: PhoneConfirmation;
}

/** The word of a phone of the User's that it was she who allowed a change of
 *  locked text (Face ID or the phone's passcode; phoneConfirmation.ts). */
export interface PhoneConfirmation {
  deviceId: string;
  /** What she allowed with it, a line for each change (lockedChangeLine). */
  covers: string[];
  /** What the system answered, in base64url, as WebAuthn gives it. */
  authenticatorData: string;
  clientDataJSON: string;
  /** The phone's own signature under all of it. */
  signature: string;
}

export interface DecisionOption {
  label: string;
  /** What choosing it means. */
  description?: string;
  /** A picture of it: a file of the paper, by its name as written. */
  picture?: string;
}

/** A question to the User that stands in a paper's text (decisionCards.ts). */
export interface DecisionCard {
  /** Its own among the paper's cards, the same in every version. */
  id: string;
  question: string;
  options: DecisionOption[];
  /** Which option its author recommends. */
  recommended?: number;
  /** It asks to change this locked text (lockedChange.ts): it stands in no paper's text. */
  lock?: ArtifactLock & { asked: LockedChangeAsked };
}

/** What the User answered. */
export interface DecisionAnswer {
  /** The option's label; none, the words are her own. */
  option?: string;
  words?: string;
  /** What she wrote about the option, where it asks for that (asksWhy, lockedChange.ts). */
  why?: string;
  at: string;
  /** Her message that carried it; empty while `unsent`. */
  messageId: string;
  /** Picked and not sent: the paper has it, its member was not told. */
  unsent?: true;
  /** Where it allows a change of locked text and came from her phone. */
  confirmation?: PhoneConfirmation;
}

/** A file of a paper: a picture that stands in its text, or one listed under it (paperFiles.ts). */
export interface ArtifactFile extends ChatFileAttachment {
  /** Of a picture, when they could be told. */
  width?: number;
  height?: number;
  /** The member, by handle, or the User. */
  addedBy: string;
  /** A version's text shows it: it is part of the text, not of the list. */
  inText?: true;
}

/** A question of the current version. Without an answer it waits for the User. */
export interface ArtifactDecision {
  id: string;
  question: string;
  answer?: DecisionAnswer;
  /** Beside an `unsent` answer: the one her last message carried, which its member goes by. */
  sent?: DecisionAnswer;
}

/** An artifact of a chat with questions that wait for the User, on its current version. */
export interface OpenDecisions {
  artifactId: string;
  version: number;
  open: number;
}

export type ArtifactApprovalState = "none-required" | "unsigned" | "partially-signed" | "approved";

export interface ArtifactApproval {
  state: ArtifactApprovalState;
  requiredSigners: string[];
  // Required signers who have signed the CURRENT (head) version.
  signedCurrent: string[];
  // The User signed the current version though it was not asked of her: no later version waits for her.
  userSignedUnasked?: true;
}

/** One piece of a changed text: as it was and stays, taken out, or put in. */
export interface ChangedPiece {
  kind?: "removed" | "added";
  text: string;
}

/** What was done to one locked text around the app; no pieces when only its lock was taken off. */
export interface UndoneChange {
  lockId: string;
  pieces: ChangedPiece[];
}

/** Something changed the User's locked text around the app, and the app put
 *  it back. Shown until she says OK. */
export interface RestoredLockedText {
  at: string;
  /** The version that is the current one again. */
  version: number;
  changes: UndoneChange[];
  /** Not undone: the app's own record of the locked text was removed or replaced around it, so only she can tell whether the text is as she locked it. */
  unverified?: true;
}

/** Where one of the chat's Accords stands by the record of its document, whatever the chat has loaded of its lines. */
export interface AccordRecord {
  launchMessageId: string;
  artifactId: string;
  name: string;
  owner: string;
  createdAt: string;
  /** Who has to write a draft, and whose is in. */
  draftAuthors: string[];
  submitted: string[];
  /** The newest published version. */
  version?: { number: number; author: string; note?: string };
  requiredSigners: string[];
  /** Who signed that version. */
  signed: string[];
  archived?: true;
}

export interface ArtifactSummary {
  id: string;
  conversationId: string;
  name: string;
  owner: string;
  contributors: string[];
  labels: string[];
  lifecycle: ArtifactLifecycle;
  headVersion: number;
  draftRosterRevision: number;
  requiredDraftCount: number;
  submittedDraftCount: number;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  /** The chat message the document was started for, when the app recorded
   *  one: that message's card in the chat shows the document's progress. */
  originMessageId?: string;
  approval: ArtifactApproval;
  /** Questions of the current version that wait for the User, and which they are (DecisionCard.id). */
  openDecisions?: number;
  openDecisionIds?: string[];
  /** Where the paper stands; absent from a server of before that, whose papers are shown as they were. */
  paper?: PaperSummary;
  /** On the User's computer only. */
  restored?: RestoredLockedText;
  /** Of a document of the chat's Accords, for the User's screens only. */
  accordRecord?: AccordRecord;
}

export interface PublishedArtifactReadResult {
  lifecycle: "published";
  summary: ArtifactSummary;
  version: ArtifactVersionContent;
  /** What the document answers or is about, set when it was created and
   *  never changed afterwards; not part of any version, so nobody signs it.
   *  Absent when its creator gave none. */
  subject?: string;
  /** The document's rationale: not signed, and the same for every version. */
  rationale?: string;
  history?: ArtifactVersionMeta[];
  sources?: ArtifactVersionSource[];
  /** The locked text; only with the current version. */
  locks?: ArtifactLock[];
  /** Its questions and what the User answered; of an earlier version, as they stood when it was published (none known of one published before papers had a status). */
  decisions?: ArtifactDecision[];
  /** Only the answer to locking and unlocking has it: the locks that went by that, taken off, split or made one with another. */
  replaced?: LocksBefore;
  /** Its files; of an earlier version, those it was published with. */
  files?: ArtifactFile[];
}

export interface ArtifactDraftSummary {
  id: string;
  artifactId: string;
  author: string;
  state: ArtifactDraftState;
  editRevision: number;
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
  supersedesDraftId?: string;
  /** The version it was proposed for; absent: the first. */
  forVersion?: number;
  hasContent: boolean;
}

export interface ArtifactDraftContent extends ArtifactDraftSummary {
  hasContent: true;
  content: string;
  readers: string[];
  effectiveReaders: string[];
}

export type ArtifactDraftView = ArtifactDraftSummary | ArtifactDraftContent;

export interface CollectingArtifactReadResult {
  lifecycle: "collecting_drafts";
  summary: ArtifactSummary;
  /** As PublishedArtifactReadResult.subject. */
  subject?: string;
  allowedDraftAuthors: string[];
  requiredDraftAuthors: string[];
  audiencePolicyByAuthor: ArtifactDraftAudiencePolicyByAuthor;
  drafts: ArtifactDraftView[];
  missingRequiredAuthors: string[];
  readyToPublish: boolean;
}

export type ArtifactReadResult = PublishedArtifactReadResult | CollectingArtifactReadResult;

export interface ArtifactDiffResult {
  summary: ArtifactSummary;
  fromVersion: number;
  toVersion: number;
  diff: string;
}

export type ArtifactErrorCode =
  | "not_found"
  | "access_denied"
  | "stale_version"
  | "name_taken"
  | "invalid_request"
  // The version changes text the User locked.
  | "text_locked"
  // The version, or the request, changes a question the User has answered.
  | "decision_made"
  // The system asked for the User's finger or password and did not get it. An
  // empty message: she said no herself.
  | "not_confirmed"
  // The User's server, which owns documents, did not confirm the change
  // (unreachable, or no answer in time): nothing is shown as done.
  | "server_unavailable";

export interface ArtifactError {
  code: ArtifactErrorCode;
  message: string;
  // For stale_version: the version the artifact is actually at, plus its content
  // so the editor can redo the change on top of it.
  currentVersion?: number;
  current?: ArtifactVersionContent;
  currentEditRevision?: number;
  currentRosterRevision?: number;
}

export type ArtifactResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: ArtifactError };

export interface ListArtifactsRequest {
  conversationId: string;
}

export interface ReadArtifactRequest {
  conversationId: string;
  artifactId?: string;
  name?: string;
  version?: number;
  /** One revision by its id: a Draft as it stood before its last changes, or the text a change would make (PaperChange). */
  versionEventId?: string;
  includeHistory?: boolean;
}

export interface DiffArtifactRequest {
  conversationId: string;
  artifactId?: string;
  name?: string;
  fromVersion: number;
  toVersion: number;
}

export interface CreatePublishedArtifactRequest {
  conversationId: string;
  name: string;
  initialState?: "published";
  content: string;
  note?: string;
  contributors?: string[];
  /** Who signs it; absent with `signable`, the User and its owner. */
  requiredSigners?: string[];
  labels?: string[];
  /** What the document answers or is about (PublishedArtifactReadResult.subject). */
  subject?: string;
  /** It starts as a Draft. Absent, from a program of before Drafts: published at once, unless it asks something. */
  draft?: true;
  /** Published as soon as it is written. */
  publish?: true;
  signable?: boolean;
}

export interface CreateCollectingArtifactRequest {
  conversationId: string;
  name: string;
  initialState: "collecting_drafts";
  content?: never;
  note?: never;
  contributors?: string[];
  requiredSigners?: string[];
  labels?: string[];
  allowedDraftAuthors: string[];
  requiredDraftAuthors: string[];
  audiencePolicyByAuthor: ArtifactDraftAudiencePolicyByAuthor;
  operationId: string;
  /** What the document answers or is about (PublishedArtifactReadResult.subject). */
  subject?: string;
  /** The chat message this collection was started for. Set by the app from
   *  the creating member's turn, never taken from the member's arguments. */
  originMessageId?: string;
}

export type CreateArtifactRequest = CreatePublishedArtifactRequest | CreateCollectingArtifactRequest;

export interface ReviseArtifactRequest {
  conversationId: string;
  artifactId?: string;
  name?: string;
  baseVersion: number;
  baseVersionEventId?: string;
  baseContentHash?: string;
  content: string;
  note?: string;
  /** It goes into the Draft. Absent, from a program of before Drafts: published at once, unless the paper asks something. */
  draft?: true;
  /** Published as soon as it is written. */
  publish?: true;
  /** Text the User locked changes in it, and her computer made sure that it is she who changes it: the server takes that from her computer alone. */
  changesLocked?: true;
}

/** One piece of a paper's text, as it is written, and what comes in its place (paperEdits.ts). */
export interface PaperEdit {
  oldText: string;
  newText: string;
}

/** One stretch of words the User is changing. Letters that stand as they were: `at` is the first of them among the
 *  words she took; typed ones look (bold, code, a link) as the letter `at`. */
export interface WordsRun {
  text: string;
  at: number;
  typed?: true;
}

/** Words of a paper as the User changed them where she reads them (wordsEdit.ts). */
export interface EditedWords {
  /** The words she took, in the version she took them in. */
  passage: Passage;
  runs: WordsRun[];
}

/** Makes it the next version: in the current one, when the words still stand there. */
export interface RewordArtifactRequest extends ArtifactReferenceRequest {
  words: EditedWords;
}

/** Locks `from`..`to` of a version's text as it reads. */
export interface LockArtifactTextRequest extends ArtifactReferenceRequest {
  versionEventId: string;
  from: number;
  to: number;
  /** The id of the lock it becomes. */
  lockId?: string;
  /** Not a new lock: these stand again. */
  back?: LocksBefore;
}

/** Takes a whole lock off, or unlocks `from`..`to` of a version's text and leaves the rest of what was locked there locked.
 *  `back`: the locks the whole one had become one with: they stand again. */
export type UnlockArtifactTextRequest = ArtifactReferenceRequest & ({ lockId: string; back?: LocksBefore } | { versionEventId: string; from: number; to: number });

/** ⌘Z on a lock: one she set, or one she took off or unlocked a part of. */
export interface UndoArtifactLockRequest extends ArtifactReferenceRequest {
  lockId: string;
}

/** Locks as they stood in an earlier version, for ⌘Z to put back. */
export interface LocksBefore {
  version: number;
  /** The text itself: of a Draft's edits all have one number. */
  versionEventId?: string;
  locks: ArtifactLock[];
}

/** Puts a file whose bytes this device holds into a paper. */
export interface AddArtifactFileRequest extends ArtifactReferenceRequest {
  /** As ReviseArtifactRequest.draft. */
  draft?: true;
  file: ChatFileAttachment & Pick<ArtifactFile, "width" | "height">;
}

/** The same as the User gives it, with its bytes. */
export interface AddArtifactFileInput extends ArtifactReferenceRequest {
  file: ChatFileInput;
}

/** The paper and the file as it is in it: its name may differ from the one asked for. */
export interface AddedArtifactFile {
  artifactId: string;
  file: ArtifactFile;
}

export interface RemoveArtifactFileRequest extends ArtifactReferenceRequest {
  draft?: true;
  fileId: string;
}

/** Asks the User to let a locked text change, or (`withdraw`) asks no more. */
export interface AskLockedChangeRequest extends ArtifactReferenceRequest {
  lockId: string;
  to?: string;
  /** Instead of `to`: the piece of the locked text that would change. */
  piece?: PaperEdit;
  /** Instead of `piece`: several, each a request of its own. One that cannot be asked, and none is. */
  pieces?: (PaperEdit & { why?: string })[];
  why?: string;
  /** Takes back what is not answered: what is asked about this lock, or `askedId` alone. */
  withdraw?: boolean;
  askedId?: string;
}

export interface RenameArtifactRequest {
  conversationId: string;
  artifactId?: string;
  name?: string;
  newName: string;
}

export interface SignArtifactRequest {
  conversationId: string;
  artifactId?: string;
  name?: string;
  version?: number;
  versionEventId?: string;
  contentHash?: string;
}

export interface UpdateArtifactAccessRequest {
  conversationId: string;
  artifactId?: string;
  name?: string;
  owner?: string;
  contributors?: string[];
  requiredSigners?: string[];
  labels?: string[];
}

export interface ArtifactReferenceRequest {
  conversationId: string;
  artifactId?: string;
  name?: string;
}

export interface SetArtifactArchivedRequest extends ArtifactReferenceRequest {
  archived: boolean;
}

/** An empty `rationale` clears it. */
export interface SetArtifactRationaleRequest extends ArtifactReferenceRequest {
  rationale: string;
}

export interface ListArtifactDraftsRequest extends ArtifactReferenceRequest {}

export interface ReadArtifactDraftRequest extends ArtifactReferenceRequest {
  draftId: string;
}

export interface SaveArtifactDraftRequest extends ArtifactReferenceRequest {
  draftId?: string;
  expectedEditRevision: number;
  content: string;
  readers: string[];
  operationId: string;
}

export interface SubmitArtifactDraftRequest extends ArtifactReferenceRequest {
  draftId: string;
  expectedEditRevision: number;
  operationId: string;
}

export interface ReplaceArtifactDraftRequest extends ArtifactReferenceRequest {
  supersedesDraftId: string;
  content: string;
  readers: string[];
  operationId: string;
}

export interface WithdrawArtifactDraftRequest extends ArtifactReferenceRequest {
  draftId: string;
  operationId: string;
}

export interface UpdateArtifactDraftRosterRequest extends ArtifactReferenceRequest {
  allowedDraftAuthors: string[];
  requiredDraftAuthors: string[];
  audiencePolicyByAuthor: ArtifactDraftAudiencePolicyByAuthor;
  expectedDraftRosterRevision: number;
  operationId: string;
}

export interface PublishArtifactSourceRequest {
  draftId: string;
  disposition: ArtifactSourceDisposition;
  exclusionRationale?: string;
}

export interface PublishArtifactRequest extends ArtifactReferenceRequest {
  content: string;
  note?: string;
  requiredSigners: string[];
  sources: PublishArtifactSourceRequest[];
  operationId: string;
}

export interface ArtifactsUpdatedEvent {
  conversationId: string;
}
