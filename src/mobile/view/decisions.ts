import { artifactAddressee } from "../../shared/artifacts";
import { commentsText, isDecisionComment } from "../../shared/chatComments";
import { answerOf, isAnswerTo, laterAnswer } from "../../shared/decisionCards";
import { ALLOW_LOCKED_CHANGE, changeOfPlace } from "../../shared/lockedChange";
import type { ArtifactDecision, ArtifactSummary, ChatComment, DecisionAnswer, DecisionCard, DecisionPlace, LockedChangeAsked, PhoneConfirmation } from "../../shared/types";
import type { Draft, Pick as Picked } from "../data/drafts";
import type { Chat } from "../protocol/chats";
import { isKind, type Payloads, type QueueEntry } from "../queue/entry";
import { mainSessionOf } from "./members";
import { memberNamed } from "./names";
import { notYetIn } from "./waiting";

/** One question of a document: what she decided, and what is picked on its card. */
export interface Decision {
  card: DecisionCard;
  made?: DecisionAnswer;
  /** Her server does not have that decision yet. */
  isOnItsWay?: true;
  pick: Picked;
  /** What is picked, while it is something she has not sent. */
  given?: Pick<DecisionAnswer, "option" | "words">;
}

/** Her answers on this phone that the document as it was read cannot have yet, oldest first. */
export interface Unread {
  decisionId: string;
  question: string;
  answer: DecisionAnswer;
  isOnItsWay: boolean;
}

/** A pick belongs to a question as it is asked: under other words "Yes" is another answer. */
export const questionKey = ({ id, question }: DecisionCard): string => `${id} ${question}`;

export const unreadAnswers = (entries: readonly QueueEntry[], artifactId: string, readAt: string): Unread[] =>
  entries.filter((entry) => isKind(entry, "message.created")).filter((entry) => entry.payload.comments && notYetIn(entry, readAt))
    .sort((left, right) => left.order - right.order)
    .flatMap((entry) => entry.payload.comments!.filter(isDecisionComment).filter(({ place }) => place.artifactId === artifactId).map((comment) => ({
      decisionId: comment.place.decisionId, question: comment.place.question, answer: answerOf(comment, entry.eventId), isOnItsWay: entry.status === "queued"
    })));

/** The questions of a document as they stand for her. `known`: as the server had them. */
export const decisionsIn = (cards: readonly DecisionCard[], known: readonly ArtifactDecision[] | undefined, draft: Draft | undefined, unread: readonly Unread[]): Decision[] =>
  cards.map((card) => {
    const sent = unread.filter(({ decisionId, question, answer }) => decisionId === card.id && isAnswerTo(card, question, answer)).at(-1);
    const made = laterAnswer(known?.find(({ id }) => id === card.id)?.answer, sent?.answer);
    const pick = pickOf(card, draft, made);
    const [option] = pick.options;
    const words = pick.isOwn ? pick.own?.trim() : undefined;
    const isNew = (option !== undefined && option !== made?.option) || (Boolean(words) && words !== made?.words);
    return {
      card,
      ...(made ? { made } : {}),
      ...(made && made === sent?.answer && sent.isOnItsWay ? { isOnItsWay: true } : {}),
      pick,
      ...(isNew ? { given: option !== undefined ? { option } : { words } } : {})
    };
  });

/** What she picked and has not sent, else what she decided. An option the card has no more is no pick. */
const pickOf = (card: DecisionCard, draft: Draft | undefined, made: DecisionAnswer | undefined): Picked => {
  const begun = draft?.picks?.[questionKey(card)];
  if (begun && (begun.isOwn || card.options.some(({ label }) => label === begun.options[0]))) return begun;
  if (!made) return { options: [], own: begun?.own };
  return made.option !== undefined ? { options: [made.option] } : { options: [], isOwn: true, own: made.words };
};

/** The picks with one of them changed. Her own words stay while an option is picked instead. */
export const withDecision = (draft: Draft | undefined, { card, pick }: Decision, change: Partial<Picked>): Partial<Draft> =>
  ({ picks: { ...draft?.picks, [questionKey(card)]: { ...pick, ...change } }, problem: undefined });

const allows = ({ card, given }: Decision): boolean => card.lock !== undefined && given?.option === ALLOW_LOCKED_CHANGE;

/** The changes of locked text she is about to allow. */
export const allowedChanges = (decisions: readonly Decision[]): LockedChangeAsked[] => decisions.filter(allows).map(({ card }) => card.lock!.asked);

/** The member her answers go to: the document's owner, else the main session. */
export const addresseeOf = (document: Pick<ArtifactSummary, "owner">, chat: Chat): string | undefined =>
  memberNamed(chat, artifactAddressee(document))?.id ?? mainSessionOf(chat) ?? chat.members?.[0]?.id;

/** Her answers, one message for each member they go to. `confirmation`: the phone's word for the changes of locked text among them. */
export const answersMessages = (
  decisions: readonly Decision[], document: Pick<DecisionPlace, "artifactId" | "name" | "version">, recipient: (card: DecisionCard) => string, confirmation?: PhoneConfirmation
): Array<Payloads["message.created"]> => {
  const comments = decisions.flatMap((decision): ChatComment[] => {
    const { card, given } = decision;
    return given ? [{
      id: crypto.randomUUID(),
      to: recipient(card),
      text: given.option ?? given.words!,
      createdAt: new Date().toISOString(),
      place: {
        kind: "decision", ...document, decisionId: card.id, question: card.question,
        ...(given.option !== undefined ? { option: card.options.find(({ label }) => label === given.option)! } : {}),
        ...(card.lock ? changeOfPlace(card.lock) : {})
      },
      ...(confirmation && allows(decision) ? { confirmation } : {})
    }] : [];
  });
  return [...new Set(comments.map(({ to }) => to))].map((to) => {
    const own = comments.filter((comment) => comment.to === to);
    return { content: commentsText(own), comments: own, targetParticipantIds: [to] };
  });
};
