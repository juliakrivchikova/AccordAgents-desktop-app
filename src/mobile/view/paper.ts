import { answerOf, answerText, answerWords, decisionsOf, decisionsPicked, isAnswerTo, sentAnswer, type AnswerWords } from "../../shared/decisionCards";
import { batchKey, commentsText, isDecisionComment, withoutOldAnswers, withUnread } from "../../shared/chatComments";
import { keptAnswer } from "../../shared/lockedChange";
import { canTakeBack, isAnsweredAlone, publishBlockers, sendsAndSigns, withUnreadAnswers, type PaperAsRead } from "../../shared/paperStatus";
import type { ArtifactDecision, ChatComment, DecisionCard, DecisionComment, PaperBlocker, PaperSummary } from "../../shared/types";
import type { Draft, Pick as Picked } from "../data/drafts";
import { isKind, isOwed, type OfKind, type PaperAct, type Payloads, type QueueEntry, type TurnName } from "../queue/entry";
import { decisionOf, pickOf, questionKey, type Decision } from "./decisions";
import { notYetIn } from "./waiting";

/** A question with her answer as it stands now. `unread`: what she sent is not in the paper as it was read; whether her server has it. */
export type AnswerNow = ArtifactDecision & { unread?: { isOnItsWay: boolean } };

/** What she did to this paper that it cannot show yet as it was read, oldest first. */
const unreadIn = (entries: readonly QueueEntry[], readAt: string): QueueEntry[] =>
  entries.filter((entry) => notYetIn(entry, readAt)).sort((left, right) => left.order - right.order);

/** The questions with her answers: as the paper had them when it was read, and over that what she did on this phone since. */
export const answersNow = (cards: readonly DecisionCard[], known: readonly ArtifactDecision[] | undefined, entries: readonly QueueEntry[], artifactId: string, readAt: string): AnswerNow[] => {
  const unread = unreadIn(entries, readAt);
  return decisionsOf(cards, known).map((before, index) => unread.reduce<AnswerNow>((now, entry) => afterEntry(now, entry, cards[index]!, artifactId), before));
};

const afterEntry = (now: AnswerNow, entry: QueueEntry, card: DecisionCard, artifactId: string): AnswerNow => {
  const { id, question } = card;
  if (isKind(entry, "message.created")) {
    const sent = entry.payload.comments?.filter(isDecisionComment).find(({ place }) => place.artifactId === artifactId && place.decisionId === id);
    if (!sent || !isAnswerTo(card, sent.place.question, answerWords(sent))) return now;
    // One she had sent before goes along with the next (inOneMessage): it is there already, whatever she has put into the batch since.
    return textOf(card, answerWords(sent)) === textOf(card, sentAnswer(now)) ? now : { id, question, answer: answerOf(sent, entry.eventId), unread: { isOnItsWay: isOwed(entry) } };
  }
  if (!isKind(entry, "paper.act") || entry.payload.op !== "artifact.answer" || entry.payload.artifactId !== artifactId) return now;
  const { decisionId, answer, question: asked } = entry.payload.request;
  if (decisionId !== id || asked !== question) return now;
  // As her server takes it: the words she sent last, picked again, are no new answer.
  return { ...decisionsPicked([now], id, answer ?? undefined, entry.createdAt)[0]!, ...(now.unread ? { unread: now.unread } : {}) };
};

const textOf = (card: DecisionCard, answer: AnswerWords | undefined): string => (answer ? answerText(keptAnswer(card, answer)) : "");
/** What she sent last to a question, and what the paper says to it now. */
export const sentTo = (card: DecisionCard, now: AnswerNow): string => textOf(card, sentAnswer(now));
export const saysNow = (card: DecisionCard, { answer }: AnswerNow): string => textOf(card, answer);
/** Whether an answer of hers to it waits in the paper, which has it from here or from another device. */
export const isInBatch = ({ answer }: AnswerNow): boolean => answer?.unsent === true;

/** Whether a pick on this phone counts: one in the batch until the paper says something else, words she is changing always; any other while nothing else came of the question. */
const isHeld = (card: DecisionCard, { saved, isTyping, over }: Picked, now: AnswerNow): boolean => (saved !== undefined
  ? isTyping === true || (isInBatch(now) && saved === saysNow(card, now))
  : !isInBatch(now) && (over === undefined || over === sentTo(card, now)));

/** The questions as they stand for her: what is in the batch is what the paper says, here or from another device; what she has only picked is on this phone. */
export const decisionsNow = (cards: readonly DecisionCard[], answers: readonly AnswerNow[], draft: Draft | undefined): Decision[] => cards.map((card, index) => {
  const now = answers[index]!;
  const begun = draft?.picks?.[questionKey(card)];
  return decisionOf(card, pickOf(card, begun && isHeld(card, begun, now) ? draft : undefined, now.answer), sentAnswer(now), isInBatch(now), now.unread);
});

/** What becomes of a pick she left as the screen or the app closed. `save`: words she was changing in the batch. `drop`: the paper has another answer since. */
export const leftOver = (card: DecisionCard, pick: Picked, now: AnswerNow): "save" | "drop" | "keep" => {
  if (pick.isTyping) return isInBatch(now) && pick.saved === saysNow(card, now) ? "save" : "drop";
  return isHeld(card, pick, now) ? "keep" : "drop";
};

/** Her answers as the rules of papers read them (paperStatus.ts), with what is in the batch. */
export const answersOf = (decisions: readonly Decision[], at = ""): ArtifactDecision[] => decisions.map(({ card: { id, question }, made, given, isBatched }) => (given && isBatched
  ? { id, question, answer: { ...given, at, messageId: "", unsent: true }, ...(made ? { sent: made } : {}) }
  : { id, question, ...(made ? { answer: made } : {}) }));

/** Whether a paper just read has these very answers: none came from another device since she looked. */
export const areAnswersIn = (known: readonly ArtifactDecision[] | undefined, decisions: readonly Decision[]): boolean =>
  answersOf(decisions).every(({ id, answer }, index) => textOf(decisions[index]!.card, known?.find((decision) => decision.id === id)?.answer) === textOf(decisions[index]!.card, answer));

/** How many questions wait for her, and once there is something in the batch, how many of those not sent have an answer. With all of them answered nothing waits but the button. */
export const progressOf = (decisions: readonly Decision[]): { open: number; answered?: { done: number; of: number } } => {
  const waiting = decisions.filter(({ made, isBatched }) => !made || isBatched);
  const done = waiting.filter(({ isBatched }) => isBatched).length;
  if (done === waiting.length) return { open: 0 };
  return { open: waiting.length, ...(done > 0 ? { answered: { done, of: waiting.length } } : {}) };
};

/** The one button under a paper. */
export type Foot =
  | { act: "send" | "send-and-sign" | "sign" }
  /** With something `missing` it is not pressed yet. */
  | { act: "publish"; missing: PaperBlocker[] };

interface PaperOnScreen extends Pick<PaperAsRead, "content" | "locks" | "files"> {
  paper: PaperSummary;
  /** The one on screen: the newest, or an earlier one she stays on. */
  version: number;
  headVersion: number;
  decisions: readonly Decision[];
}

/** What her button does now; nothing where nothing is left to do. `signed`: the version she signed last, as it was read. */
export const footOf = ({ paper, version, headVersion, decisions, ...read }: PaperOnScreen, signed: Pick<PaperAsRead, "content" | "files"> | undefined): Foot | undefined => {
  const asRead = { ...read, decisions: answersOf(decisions), change: paper.change, signable: paper.signable };
  if (decisions.some(({ isBatched }) => isBatched)) return { act: sendsAndSigns(asRead, signed, []) ? "send-and-sign" : "send" };
  if (paper.status === "draft" && version === headVersion) return { act: "publish", missing: publishBlockers(asRead, "user") };
  return paper.signable && paper.inForce?.version === version && paper.signedByUser?.version !== version ? { act: "sign" } : undefined;
};

/** What she sends, and the turns of earlier messages it replaces, which nobody has taken. No `message`: she is back at what its member knows. */
export interface Resent {
  message?: Payloads["message.created"];
  replaces: readonly TurnName[];
}

/** Her answer sent from its card: no press of the button under the paper. */
const isSentAlone = (entry: QueueEntry): boolean => isKind(entry, "message.created") && isAnsweredAlone({ metadata: entry.payload });

/**
 * What she sends, in one message with what this phone sent that member before
 * and it has not read. Send all (`sentAll`) takes in those of the same paper:
 * of each question the last answer counts, one sent from its card since too, and what already changed a paper
 * stays. An answer sent from its card takes in the other ones sent so, but not one that Send all has answered anew. `waitingIn`: the turns a message still waits in.
 */
export const inOneMessage = (message: Payloads["message.created"], entries: readonly QueueEntry[], waitingIn: (sent: QueueEntry) => readonly TurnName[]): Resent => {
  const { comments = [], sentAll, targetParticipantIds: [to] = [] } = message;
  const about = new Set(comments.map(({ place }) => batchKey(place)));
  const goesAlong = (entry: OfKind<QueueEntry, "message.created">): boolean => (sentAll
    ? entry.payload.sentAll !== undefined && canTakeBack({ metadata: entry.payload }) && Boolean(entry.payload.comments?.some(({ place }) => about.has(batchKey(place))))
    : isAnsweredAlone({ metadata: message }) && isAnsweredAlone({ metadata: entry.payload }));
  const sent = entries.filter((entry) => isKind(entry, "message.created")).filter(({ status }) => status !== "refused" && status !== "superseded");
  const along = new Set(sent.filter((entry) => entry.payload.targetParticipantIds?.[0] === to && goesAlong(entry) && waitingIn(entry).length > 0));
  const others = sent.filter((entry) => !along.has(entry)).map(({ eventId, payload }) => ({ id: eventId, role: "user" as const, metadata: payload }));
  const stillSaid = ({ payload }: OfKind<QueueEntry, "message.created">): ChatComment[] => withoutOldAnswers(payload.comments ?? [], others);
  const earlier = [...along].filter((entry) => sentAll || stillSaid(entry).length === entry.payload.comments!.length).sort((left, right) => left.order - right.order);
  const unread = earlier.flatMap(stillSaid);
  const all = sentAll ? withUnread(comments, unread) : (comments as readonly DecisionComment[]).reduce(withUnreadAnswers, unread);
  return { ...(all.length > 0 ? { message: { ...message, comments: all, content: commentsText(all) } } : {}), replaces: earlier.flatMap(waitingIn) };
};

/** What she did to this paper: to it itself, or by a message with her answers to it. */
const ofPaper = (entries: readonly QueueEntry[], artifactId: string): QueueEntry[] => entries
  .filter((entry) => entry.status !== "superseded" && (isKind(entry, "paper.act") ? entry.payload.artifactId === artifactId
    : isKind(entry, "message.created") && Boolean(entry.payload.comments?.some(({ place }) => place.kind === "decision" && place.artifactId === artifactId))))
  .sort((left, right) => left.order - right.order);

const BUTTONS: Partial<Record<PaperAct["op"], Foot["act"]>> = { "artifact.publishDraft": "publish", "artifact.sign": "sign" };

/** Which press of the button the paper does not show yet. */
export const pressOnItsWay = (entries: readonly QueueEntry[], artifactId: string, readAt: string): Foot["act"] | undefined =>
  ofPaper(entries, artifactId).filter((entry) => notYetIn(entry, readAt) && !isSentAlone(entry)).flatMap((entry) =>
    (isKind(entry, "message.created") ? (entry.payload.papersSent ? "send-and-sign" : "send") : isKind(entry, "paper.act") ? BUTTONS[entry.payload.op] ?? [] : [])).at(-1);

/** What she said to a member's change: on its way, or refused by her server, in its words. */
export const decisionAbout = (entries: readonly QueueEntry[], changeId: string, readAt: string): { isOnItsWay: boolean; refusal?: string } | undefined => {
  const last = entries.filter((entry) => isKind(entry, "paper.act")).filter(({ payload, status }) => payload.op === "artifact.decide" && payload.request.changeId === changeId && status !== "superseded")
    .sort((left, right) => left.order - right.order).at(-1);
  return last && { isOnItsWay: notYetIn(last, readAt), ...(last.status === "refused" ? { refusal: last.lastError } : {}) };
};

/** Whether the paper is there to be signed, as she set it last. */
export const signableNow = ({ signable }: PaperSummary, entries: readonly QueueEntry[], artifactId: string, readAt: string): boolean =>
  ofPaper(entries, artifactId).filter((entry) => notYetIn(entry, readAt)).reduce((now, entry) =>
    (isKind(entry, "paper.act") && entry.payload.op === "artifact.signable" ? entry.payload.request.signable : now), signable);

/** What she did to the paper that her server has not answered yet; of that, what the button under it waits for. */
export const owedOf = (entries: readonly QueueEntry[], artifactId: string): QueueEntry[] => ofPaper(entries, artifactId).filter(isOwed);
export const owedByButton = (entries: readonly QueueEntry[], artifactId: string): QueueEntry[] => owedOf(entries, artifactId).filter((entry) => !isSentAlone(entry));

/** When her server last took something of it: the paper is read again then. */
export const takenAt = (entries: readonly QueueEntry[], artifactId: string): string =>
  ofPaper(entries, artifactId).reduce((last, { status, updatedAt }) => (status === "acked" && updatedAt > last ? updatedAt : last), "");

/** Why her server did not take the last thing she did to the paper since `after`, in its words. */
export const refusalSince = (entries: readonly QueueEntry[], artifactId: string, after: string): string | undefined => {
  const last = ofPaper(entries, artifactId).filter(({ updatedAt }) => updatedAt >= after).at(-1);
  return last?.status === "refused" ? last.lastError : undefined;
};
