import { randomUUID } from "node:crypto";
import { ARTIFACT_USER_MEMBER, type ArtifactDecision, type ArtifactFile, type ArtifactLock, type VersionMarks } from "../../../shared/types";
import { answerText, openDecisionCount, sentAnswer } from "../../../shared/decisionCards";
import { askedLocks, isUnsettled } from "../../../shared/lockedChange";
import { withPicturesOf } from "../../../shared/paperFiles";
import { artifactRevision, type ArtifactRevision } from "../artifactRevisions";
import type { ArtifactRecord, PaperMove, StoredPaper } from "../artifactStore";

/**
 * How a paper goes from one state to the next (types/papers.ts). A paper is
 * taken as it stands (`paperAt`), passed through the steps of one action, and
 * written as one change (`moveOf`): start a Draft beside the published version,
 * write its text, answer in it, publish it, or drop it when nothing of it is
 * left. Who may do it and when is the callers' (artifactChanges.ts,
 * paperActs.ts, hub/hubOps/paperAnswers.ts); the steps hold for all of them.
 */
export interface PaperAt {
  from: PaperMove["from"];
  record: ArtifactRecord & { paper: StoredPaper };
  /** The head version: the Draft, or the one in force. */
  head: ArtifactRevision;
  /** Beside a Draft: the version in force, with what stood with it when that is known. */
  inForce?: { revision: ArtifactRevision; marks?: VersionMarks };
  /** Written on the way here. */
  revisions: ArtifactRevision[];
  frozen: PaperMove["frozen"];
  signature?: PaperMove["signature"];
}

/** Where a paper of before statuses stands: as the server gives them theirs once (ADOPT_STATUSES_SQL). */
export const standOf = ({ paper, lifecycle, decisions, requiredSigners }: Pick<ArtifactRecord, "paper" | "lifecycle" | "decisions" | "requiredSigners">): StoredPaper =>
  paper ?? { head: lifecycle === "collecting_drafts" || openDecisionCount(decisions) > 0 ? "draft" : "published", signable: lifecycle === "collecting_drafts" || requiredSigners.length > 0 };

export const isDraftNow = (record: Parameters<typeof standOf>[0]): boolean => standOf(record).head === "draft";

/** The number of the version in force; 0 before the first. */
export const versionInForce = (record: Parameters<typeof standOf>[0] & Pick<ArtifactRecord, "headVersion">): number => record.headVersion - (record.headVersion > 0 && isDraftNow(record) ? 1 : 0);

export const paperAt = (record: ArtifactRecord, head: ArtifactRevision, inForce?: PaperAt["inForce"]): PaperAt =>
  ({ from: { record, head: head.versionEventId }, record: { ...record, paper: standOf(record) }, head, ...(inForce ? { inForce } : {}), revisions: [], frozen: [] });

const withPaper = (at: PaperAt, paper: Partial<StoredPaper>, record: Partial<ArtifactRecord> = {}): PaperAt => {
  const next = Object.fromEntries(Object.entries({ ...at.record.paper, ...paper }).filter(([, value]) => value !== undefined)) as unknown as StoredPaper;
  return { ...at, record: { ...at.record, ...record, paper: next } };
};

/** The paper with its Draft: a new one holds the text, the answers and the files of the version it starts from, which stays in force. */
export function inDraft(at: PaperAt, by: string, now: string): PaperAt {
  const { record, head } = at;
  const { paper: { head: stands, published, signRequest }, headVersion, decisions, files } = record;
  if (stands === "draft") return at;
  const draft = artifactRevision({
    artifactId: record.id, version: headVersion + 1, versionEventId: randomUUID(), baseVersionEventId: head.versionEventId, content: head.content, author: by, createdAt: now, draft: true
  });
  const marks: VersionMarks = { ...(published ? { published } : {}), decisions: decisions ?? [], files: files ?? [] };
  return {
    ...withPaper(at, { head: "draft", published: undefined, signRequest: undefined, asked: signRequest, removed: undefined }, { headVersion: headVersion + 1 }),
    head: draft, inForce: { revision: head, marks }, revisions: [...at.revisions, draft], frozen: [...at.frozen, { versionEventId: head.versionEventId, marks }]
  };
}

export interface NextText extends Pick<ArtifactRevision, "content" | "author" | "note"> {
  /** What is measured on the new text. */
  locks?: readonly ArtifactLock[];
  decisions?: readonly ArtifactDecision[];
  /** It stays when the Draft's other edits go: the User changed locked text in it, and her computer looks for it (lockedTextGuard.ts). */
  isKept?: true;
}

/** The Draft with another text: a revision of its own, under the same number. */
export function withText(before: PaperAt, { content, author, note, locks, decisions, isKept }: NextText, now: string, versionEventId: string = randomUUID()): PaperAt {
  const at = inDraft(before, author, now);
  const { record, head } = at;
  // A text this very change wrote nobody saw: the next takes its place.
  const isOwn = at.revisions.includes(head);
  const next = artifactRevision({
    artifactId: record.id, version: record.headVersion, versionEventId, baseVersionEventId: isOwn ? head.baseVersionEventId : head.versionEventId, content, author, note, createdAt: now, draft: !isKept
  });
  return {
    ...at, head: next, revisions: [...at.revisions.filter((revision) => revision !== head || !isOwn), next],
    record: {
      ...record, updatedAt: now, locks: locks ? [...locks] : record.locks, decisions: decisions ? [...decisions] : record.decisions,
      ...(record.files ? { files: withPicturesOf(content, record.files) } : {})
    }
  };
}

/** The same Draft under another id: what a member is still writing on the former one is not taken any more. */
export const renewed = (at: PaperAt, now: string): PaperAt => {
  const { record: { updatedAt }, head: { content, author, note } } = at;
  const next = withText(at, { content, author, note }, now);
  return { ...next, record: { ...next.record, updatedAt } };
};

/** The paper with these answers: in a Draft, as a published version keeps its own. */
export function withAnswers(before: PaperAt, decisions: readonly ArtifactDecision[], by: string, now: string): PaperAt {
  const at = inDraft(before, by, now);
  return { ...at, record: { ...at.record, decisions: [...decisions] } };
}

export function withFiles(before: PaperAt, files: readonly ArtifactFile[], by: string, now: string): PaperAt {
  const at = inDraft(before, by, now);
  return { ...at, record: { ...at.record, updatedAt: now, files: withPicturesOf(at.head.content, files) } };
}

/** Its locked text and what is asked about it. The locks are the paper's own: setting one starts no Draft. */
export const withLocks = (at: PaperAt, locks: readonly ArtifactLock[], decisions: readonly ArtifactDecision[]): PaperAt =>
  ({ ...at, record: { ...at.record, locks: [...locks], decisions: [...decisions] } });

/** The Draft as the next version. */
export const asVersion = (at: PaperAt, published: NonNullable<StoredPaper["published"]>): PaperAt =>
  withPaper(at, { head: "published", published, asked: undefined, takenDown: undefined, change: undefined, removed: undefined, signRequest: undefined }, { updatedAt: published.at });

/** What the paper says of itself beside its text: whether it is there to be signed, a request, a change that waits. */
export const withState = (at: PaperAt, paper: Partial<StoredPaper>, record?: Pick<Partial<ArtifactRecord>, "requiredSigners" | "lifecycle">): PaperAt => withPaper(at, paper, record);

const sameAnswers = (one: readonly ArtifactDecision[], other: readonly ArtifactDecision[]): boolean =>
  one.length === other.length && one.every(({ id, question, answer }, index) => {
    const before = other[index]!;
    return id === before.id && question === before.question && !answer?.unsent && (answer && answerText(answer)) === (before.answer && answerText(before.answer));
  });

const sentTexts = (decisions: readonly ArtifactDecision[] = []): string => JSON.stringify(decisions.flatMap((decision) => {
  const sent = sentAnswer(decision);
  return sent ? [[decision.id, answerText(sent)]] : [];
}));

/** Whether who read this text read what the paper says now: a Draft that got only files, requests or her picks has the words and the answers of the version it began from. */
export const isAsRead = ({ record, head, inForce }: PaperAt, versionEventId: string): boolean => versionEventId === head.versionEventId ||
  (versionEventId === inForce?.revision.versionEventId && inForce.marks !== undefined && head.content === inForce.revision.content && sentTexts(record.decisions) === sentTexts(inForce.marks.decisions));

const sameFiles = (one: readonly ArtifactFile[], other: readonly ArtifactFile[]): boolean => one.map(({ id }) => id).join() === other.map(({ id }) => id).join();

/** The paper without its Draft, when that says nothing else than the version in force: she took her answer back, or refused the change it was for. */
export function withoutIdleDraft(at: PaperAt): PaperAt {
  const { record, head, inForce } = at;
  const marks = inForce?.marks;
  if (record.paper.head !== "draft" || !marks || record.paper.change || head.content !== inForce.revision.content || askedLocks(record.locks).some((lock) => isUnsettled(lock, record.decisions)) ||
      !sameAnswers(record.decisions ?? [], marks.decisions ?? []) || !sameFiles(record.files ?? [], marks.files ?? [])) return at;
  return {
    ...withPaper(at, { head: "published", published: marks.published, asked: undefined, removed: undefined, signRequest: record.paper.asked }, {
      headVersion: inForce.revision.version, decisions: marks.decisions, files: marks.files
    }),
    head: inForce.revision, inForce: undefined, revisions: [], frozen: at.frozen.filter(({ versionEventId }) => versionEventId !== inForce.revision.versionEventId)
  };
}

/** The card that asks her to sign, once the messages of hers that took it down are gone: while the version it asks about is in force; aside, beside a Draft. */
export function withCardBack(at: PaperAt): PaperAt {
  const { head, takenDown, asked, signRequest = asked } = at.record.paper;
  const inForce = head === "draft" ? at.inForce?.revision : at.head;
  if (!takenDown || signRequest || inForce?.versionEventId !== takenDown.request.versionEventId) return at;
  return withPaper(at, { takenDown: undefined, ...(head === "draft" ? { asked: takenDown.request } : { signRequest: takenDown.request }) });
}

/** A version that is out, signed. Signed by the User, it is not asked of her any more. */
export function withSignature(at: PaperAt, { versionEventId, contentHash }: Pick<ArtifactRevision, "versionEventId" | "contentHash">, signer: string, now: string): PaperAt {
  const { asked, takenDown, signRequest = asked ?? takenDown?.request } = at.record.paper;
  const isAnswered = signer === ARTIFACT_USER_MEMBER && signRequest?.versionEventId === versionEventId;
  const signed = { ...at, record: { ...at.record, updatedAt: now }, signature: { versionEventId, contentHash, signer, signedAt: now } };
  return isAnswered ? withPaper(signed, { asked: undefined, takenDown: undefined, signRequest: undefined }) : signed;
}

/** The steps taken as one change to store. */
export const moveOf = ({ from, record, head, revisions, frozen, signature }: PaperAt): PaperMove =>
  ({ from, record: { ...record, paper: { ...record.paper, edit: randomUUID() } }, head: head.versionEventId, revisions, frozen, ...(signature ? { signature } : {}) });
