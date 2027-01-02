import { type AppText, appSentence } from "./i18n/appText";
import { fenceEnd, openingFence } from "./codeFence";
import { answerText, decisionCards, DECISION_CARD_LANGUAGE } from "./decisionCards";
import { askedLockOf, askedLocks, changeOfPlace, endsRequest, isUnanswered, letsPieceChange } from "./lockedChange";
import { decisionKey, isDecisionComment, withUnread } from "./chatComments";
import { ALLOW_LOCKED_CHANGE } from "./lockedChangeWords";
import { missingPictures } from "./paperFiles";
import type {
  ArtifactDecision, ArtifactFile, ArtifactLock, ArtifactSummary, ChatComment, ChatMessage, DecisionAnswer, DecisionComment, PaperBlocker, PaperChange
} from "./types";

/** Where a paper stands and what can be done with it (types/papers.ts): the
 *  same rules on the server, on her computer and on her phone. */

export const isDraft = ({ paper }: Pick<ArtifactSummary, "paper">): boolean => paper?.status === "draft";

/** A version as people read it: a Draft has no number. */
export const versionName = (version: number, draft: boolean | undefined): string => (draft ? "Draft" : `v${version}`);

/** The head version's name, and where it stands: "Draft", "v1 · Published", "v1 · Signed". */
export function paperStatusLabel({ headVersion, paper }: Pick<ArtifactSummary, "headVersion" | "paper">): AppText {
  if (!paper) return appSentence(`v${headVersion}`);
  return paper.status === "draft" ? appSentence("Draft") : appSentence(`v${headVersion} · ${paper.status === "signed" ? "Signed" : "Published"}`);
}

/** The answers she picked and has not sent. */
export const unsentDecisions = (decisions: readonly ArtifactDecision[] | undefined): (ArtifactDecision & { answer: DecisionAnswer })[] =>
  (decisions ?? []).filter((decision): decision is ArtifactDecision & { answer: DecisionAnswer } => decision.answer?.unsent === true);

const ENDS = /[\p{Terminal_Punctuation}…]$/u;
/** Notes of several changes as one; each said once. */
export function joinedNotes(all: readonly string[]): string {
  const notes = [...new Set(all.map((note) => note.trim()).filter(Boolean))];
  return notes.length > 1 ? notes.map((note) => (ENDS.test(note) ? note : `${note}.`)).join(" ") : notes[0] ?? "";
}
/** A question with what is said of it after it: one that ends in a mark of its own needs no colon. */
export const withQuestion = (question: string, said: string): string => `${question.trim()}${ENDS.test(question.trim()) ? "" : ":"} ${said}`;

/** What a rule about a paper looks at. */
export interface PaperAsRead {
  content: string;
  decisions?: readonly ArtifactDecision[];
  locks?: readonly ArtifactLock[];
  files?: readonly ArtifactFile[];
  change?: Pick<PaperChange, "id">;
}

/** What keeps a Draft from being published; nothing, it can be. `by` a member: while she is still choosing, it waits. */
export function publishBlockers({ content, decisions, locks, files, change }: PaperAsRead, by: "user" | "member"): PaperBlocker[] {
  const requests = askedLocks(locks);
  return [
    ...(change ? [{ kind: "change" as const, changeId: change.id }] : []),
    ...decisionCards(content).flatMap(({ id, question }): PaperBlocker[] => (decisions?.find((decision) => decision.id === id)?.answer ? [] : [{ kind: "question", id, question }])),
    ...requests.filter((lock) => isUnanswered(lock, decisions)).map(({ asked }) => ({ kind: "locked-text" as const, requestId: asked.id })),
    ...missingPictures(content, files as ArtifactFile[] | undefined).map((name) => ({ kind: "picture" as const, name })),
    ...(by === "member" ? unsentDecisions(decisions).map(({ id, question }) => ({ kind: "unsent-answer" as const, id, question })) : [])
  ];
}

/** The lines of a text, each with what stands before it: nothing, an empty line, or a question to her. */
function linesOf(content: string): { words: string; after: "" | "gap" | "question" }[] {
  const written = content.replace(/\r\n/g, "\n").trim().split("\n"), lines: ReturnType<typeof linesOf> = [];
  let after: (typeof lines)[number]["after"] = "";
  /** The line the last block of code ends on: what is in it is no block of its own. */
  let codeEnd = -1;
  for (let at = 0; at < written.length; at += 1) {
    const words = written[at]!;
    const fence = at > codeEnd ? openingFence(words) : undefined;
    if (fence) codeEnd = fenceEnd(written, at + 1, fence);
    if (fence?.language === DECISION_CARD_LANGUAGE && codeEnd < written.length) {
      after = "question";
      at = codeEnd;
    } else if (!words.trim()) after ||= "gap";
    else {
      lines.push({ words, after });
      after = "";
    }
  }
  return lines;
}

/** Whether nothing but the questions to her differs. Taken out from between two lines, a question leaves an empty one there, or none. */
function isSameBesideQuestions(one: string, other: string): boolean {
  const [lines, others] = [linesOf(one), linesOf(other)];
  return lines.length === others.length && lines.every(({ words, after }, at) => {
    const beside = others[at]!;
    return words === beside.words && (at === 0 || after === beside.after || after === "question" || beside.after === "question");
  });
}

const fileIds = (files: readonly ArtifactFile[] | undefined): string => (files ?? []).map(({ id }) => id).sort().join(" ");

/**
 * Whether her button sends her answers and signs at once ("Send and sign"), or
 * only sends ("Send all"). It signs when she signed this paper before, answers
 * everything it asks, sends no comment with it, and nobody changed anything
 * but its questions since the version she signed: then she has read all of
 * what she signs. `signed`: that version. `batch`: the comments that go with
 * it. A refusal to let locked text change leaves, by itself, nothing to sign.
 */
export function sendsAndSigns(draft: PaperAsRead & { signable: boolean }, signed: Pick<PaperAsRead, "content" | "files"> | undefined, batch: readonly ChatComment[]): boolean {
  const unsent = unsentDecisions(draft.decisions);
  return draft.signable && signed !== undefined && unsent.some(({ id, answer }) => !askedLockOf(draft.locks, { decisionId: id }) || answer.option === ALLOW_LOCKED_CHANGE) &&
    batch.every(({ place }) => place.kind === "decision") && publishBlockers(draft, "user").length === 0 &&
    isSameBesideQuestions(draft.content, signed.content) && fileIds(draft.files) === fileIds(signed.files);
}

/** Whether a message is answers of hers, each sent by itself from its card ("Apply now"): to questions, to requests about locked text, or both. */
export const isAnsweredAlone = ({ metadata }: Pick<ChatMessage, "metadata">): boolean =>
  !metadata?.sentAll && Boolean(metadata?.comments?.length) && metadata!.comments!.every(isDecisionComment);

/** What such a message says: this answer, after those before it that its member has not read. */
export function withUnreadAnswers(unread: readonly ChatComment[], answer: DecisionComment): ChatComment[] {
  const all = withUnread([answer], unread);
  // Back at what its member knows, it goes all the same: the paper has her former answer until this one comes.
  const { before: _unread, ...place } = answer.place;
  return all.some(({ id }) => id === answer.id) ? all : [...all, { ...answer, place }];
}

/**
 * Whether "Remove from queue" can still take a message of hers back: what it
 * publishes, signs or lets change in locked text is done as the server takes
 * it in. So are answers to requests sent by themselves: the requests are
 * over, and their member has to hear it.
 */
export const canTakeBack = ({ metadata }: Pick<ChatMessage, "metadata">): boolean =>
  !metadata?.papersSent?.length && !(isAnsweredAlone({ metadata }) && metadata!.comments!.some(endsRequest)) && !(metadata?.comments ?? []).some((comment) => {
    const outcome = metadata?.lockedChanges?.[comment.id];
    return outcome ? "version" in outcome : letsPieceChange(comment);
  });

type OfMessage = Pick<ChatMessage, "id" | "role" | "metadata">;

const answersOf = ({ metadata }: OfMessage): readonly DecisionComment[] => (metadata?.comments ?? []).filter(isDecisionComment);

/** Whether another message of hers says all that such a message does, or what she answered since: while nobody took it, the next answer takes it along, and its member gets one. */
export const isSaidAgain = (message: OfMessage, messages: readonly OfMessage[]): boolean => isAnsweredAlone(message) && messages.some((other) => {
  if (other.id === message.id || other.role !== "user" || !isAnsweredAlone(other)) return false;
  const [said, again] = [answersOf(message), answersOf(other)];
  return again.some(({ id }) => !said.some((answer) => answer.id === id)) &&
    said.every((answer) => again.some((later) => later.id === answer.id || (decisionKey(later.place) === decisionKey(answer.place) && later.createdAt > answer.createdAt)));
});

/** Her unsent answers as the message that carries them has them. `to`: the member each goes to. */
export function answersToSend(
  paper: { artifactId: string; name: string; version: number; draft?: true } & Pick<PaperAsRead, "content" | "decisions" | "locks">, to: (asker: string | undefined) => string | undefined, newId: () => string
): DecisionComment[] {
  const cards = decisionCards(paper.content);
  return unsentDecisions(paper.decisions).flatMap(({ id, question, answer, sent }) => {
    const lock = askedLockOf(paper.locks, { decisionId: id });
    const recipient = to(lock?.asked.by);
    if (!recipient) return [];
    const option = answer.option === undefined ? undefined : cards.find((card) => card.id === id)?.options.find(({ label }) => label === answer.option) ?? { label: answer.option };
    return [{
      id: newId(), to: recipient, text: answerText(answer), createdAt: answer.at,
      place: {
        kind: "decision", artifactId: paper.artifactId, name: paper.name, version: paper.version, ...(paper.draft ? { draft: true as const } : {}), decisionId: id, question,
        ...(option ? { option } : {}), ...(lock ? changeOfPlace(lock) : {}), ...(sent ? { before: answerText(sent) } : {})
      }
    }];
  });
}
