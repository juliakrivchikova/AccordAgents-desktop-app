import { createContext, useContext, useMemo } from "react";

import { normalizeArtifactMember } from "../../../shared/artifacts";
import { answerOf, answerText, answerWords, isAnswerTo, laterAnswer, type AnswerWords } from "../../../shared/decisionCards";
import { answerOnCard, askedCards, changeOfPlace, isBeingMade } from "../../../shared/lockedChange";
import { ALLOW_LOCKED_CHANGE } from "../../../shared/lockedChangeWords";
import { decisionKey, isDecisionComment } from "../../../shared/chatComments";
import type { ChatComment, DecisionAnswer, DecisionCard, DecisionComment, DecisionOption, DecisionPlace, PublishedArtifactReadResult } from "../../../shared/types";
import { useSpokenNames } from "../chat/speaking-field";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import type { ArtifactChanges } from "./artifact-changes";
import { useArtifactAddressee } from "../comments/use-artifact-comments";
import { answerId } from "../comments/use-paper-answers";
import { addWords, asideId, canSend, draftedComment, draftNow, pickId, putAside, useCommentDrafts, whileGoing, type CommentDraft } from "../comments/use-comment-drafts";

/** How one question of an artifact stands for the User. */
export interface CardAnswer {
  /** It still asks her: until she sends an answer, or adds one to the batch. */
  asks?: boolean;
  /** The decision she made: what she sent. */
  made?: DecisionAnswer;
  /** What is picked on its card: what goes with the batch, or what she has picked there and said nothing of yet; else her decision. */
  chosen?: AnswerWords;
  /** In the batch, not sent yet. */
  isBatched?: boolean;
  /** She picked something on it, or writes there, since she last answered. */
  isBegun?: boolean;
  /** Something is picked that she has not sent: it can be. */
  isReady?: boolean;
  /** The change she let through is on its way into the paper: from the press that sends her answer until its text is here. */
  isApplying?: boolean;
  /** Her answer is going, with the batch too: its card has nothing more to send. */
  isGoing?: boolean;
}

/** The same with what it is made of. */
interface HeldAnswer extends CardAnswer {
  /** What waits in the batch, and its words while she changes them. */
  waits?: DecisionComment;
  edit?: CommentDraft;
  /** What she picked on the card, or writes there, on this device alone. */
  pick?: CommentDraft;
  /** What she wrote before she picked an option, until she answers. */
  aside?: CommentDraft;
}

/** What she is writing, or an option she picked. */
function drafted({ text, place }: CommentDraft): AnswerWords {
  const option = place.kind === "decision" ? place.option?.label : undefined;
  return option !== undefined && option === text.trim() ? { option } : { words: text };
}

/** Whether two answers, as the card shows them, say the same. */
const isSame = (one: AnswerWords | undefined, other: AnswerWords | undefined): boolean => one !== undefined && other !== undefined && answerText(one).trim() === answerText(other).trim();

/** What she does with a question; a change that fails is thrown to the card. */
interface CardAnswering {
  /** The paper: what goes with one Send all. */
  batch: string;
  /** Picks a row: an option, or words of her own. It says nothing yet; what the batch had of it is taken out. */
  pick: (card: DecisionCard, option: DecisionOption) => Promise<void>;
  own: (card: DecisionCard) => Promise<void>;
  /** What is picked, into the batch, and out of it again. */
  add: (card: DecisionCard) => Promise<void>;
  takeOut: (card: DecisionCard) => Promise<void>;
  /** Her own words as she types them, and once she stops: those of an answer in the batch change there. */
  write: (card: DecisionCard, text: string) => void;
  keep: (card: DecisionCard) => Promise<void>;
  /** Adds what she said once its field is gone; `typed`: what stood there. */
  late: (card: DecisionCard, typed: string, add: (text: string) => string) => Promise<void>;
  /** What is picked at once, without the rest of the batch. */
  send: (card: DecisionCard) => Promise<void>;
}

/** The questions of the artifact on screen. */
export interface ArtifactDecisions {
  answerOf: (card: DecisionCard) => CardAnswer;
  /** How many still ask her (CardAnswer.asks). */
  open: number;
  /** How many that have an answer she is giving another one: picked, typed or being said, and not in the paper yet. */
  anew: number;
  /** What is marked as new in them (ArtifactChanges). */
  marks?: Pick<ArtifactChanges, "questions" | "answers">;
  /** Absent where they only read: an older version, an archived artifact, no chat to send to. */
  answering?: CardAnswering;
}

export const ArtifactDecisionsContext = createContext<ArtifactDecisions | undefined>(undefined);

/**
 * The questions of an artifact's current version with what the User answered,
 * sent or not, and what she can do with them. A row she picks is hers alone: it
 * is kept as unfinished words are, on this device. Add to batch puts it into
 * the paper, not sent; Apply now sends it at once (the User, 2027-01-02).
 */
export function useArtifactDecisions(detail: PublishedArtifactReadResult): ArtifactDecisions {
  const chat = useContext(ChatCommentsContext);
  const { drafts, open: openDraft, change, close } = useCommentDrafts(chat?.conversationId);
  const to = useArtifactAddressee(detail);
  const spoken = useSpokenNames();
  const { summary: { id: artifactId, name, headVersion, archivedAt, paper }, version: { version, content, draft: isDraft }, decisions, locks } = detail;
  const isCurrent = version === headVersion;
  const cards = useMemo(() => askedCards(content, locks), [content, locks]);

  return useMemo(() => {
    const answerOfCard = (card: DecisionCard): HeldAnswer => {
      const kept = decisions?.find(({ id }) => id === card.id);
      if (!isCurrent) return { made: kept?.answer, chosen: kept?.answer && answerOnCard(card, kept.answer) };
      const here = <T extends ChatComment>(comment: T): comment is DecisionComment<T> => isDecisionComment(comment)
        && comment.place.artifactId === artifactId && comment.place.decisionId === card.id
        && isAnswerTo(card, comment.place.question, { option: comment.place.option?.label });
      const sent = chat?.sent.find((comment) => here(comment) && comment.place.version === version);
      // Her message is in the chat a moment before the artifact has its answer.
      const known = kept?.answer?.unsent ? kept.sent : kept?.answer;
      const made = laterAnswer(known, sent && answerOf(sent as DecisionComment, sent.messageId));
      const waits = chat?.waiting.find(here);
      // Until the chat has read what the paper keeps of hers, the paper says it.
      const unread = made === known && kept?.answer?.unsent && !chat?.read?.has(artifactId) ? kept.answer : undefined;
      const batched = waits ? answerWords(waits) : unread;
      const begun = drafts.filter(({ place }) => place.kind === "decision" && place.artifactId === artifactId && place.decisionId === card.id);
      const put = asideId({ artifactId, decisionId: card.id });
      const stands = made && answerText(made);
      /** Begun on the question as it is asked now, over the answer that stands: once there is another, she means none of it. The app of before kept only when. */
      const isOfNow = ({ place, createdAt }: CommentDraft): boolean => place.kind === "decision" && isAnswerTo(card, place.question, { option: place.option?.label })
        && (place.before === stands || (place.before === undefined && createdAt > made!.at));
      const edit = batched && begun.find(({ id }) => id === (waits?.id ?? answerId({ artifactId, decisionId: card.id })));
      // What is in the batch counts: another device may have put it there since.
      const pick = batched ? undefined : begun.filter((draft) => draft.id !== put && isOfNow(draft)).at(-1);
      const aside = begun.find((draft) => draft.id === put && isOfNow(draft));
      const draft = edit ?? pick;
      const given = draft ? drafted(draft) : batched ?? made;
      const chosen = given && answerOnCard(card, given);
      const isGoing = waits !== undefined && Boolean(chat?.sending?.includes(waits.id));
      return {
        asks: !made && !batched, made, chosen, isBatched: batched !== undefined, isBegun: draft !== undefined, waits, edit, pick, aside, isGoing,
        isReady: chosen !== undefined && answerText(chosen).trim() !== "" && !isSame(chosen, made && answerOnCard(card, made)),
        isApplying: (isGoing && waits.place.option?.label === ALLOW_LOCKED_CHANGE) || isBeingMade(card, made, known)
      };
    };
    const isAnew = (card: DecisionCard): boolean => {
      const { made, isReady } = answerOfCard(card);
      return made !== undefined && (isReady === true || spoken.includes(decisionKey({ artifactId, decisionId: card.id }))) && !decisions?.find(({ id }) => id === card.id)?.answer?.unsent;
    };
    const [open, anew] = isCurrent && !archivedAt ? [cards.filter((card) => answerOfCard(card).asks).length, cards.filter(isAnew).length] : [0, 0];
    if (!isCurrent || archivedAt || !chat) return { answerOf: answerOfCard, open, anew };

    /** `before`: the answer that stands, which its member is told of with another one. */
    const placeOf = (card: DecisionCard): DecisionPlace => {
      const { made } = answerOfCard(card);
      return {
        kind: "decision", artifactId, name, version, ...(isDraft ? { draft: true } : {}), decisionId: card.id, question: card.question,
        ...(card.lock ? changeOfPlace(card.lock) : {}), ...(made ? { before: answerText(made) } : {})
      };
    };
    // Who asked to change locked text need not be who owns the paper.
    const askedBy = ({ lock }: DecisionCard): string | undefined => (lock && chat.members.find(({ handle }) => normalizeArtifactMember(handle) === lock.asked.by)?.id) ?? to;
    const openPick = (card: DecisionCard, text: string, option?: DecisionOption): void =>
      openDraft({ id: pickId({ artifactId, decisionId: card.id }), text, createdAt: new Date().toISOString(), place: { ...placeOf(card), ...(option ? { option } : {}) } });
    const closeAll = (...begun: (CommentDraft | undefined)[]): void => begun.forEach((draft) => draft && close(draft.id));
    /** Her own words on the card since she last answered it. */
    const typedOn = (card: DecisionCard): string => {
      const { edit, pick, waits, chosen, aside } = answerOfCard(card);
      return ((edit || pick || waits) && chosen?.words?.trim()) || (aside?.text ?? "");
    };
    const written = (card: DecisionCard, draft: CommentDraft): ChatComment => draftedComment(draft, chat.recipient(draft.to ?? askedBy(card))?.id ?? "");
    /** What is picked, as an answer; none while there is nothing she has not said already. */
    const answerNow = (card: DecisionCard, id: string): ChatComment | undefined => {
      const { chosen, isReady, waits } = answerOfCard(card);
      if (!chosen || !isReady) return undefined;
      const option = card.options.find(({ label }) => label === chosen.option);
      return written(card, {
        id, to: waits?.to, text: option?.label ?? chosen.words ?? "", createdAt: new Date().toISOString(), place: { ...placeOf(card), ...(option ? { option } : {}) }
      });
    };
    /** What she types into her own words on the card: those of the answer in the batch, or of what she picked. */
    const field = (card: DecisionCard, text: string): CommentDraft => {
      const { isBatched, waits } = answerOfCard(card);
      const place = placeOf(card);
      return { id: waits?.id ?? (isBatched ? answerId : pickId)(place), to: waits?.to, text, createdAt: new Date().toISOString(), place };
    };
    const drop = async (card: DecisionCard): Promise<void> => {
      const { waits, isBatched } = answerOfCard(card);
      if (isBatched) await chat.remove(waits?.id ?? answerId(placeOf(card)));
    };
    const answering: CardAnswering = {
      batch: artifactId,
      pick: async (card, option) => {
        const { edit, pick, made } = answerOfCard(card);
        const typed = typedOn(card);
        // The decision that stands: nothing else is picked then.
        if (isSame(made && answerOnCard(card, made), { option: option.label })) closeAll(pick);
        else openPick(card, option.label, option);
        if (typed) openDraft(putAside(placeOf(card), typed, new Date().toISOString()));
        closeAll(edit);
        await drop(card);
      },
      own: async (card) => {
        const { made, edit, aside } = answerOfCard(card);
        openPick(card, typedOn(card) || ((made && answerOnCard(card, made).words) ?? ""));
        closeAll(aside, edit);
        await drop(card);
      },
      add: async (card) => {
        const { pick, waits } = answerOfCard(card);
        // The same answer under the same id for as long as it waits.
        const answer = answerNow(card, waits?.id ?? (paper ? answerId(placeOf(card)) : crypto.randomUUID()));
        if (!answer) return;
        await whileGoing((pick ?? answer).id, () => chat.save(answer));
        closeAll(pick);
      },
      takeOut: async (card) => {
        const { chosen, edit } = answerOfCard(card);
        const option = card.options.find(({ label }) => label === chosen?.option);
        openPick(card, option?.label ?? chosen?.words ?? "", option);
        closeAll(edit);
        await drop(card);
      },
      write: (card, text) => {
        const { edit, pick, aside } = answerOfCard(card);
        const begun = edit ?? pick;
        if (begun) change(begun.id, { text });
        else openDraft(field(card, text));
        closeAll(aside);
      },
      keep: async (card) => {
        const { edit } = answerOfCard(card);
        if (!edit) return;
        const answer = answerNow(card, edit.id);
        // Nothing is left to say, or only what she has said already.
        if (!answer && !edit.text.trim()) openPick(card, "");
        if (answer) await whileGoing(edit.id, () => chat.save(answer));
        else await drop(card);
        // What she has written since stays in the field.
        if (!answer || draftNow(chat.conversationId, edit.id) === edit) close(edit.id);
      },
      late: async (card, typed, add) => {
        const { edit, pick, isBatched } = answerOfCard(card);
        const draft = edit ?? pick ?? field(card, typed);
        const now = addWords(chat.conversationId, draft.id, add, draft);
        if (!now || !isBatched || !canSend(now)) return;
        await whileGoing(now.id, () => chat.save(written(card, now)));
        close(now.id);
      },
      send: async (card) => {
        const { edit, pick, aside } = answerOfCard(card);
        const answer = answerNow(card, crypto.randomUUID());
        if (answer && await whileGoing((edit ?? pick ?? answer).id, () => chat.send({ comment: answer }))) closeAll(edit, pick, aside);
      }
    };
    return { answerOf: answerOfCard, open, anew, answering };
  }, [chat, drafts, spoken, openDraft, change, close, to, artifactId, name, version, isDraft, isCurrent, archivedAt, paper, cards, decisions]);
}
