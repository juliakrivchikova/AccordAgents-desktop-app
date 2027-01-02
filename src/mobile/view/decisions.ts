import { artifactAddressee } from "../../shared/artifacts";
import { commentsText, isDecisionComment } from "../../shared/chatComments";
import { answerOf, answerText, isAnswerTo, laterAnswer, type AnswerWords } from "../../shared/decisionCards";
import { asksWhy, changeOfPlace, isBeingMade, offeredAnswer } from "../../shared/lockedChange";
import { ALLOW_LOCKED_CHANGE, KEEP_LOCKED_TEXT } from "../../shared/lockedChangeWords";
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
  /** The change she let through is not in the document as it was read: her server makes it. */
  isApplying?: true;
  pick: Picked;
  /** What is picked, while it is something she has not sent. */
  given?: AnswerWords;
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
    const kept = known?.find(({ id }) => id === card.id)?.answer;
    const made = laterAnswer(kept, sent?.answer);
    return decisionOf(card, pickOf(card, draft, made && offeredAnswer(card, made)), made, made === kept ? undefined : sent);
  });

/** `unread`: `made` is not in the document as it was read, and whether her server has it. */
export const decisionOf = (card: DecisionCard, pick: Picked, made: DecisionAnswer | undefined, unread?: { isOnItsWay?: boolean }): Decision => {
  const given = answerBy(card, pick);
  return {
    card,
    ...(made ? { made } : {}),
    ...(made && unread?.isOnItsWay ? { isOnItsWay: true } : {}),
    ...(unread && isBeingMade(card, made, undefined) ? { isApplying: true } : {}),
    pick,
    ...(given && answerText(given) !== (made && answerText(offeredAnswer(card, made))) ? { given } : {})
  };
};

/** What she answers with a pick: nothing while she has not picked, or has written no words of her own yet. */
export const answerBy = (card: DecisionCard, { options: [option], isOwn, own }: Picked): AnswerWords | undefined => {
  const words = own?.trim();
  if (option !== undefined) return { option, ...(words && asksWhy(card, option) ? { why: words } : {}) };
  return isOwn && words ? { words } : undefined;
};

/** What she picked and has not sent, else what she decided. An option the card has no more is no pick. */
export const pickOf = (card: DecisionCard, draft: Draft | undefined, made: AnswerWords | undefined): Picked => {
  const begun = draft?.picks?.[questionKey(card)];
  // Words of her own, begun while a change of locked text still took them, say what she would change instead.
  if (card.lock && begun?.isOwn && begun.own?.trim()) return { options: [KEEP_LOCKED_TEXT], own: begun.own };
  if (begun && ((begun.isOwn && !card.lock) || card.options.some(({ label }) => label === begun.options[0]))) return begun;
  if (!made) return { options: [], own: begun?.own };
  return made.option !== undefined ? { options: [made.option], own: made.why } : { options: [], isOwn: true, own: made.words };
};

/** The draft once the answer to one question went out. What she went on typing meanwhile stays. */
export const withoutPick = (draft: Draft | undefined, card: DecisionCard, sent: Picked | undefined): Partial<Draft> => {
  const { [questionKey(card)]: pick, ...picks } = draft?.picks ?? {};
  return pick === sent ? { picks } : {};
};

/** The picks with one of them changed. Her own words stay while an option is picked instead. */
export const withDecision = (draft: Draft | undefined, { card, pick }: Decision, change: Partial<Picked>): Partial<Draft> =>
  ({ picks: { ...draft?.picks, [questionKey(card)]: { ...pick, ...change, saved: undefined } }, problem: undefined });

/** Whether she is about to let a change of locked text through. */
const allows = ({ card, given }: Decision): boolean => card.lock !== undefined && given?.option === ALLOW_LOCKED_CHANGE;

/** The changes of locked text she is about to allow. */
export const allowedChanges = (decisions: readonly Decision[]): LockedChangeAsked[] => decisions.filter(allows).map(({ card }) => card.lock!.asked);

/** The same request with the change let through at once, whatever is picked on it. */
export const applyingNow = (decision: Decision): Decision => ({ ...decision, given: { option: ALLOW_LOCKED_CHANGE } });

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
      text: answerText(given),
      createdAt: new Date().toISOString(),
      place: {
        kind: "decision", ...document, decisionId: card.id, question: card.question,
        ...(given.option !== undefined ? { option: card.options.find(({ label }) => label === given.option)! } : {}),
        ...(card.lock ? changeOfPlace(card.lock) : {})
      },
      ...(confirmation && allows(decision) ? { confirmation } : {})
    }] : [];
  });
  return byMember(comments);
};

/** One message for each member these go to. */
export const byMember = (comments: readonly ChatComment[]): Array<Payloads["message.created"]> => [...new Set(comments.map(({ to }) => to))].map((to) => {
  const own = comments.filter((comment) => comment.to === to);
  return { content: commentsText(own), comments: own, targetParticipantIds: [to] };
});
