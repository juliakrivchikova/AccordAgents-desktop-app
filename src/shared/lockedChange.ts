import { pieceChange, withoutRequest } from "./askedPiece";
import { inCodeBlock, leadingFence, openingFence } from "./codeFence";
import { answerText, decisionCards, decisionsOf, type AnswerWords } from "./decisionCards";
import { documentWords } from "./documentWords";
import { ALLOW_LOCKED_CHANGE, KEEP_LOCKED_TEXT } from "./lockedChangeWords";
import { codeAround, lockedTextOf, wordingChange } from "./lockedText";
import type { ArtifactDecision, ArtifactLock, ChangedPiece, ChatComment, DecisionAnswer, DecisionCard, DecisionComment, DecisionPlace, LockedChangeAsked } from "./types";
import type { MobileLockedChange } from "./mobileControlCards";

/**
 * A member asks the User to let locked text change (app_paper_request_change).
 * The request lies with its lock (ArtifactLock.asks; about all of its text,
 * from a program that asks no other way, ArtifactLock.asked) and is answered
 * as every question of a paper is: as a decision, on any of her devices, with
 * the batch, or at once from its own card (the User, 2027-01-02).
 * Applying it needs her finger or face. The server
 * then puts this very wording in the place of the old one itself, in the
 * commit that takes her answer (hub/hubOps/paperAnswers.ts); a change of all
 * the text is made by its member, in one version. The lock stays on the new text.
 */
export const LOCKED_CHANGE_QUESTION = "Change locked text?";
/** The note of the version the server makes of it. */
export const ALLOWED_CHANGE_NOTE = "Allowed change of locked text";

/** One request: `passage` is what it is about, a piece of the locked text or all of it. */
export type AskedLock = ArtifactLock & { asked: LockedChangeAsked };

/** Every request about these locks, each by itself. */
export const askedLocks = (locks: readonly ArtifactLock[] | undefined): AskedLock[] => (locks ?? []).flatMap((lock) => [
  ...(lock.asked ? [{ ...lock, asked: lock.asked }] : []),
  ...(lock.asks ?? []).map((asked) => ({ ...lock, passage: asked.passage, asked }))
]);

/** No card in a paper's text has such an id: theirs hold no spaces. */
const CARD_ID = "lock ";
const cardIdOf = ({ id }: Pick<LockedChangeAsked, "id">): string => `${CARD_ID}${id}`;

export const lockedChangeCard = (lock: AskedLock): DecisionCard =>
  ({ id: cardIdOf(lock.asked), question: LOCKED_CHANGE_QUESTION, lock, options: [{ label: ALLOW_LOCKED_CHANGE }, { label: KEEP_LOCKED_TEXT }] });

export const lockedChangeCards = (locks: readonly ArtifactLock[] | undefined): DecisionCard[] => askedLocks(locks).map(lockedChangeCard);

/** Every question of a version: those in its text, and the changes of its locked text that are asked for. */
export const askedCards = (content: string, locks: readonly ArtifactLock[] | undefined): DecisionCard[] =>
  [...decisionCards(content), ...lockedChangeCards(locks)];

/** They with what the User answered of them already. */
export const askedDecisions = (content: string, locks: readonly ArtifactLock[] | undefined, known: readonly ArtifactDecision[] | undefined): ArtifactDecision[] =>
  decisionsOf(askedCards(content, locks), known);

/** The User's answer to a change that is asked for, once she gave one. */
export const lockedChangeAnswer = ({ asked }: ArtifactLock, decisions: readonly ArtifactDecision[] | undefined): ArtifactDecision["answer"] =>
  asked && decisions?.find(({ id }) => id === cardIdOf(asked))?.answer;

/** Whether a request still waits for her. */
export const isUnanswered = (lock: AskedLock, decisions: readonly ArtifactDecision[] | undefined): boolean => !lockedChangeAnswer(lock, decisions);

/** Whether its member still waits: what she picked and has not sent is no answer yet. */
export const isUnsettled = (lock: AskedLock, decisions: readonly ArtifactDecision[] | undefined): boolean => lockedChangeAnswer(lock, decisions)?.unsent ?? isUnanswered(lock, decisions);

/**
 * Whether she declined a request, in words of her own too. It stays in the
 * paper as one line under the text it is about, until the next version is out,
 * something else is asked about these words, or they change or are unlocked;
 * it is no part of what the paper says, and holds nothing (the User's mockup,
 * 2027-01-02).
 */
export const isDeclined = ({ id, answer }: ArtifactDecision): boolean => id.startsWith(CARD_ID) && answer !== undefined && !answer.unsent && answer.option !== ALLOW_LOCKED_CHANGE;

/** The marks of a paper without the requests she declined: the next version has none of them. */
export function withoutDeclined({ locks, decisions = [] }: { locks?: readonly ArtifactLock[]; decisions?: readonly ArtifactDecision[] }): { locks?: ArtifactLock[]; decisions?: ArtifactDecision[] } {
  const declined = new Set(decisions.filter(isDeclined).map(({ id }) => id));
  if (declined.size === 0) return {};
  const over = askedLocks(locks).filter(({ asked }) => declined.has(cardIdOf(asked)));
  return { ...(locks ? { locks: over.reduce<readonly ArtifactLock[]>((left, { asked }) => withoutRequest(left, asked.id), locks) as ArtifactLock[] } : {}), decisions: decisions.filter(({ id }) => !declined.has(id)) };
}

/** A lock as ⌘Z puts it back. What the User answered to a change of its text
 *  went with it: nothing is allowed in it, and its member has to ask anew. */
export function lockToPutBack(lock: ArtifactLock, decisions: readonly ArtifactDecision[] | undefined): ArtifactLock {
  const isOpen = (asked: LockedChangeAsked): boolean => isUnsettled({ ...lock, asked }, decisions);
  const { asked, asks: all = [], ...rest } = lock;
  const asks = all.filter(isOpen);
  return { ...rest, ...(asked && isOpen(asked) ? { asked } : {}), ...(asks.length ? { asks } : {}) };
}

/** What each locked text may become now, by its lock: the changes of all of it, which its member makes. */
export const allowedWordings = (locks: readonly ArtifactLock[] | undefined, decisions: readonly ArtifactDecision[] | undefined): Map<string, string> =>
  new Map((locks ?? []).flatMap((lock) => {
    const answer = lock.asked && lockedChangeAnswer(lock, decisions);
    return answer?.option === ALLOW_LOCKED_CHANGE && !answer.unsent ? [[lock.id, lock.asked!.to]] : [];
  }));

/** Whether this option takes words of hers with it: what she would change instead. On a task's card they have a field of their own; the paper's card has a row for them. */
export const asksWhy = ({ lock }: Pick<DecisionCard, "lock">, option: string | undefined): boolean => lock !== undefined && option === KEEP_LOCKED_TEXT;

/** An answer as it is kept: her own words to a request about locked text keep that text as it is. */
export const keptAnswer = <T extends AnswerWords>({ lock }: Pick<DecisionCard, "lock">, answer: T): T =>
  (lock && answer.option === undefined ? { ...answer, option: KEEP_LOCKED_TEXT, words: undefined, why: answer.words } : answer);
/** The same as the paper's card shows it: an option, or words of her own. */
export const answerOnCard = <T extends AnswerWords>({ lock }: Pick<DecisionCard, "lock">, answer: T): T =>
  (lock && answer.why?.trim() ? { ...answer, option: undefined, words: answer.why, why: undefined } : answer);

/** Her answer that keeps the locked text as it is, with what she wrote she would change. */
export const refusal = (place: DecisionPlace, why: string): Pick<DecisionComment, "place" | "text"> =>
  ({ place: { ...place, option: { label: KEEP_LOCKED_TEXT } }, text: answerText({ option: KEEP_LOCKED_TEXT, why }) });

/** Whether an answer is to a change of locked text, and lets it through. */
export const isLockedChange = ({ wording }: DecisionPlace): boolean => wording !== undefined;
export const allowsLockedChange = (place: DecisionPlace): boolean => isLockedChange(place) && place.option?.label === ALLOW_LOCKED_CHANGE;

/** Whether a comment of hers is the answer to a request about locked text. */
export const isRequestAnswer = (comment: ChatComment): comment is DecisionComment => comment.place.kind === "decision" && isLockedChange(comment.place);
/** One that keeps the text as it is. */
export const isRefusal = (comment: ChatComment): boolean => isRequestAnswer(comment) && !allowsLockedChange(comment.place);
/** One about a piece of it, and one that lets that through: the server makes that change itself. */
export const isPieceChange = (answer: ChatComment): boolean => isRequestAnswer(answer) && answer.place.replaces !== undefined;
export const letsPieceChange = (answer: ChatComment): boolean => isPieceChange(answer) && allowsLockedChange(answer.place as DecisionPlace);
/** An answer its request is over with, as soon as the server has it: none of hers comes after it. */
export const endsRequest = (answer: ChatComment): boolean => isRefusal(answer) || letsPieceChange(answer);

/** What a phone confirms (confirmedChange.ts) when the User gives `option` to such a question; nothing for any other. */
export const phoneConfirms = ({ artifactId, decisionId, wording, replaces }: DecisionPlace): MobileLockedChange | undefined =>
  (wording === undefined ? undefined : { artifactId, id: decisionId.slice(CARD_ID.length), to: wording, ...(replaces === undefined ? {} : { from: replaces }), option: ALLOW_LOCKED_CHANGE });

/** What an answer's place (DecisionPlace) says of the change it is about. */
export const changeOfPlace = ({ asked }: AskedLock): Pick<DecisionPlace, "wording" | "replaces"> => ({ wording: asked.to, ...(asked.from === undefined ? {} : { replaces: asked.from }) });

/** The lock such an answer is about, while that is still asked. */
export const askedLockOf = (locks: readonly ArtifactLock[] | undefined, { decisionId }: Pick<DecisionPlace, "decisionId">): AskedLock | undefined =>
  askedLocks(locks).find(({ asked }) => cardIdOf(asked) === decisionId);

/** Her answer to a request the server has carried out: the change is made, so nothing asks for it any more. */
export const madeChangeAnswer = (locks: readonly ArtifactLock[] | undefined, { decisionId }: Pick<DecisionPlace, "decisionId">): (DecisionAnswer & { version: number }) | undefined => {
  const made = locks?.flatMap((lock) => lock.made ?? []).find((change) => cardIdOf(change) === decisionId);
  return made && { option: ALLOW_LOCKED_CHANGE, at: made.at, messageId: made.messageId, version: made.version, ...(made.confirmation ? { confirmation: made.confirmation } : {}) };
};

/** The asked wording as it is kept: for a place inside a code block, as code. */
export function askedWording(content: string, lock: ArtifactLock, to: string): string {
  const document = documentWords(content);
  const code = codeAround(document, lock.passage);
  if (!code) return to;
  const given = leadingFence(to);
  // New words that begin with a fence are the whole block only when it could hold what is locked: with no more marks than a block shown there, they show one too.
  const shown = lockedTextOf(document, lock.passage).split("\n").map((line) => openingFence(line, { tildes: true })?.marks.length ?? 0);
  return given && shown.every((marks) => marks < given.marks.length) ? to : inCodeBlock(to, code.language);
}

/** She has let a piece change, and the paper as it was read (`known`: her decision in it) does not show it yet: the server makes that change. */
export const isBeingMade = ({ lock }: Pick<DecisionCard, "lock">, made: DecisionAnswer | undefined, known: DecisionAnswer | undefined): boolean =>
  lock?.asked?.from !== undefined && made !== known && made?.option === ALLOW_LOCKED_CHANGE;

/** How much of what stays is shown around what changes. */
const AROUND = 60;
const words = (text: string): string => text.replace(/\s+/g, " ");
const endOf = (text: string): string => (text.length > AROUND ? `…${text.slice(-AROUND).replace(/^\S*\s+/, "")}` : text);
const startOf = (text: string): string => (text.length > AROUND ? `${text.slice(0, AROUND).replace(/\s+\S*$/, "")}…` : text);

/** The request's words with the change in them: the lines its piece stands in, or all of the locked text. */
const changeOf = (content: string, { passage, asked: { from, to } }: AskedLock): ChangedPiece[] =>
  (from === undefined ? wordingChange(content, passage, to) : pieceChange(content, { from, to, passage }));

/** A change as two texts: how it reads now, and how it would. */
export function askedWordings(content: string, lock: AskedLock): { now: string; next: string } {
  const pieces = changeOf(content, lock);
  const side = (without: ChangedPiece["kind"]): string => words(pieces.map(({ kind, text }, index) =>
    (kind === without ? "" : kind ? text : cut(words(text), index, pieces.length))).join("")).trim();
  return { now: side("added") || lock.passage.quote, next: side("removed") || lock.asked.to };
}

/** A text that stays: whole, or a little of it next to what changes. */
function cut(text: string, index: number, count: number): string {
  if (index === 0) return count > 1 ? endOf(text) : text;
  if (index === count - 1) return startOf(text);
  return text.length > 2 * AROUND ? `${startOf(text)} ${endOf(text)}` : text;
}

/** The answers in a set of comments to changes of locked text. */
export const lockedChangeAnswers = (comments: readonly ChatComment[]): DecisionPlace[] =>
  comments.flatMap(({ place }) => (place.kind === "decision" && isLockedChange(place) ? [place] : []));
