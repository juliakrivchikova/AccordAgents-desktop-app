import type { ArtifactApproval, ArtifactDecision, ArtifactFile, ArtifactLock, ArtifactReferenceRequest } from "./artifacts";

// --- Where a paper stands --------------------------------------------------
// The User, 2027-01-01: a paper is a Draft, which changes freely, has no
// number and cannot be signed; then Published, a numbered version that never
// changes; then Signed, once everyone asked signed it. Publishing is an act
// of its own. A paper has one Draft at a time, and the version published
// before it stays in force with its signatures until the next is published.
//
// The Draft is kept as the head version, under the number it will get
// (`headVersion`), so locks, questions, comments and tasks know it as they
// know a version; people never see that number. A record without these fields
// comes from a server of before them: its papers are shown as they were.

export type PaperStatus = "draft" | "published" | "signed";

/** What the server keeps of a paper beside its text. */
export interface PaperState {
  /** Whether the head version is a Draft. */
  head: "draft" | "published";
  /** Whether it is there to be signed. Off, its signatures are kept and shown nowhere. */
  signable: boolean;
  /** Who said so last, by handle or the User. After her, members leave it as it is. */
  signableBy?: string;
  signRequest?: PaperSignRequest;
  change?: PaperChange;
  /** The questions she had answered that members took out of this Draft, oldest first. */
  removed?: RemovedQuestion[];
}

/** A member asks the User to sign the published version: a card, until she signs, says Not now, or the paper moves on. */
export interface PaperSignRequest {
  id: string;
  version: number;
  versionEventId: string;
  /** The member, by handle. */
  by: string;
  at: string;
}

/** Such a request where the papers themselves are not read: a chat's page on the phone. */
export interface OpenSignRequest {
  artifactId: string;
  name: string;
  request: PaperSignRequest;
}

/** A member's change of the Draft the User has open: nothing in the paper changes until she accepts or declines it. */
export interface PaperChange {
  id: string;
  /** The member, by handle. */
  by: string;
  at: string;
  note?: string;
  /** The Draft as she has it, and the text that takes its place: revisions, each read by its id (ReadArtifactRequest.versionEventId). */
  from: string;
  to: string;
  /** Its files after the change, when they differ. */
  files?: ArtifactFile[];
  /** Accepted, it is published at once. */
  publish?: true;
}

export interface RemovedQuestion {
  /** Of the question (DecisionCard.id). */
  id: string;
  question: string;
  /** What she had answered (answerText). */
  answer: string;
  /** The member, by handle. */
  by: string;
  at: string;
}

/** What stood with a version's text when it was published, and does not change any more. */
export interface VersionMarks {
  locks?: ArtifactLock[];
  decisions?: ArtifactDecision[];
  files?: ArtifactFile[];
}

/** Where a paper stands, as every screen shows it and a member reads it. */
export interface PaperSummary {
  status: PaperStatus;
  signable: boolean;
  signableBy?: string;
  /** The version in force: the head, or beside a Draft the one published last. None before v1. */
  inForce?: { version: number; versionEventId: string; approval: ArtifactApproval };
  /** The last version the User signed. */
  signedByUser?: { version: number; versionEventId: string };
  /** Answers of hers in the Draft that she has not sent. */
  unsentAnswers?: number;
  signRequest?: PaperSignRequest;
  change?: PaperChange;
  removed?: RemovedQuestion[];
}

/** What keeps a Draft from being published. */
export type PaperBlocker =
  | { kind: "question"; id: string; question: string }
  /** A change of locked text is asked for and not answered. */
  | { kind: "locked-text"; requestId: string }
  /** The text shows a picture the paper does not have. */
  | { kind: "picture"; name: string }
  /** She has not decided about a member's change yet. */
  | { kind: "change"; changeId: string }
  /** For members only: she picked this and has not sent it, so she is still choosing. */
  | { kind: "unsent-answer"; id: string; question: string };

// --- What is done to it ----------------------------------------------------

/** The User's answer to a question of a paper, kept in it at once, from any device of hers. It wakes nobody:
 *  the member gets it with her next Send all. Changed in a published paper, it starts a Draft. */
export interface AnswerDecisionRequest extends ArtifactReferenceRequest {
  decisionId: string;
  /** As she read it: an answer to other words is not taken. */
  question: string;
  /** One option by its label, or her own words; `why` with an option that asks for it. Null: back to what she sent last, or to none. */
  answer: { option?: string; words?: string; why?: string } | null;
}

/** Makes the Draft the next version. `versionEventId`: the Draft as it was read. */
export interface PublishPaperRequest extends ArtifactReferenceRequest {
  versionEventId: string;
  note?: string;
}

export interface SetPaperSignableRequest extends ArtifactReferenceRequest {
  signable: boolean;
}

/** A member asks the User to sign the published version, the current one unless `version` names it. */
export interface AskPaperSignatureRequest extends ArtifactReferenceRequest {
  version?: number;
}

/** Not now: her answer to such a request. Signing (SignArtifactRequest) is the other. */
export interface DeclinePaperSignatureRequest extends ArtifactReferenceRequest {
  requestId: string;
}

/** What she says to a member's change of the Draft she has open (PaperChange). */
export interface DecidePaperChangeRequest extends ArtifactReferenceRequest {
  changeId: string;
  accept: boolean;
  /** With a refusal: what is wrong. */
  words?: string;
}

/** What she has on a screen, told by that device again every PAPER_VIEW_RENEW_MS and once it ends:
 *  `reading` the Draft, or `editing` its text. Nothing is told of a published version. */
export interface PaperViewRequest {
  conversationId: string;
  artifactId: string;
  view: "reading" | "editing" | "closed";
}

/** A paper that goes out with a message of hers: the same commit takes her answers, publishes the Draft and, with
 *  `sign`, signs the version. `versionEventId`: the Draft as she read it; another one is refused, and the message with it. */
export interface PaperSent {
  artifactId: string;
  versionEventId: string;
  sign?: true;
}

/** What came of it, as the server writes it into that message. */
export interface PaperSentOutcome {
  version: number;
  signed?: true;
}
