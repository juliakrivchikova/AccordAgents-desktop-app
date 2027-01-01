import { decisionCards, decisionsOf } from "./decisionCards";
import { documentWords } from "./documentWords";
import { wordingChange } from "./lockedText";
import type { ArtifactDecision, ArtifactLock, ChangedPiece, ChatComment, DecisionCard, DecisionPlace, LockedChangeAsked } from "./types";
import type { MobileLockedChange } from "./mobileControlCards";

/**
 * A member asks the User to let locked text change (app_artifact_request_change).
 * The request lies with its lock (ArtifactLock.asked) and is answered as
 * every question of a paper is: as a decision, on any of her devices, at
 * once or with the batch. Allowing it needs her finger or face, lets one new
 * version put this very wording in the place of the locked text, and leaves
 * the lock on it.
 */
export const LOCKED_CHANGE_QUESTION = "Change locked text?";
export const ALLOW_LOCKED_CHANGE = "Allow this change";
export const KEEP_LOCKED_TEXT = "Keep as it is";

export type AskedLock = ArtifactLock & { asked: LockedChangeAsked };

/** No card in a paper's text has such an id: theirs hold no spaces. */
const CARD_ID = "lock ";
const cardIdOf = ({ id }: LockedChangeAsked): string => `${CARD_ID}${id}`;

/** `confirmedWith`: how this device makes sure that it is the User. */
export const lockedChangeCard = (lock: AskedLock, confirmedWith = ""): DecisionCard => ({
  id: cardIdOf(lock.asked), question: LOCKED_CHANGE_QUESTION, lock,
  options: [{ label: ALLOW_LOCKED_CHANGE, ...(confirmedWith ? { description: `Confirmed with ${confirmedWith}. The lock stays.` } : {}) }, { label: KEEP_LOCKED_TEXT }]
});

export const lockedChangeCards = (locks: readonly ArtifactLock[] | undefined, confirmedWith?: string): DecisionCard[] =>
  (locks ?? []).flatMap((lock) => (lock.asked ? lockedChangeCard({ ...lock, asked: lock.asked }, confirmedWith) : []));

/** Every question of a version: those in its text, and the changes of its locked text that are asked for. */
export const askedCards = (content: string, locks: readonly ArtifactLock[] | undefined, confirmedWith?: string): DecisionCard[] =>
  [...decisionCards(content), ...lockedChangeCards(locks, confirmedWith)];

/** They with what the User answered of them already. */
export const askedDecisions = (content: string, locks: readonly ArtifactLock[] | undefined, known: readonly ArtifactDecision[] | undefined): ArtifactDecision[] =>
  decisionsOf(askedCards(content, locks), known);

/** The User's answer to a change that is asked for, once she gave one. */
export const lockedChangeAnswer = ({ asked }: ArtifactLock, decisions: readonly ArtifactDecision[] | undefined): ArtifactDecision["answer"] =>
  asked && decisions?.find(({ id }) => id === cardIdOf(asked))?.answer;

/** A lock as ⌘Z puts it back. What the User answered to a change of its text
 *  went with it: nothing is allowed in it, and its member has to ask anew. */
export function lockToPutBack(lock: ArtifactLock, decisions: readonly ArtifactDecision[] | undefined): ArtifactLock {
  if (!lockedChangeAnswer(lock, decisions)) return lock;
  const { asked: _answered, ...rest } = lock;
  return rest;
}

/** What each locked text may become now, by its lock. */
export const allowedWordings = (locks: readonly ArtifactLock[] | undefined, decisions: readonly ArtifactDecision[] | undefined): Map<string, string> =>
  new Map((locks ?? []).flatMap((lock) => (lock.asked && lockedChangeAnswer(lock, decisions)?.option === ALLOW_LOCKED_CHANGE ? [[lock.id, lock.asked.to]] : [])));

/** Whether an answer is to a change of locked text, and lets it through. */
export const isLockedChange = ({ wording }: DecisionPlace): boolean => wording !== undefined;
export const allowsLockedChange = (place: DecisionPlace): boolean => isLockedChange(place) && place.option?.label === ALLOW_LOCKED_CHANGE;

/** What a phone confirms (confirmedChange.ts) when the User gives `option` to such a question; nothing for any other. */
export const phoneConfirms = ({ artifactId, decisionId, wording }: DecisionPlace): MobileLockedChange | undefined =>
  (wording === undefined ? undefined : { artifactId, id: decisionId.slice(CARD_ID.length), to: wording, option: ALLOW_LOCKED_CHANGE });

/** The lock such an answer is about, while that is still asked. */
export const askedLockOf = (locks: readonly ArtifactLock[] | undefined, { decisionId }: Pick<DecisionPlace, "decisionId">): AskedLock | undefined =>
  locks?.find((lock): lock is AskedLock => lock.asked !== undefined && cardIdOf(lock.asked) === decisionId);

/** The asked wording as it is kept: for a place inside a code block, as code. */
export function askedWording(content: string, lock: ArtifactLock, to: string): string {
  const { blocks } = documentWords(content);
  const inCode = blocks.find(({ at, end }) => at <= lock.passage.from && end >= lock.passage.to)?.block.type === "code";
  return inCode && !/^\s*(```|~~~)/.test(to) ? `\`\`\`\n${to}\n\`\`\`` : to;
}

/** How much of what stays is shown around what changes. */
const AROUND = 60;
const words = (text: string): string => text.replace(/\s+/g, " ");
const endOf = (text: string): string => (text.length > AROUND ? `…${text.slice(-AROUND).replace(/^\S*\s+/, "")}` : text);
const startOf = (text: string): string => (text.length > AROUND ? `${text.slice(0, AROUND).replace(/\s+\S*$/, "")}…` : text);

/** A change as its card shows it: what goes and what comes, with a little of the text that stays around it. */
export const askedChange = (content: string, { passage, asked }: AskedLock): ChangedPiece[] => shortChange(wordingChange(content, passage, asked.to));

/** The same change as two texts: how it reads now, and how it would. */
export function askedWordings(content: string, { passage, asked }: AskedLock): { now: string; next: string } {
  const pieces = wordingChange(content, passage, asked.to);
  const side = (without: ChangedPiece["kind"]): string => words(pieces.map(({ kind, text }, index) =>
    (kind === without ? "" : kind ? text : cut(words(text), index, pieces.length))).join("")).trim();
  return { now: side("added") || passage.quote, next: side("removed") || asked.to };
}

/** A text that stays: whole, or a little of it next to what changes. */
function cut(text: string, index: number, count: number): string {
  if (index === 0) return count > 1 ? endOf(text) : text;
  if (index === count - 1) return startOf(text);
  return text.length > 2 * AROUND ? `${startOf(text)} ${endOf(text)}` : text;
}

function shortChange(pieces: readonly ChangedPiece[]): ChangedPiece[] {
  return pieces.map((piece, index) => {
    // The blank before a word that comes in stands with the text before it: no mark begins with it.
    const [before, after] = [pieces[index - 1], pieces[index + 1]];
    if (piece.kind) return { ...piece, text: before && !before.kind ? words(piece.text).trimStart() : words(piece.text) };
    return { text: cut(words(piece.text) + (after?.kind && /^\s/.test(after.text) && !/\s$/.test(piece.text) ? " " : ""), index, pieces.length) };
  });
}

/** The answers in a set of comments to changes of locked text. */
export const lockedChangeAnswers = (comments: readonly ChatComment[]): DecisionPlace[] =>
  comments.flatMap(({ place }) => (place.kind === "decision" && isLockedChange(place) ? [place] : []));
