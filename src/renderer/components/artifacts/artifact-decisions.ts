import { createContext, useContext, useMemo } from "react";

import { normalizeArtifactMember } from "../../../shared/artifacts";
import { answerOf, answerText, answerWords, isAnswerTo, laterAnswer, type AnswerWords } from "../../../shared/decisionCards";
import { askedCards, asksWhy, changeOfPlace, isBeingMade, offeredAnswer } from "../../../shared/lockedChange";
import { ALLOW_LOCKED_CHANGE } from "../../../shared/lockedChangeWords";
import { isDecisionComment } from "../../../shared/chatComments";
import type { ChatComment, DecisionAnswer, DecisionCard, DecisionComment, DecisionOption, DecisionPlace, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import type { ArtifactChanges } from "./artifact-changes";
import { useArtifactAddressee } from "../comments/use-artifact-comments";
import { answerId } from "../comments/use-paper-answers";
import { addWords, asideId, canSend, draftedComment, draftNow, putAside, typedOf, useCommentDrafts, type CommentDraft } from "../comments/use-comment-drafts";

/** What the User said to one question of an artifact. */
export interface CardAnswer {
  /** It still asks her: a paper that keeps her answers has one as soon as she picks it, any other once she sends it. */
  asks?: boolean;
  /** The decision she made: what she sent. */
  made?: DecisionAnswer;
  /** The change she let through is on its way into the paper: from the press that sends her answer until its text is here. */
  isApplying?: boolean;
  /** Her answer to a request about locked text is going, with the batch too: its card has nothing more to send. */
  isGoing?: boolean;
  /** In the batch, not sent yet. */
  waiting?: DecisionComment;
  /** Her own words while she writes them: on a change of locked text, what she would change instead. */
  draft?: CommentDraft;
  /** What she wrote before she picked an option that takes no words, until she answers. */
  aside?: CommentDraft;
}

/** What is chosen on the card: what she is writing, else what waits, else what she decided. */
export function chosenOf(card: DecisionCard, { draft, waiting, made }: CardAnswer): AnswerWords | undefined {
  const given = draft ? drafted(draft) : waiting ? answerWords(waiting) : made;
  return given && offeredAnswer(card, given);
}

/** What she is writing. */
function drafted({ text, place }: CommentDraft): AnswerWords {
  const option = place.kind === "decision" ? place.option?.label : undefined;
  return option !== undefined && option === text.trim() ? { option } : { words: text };
}

/** What she does with a question; a change that fails is thrown to the card. */
interface CardAnswering {
  /** The paper: what goes with one Send all. */
  batch: string;
  /** An option as picking it answers: a refusal of a change with what she has written she would change. */
  picked: (card: DecisionCard, option: DecisionOption) => AnswerWords;
  pick: (card: DecisionCard, option: DecisionOption) => Promise<void>;
  /** Takes it back: the card is as before she picked. */
  unpick: (card: DecisionCard) => Promise<void>;
  /** Words of her own instead of an option, then each change of them, or of what she would change, then into the batch with them. */
  own: (card: DecisionCard) => Promise<void>;
  write: (card: DecisionCard, text: string) => void;
  keep: (card: DecisionCard) => Promise<void>;
  /** Adds what she said and keeps it, once its field is gone; `typed`: what stood there. */
  late: (card: DecisionCard, typed: string, add: (text: string) => string) => Promise<void>;
  /** This answer at once, without the rest of the batch; absent where the paper keeps her answers itself: they go with Send all alone. */
  send?: (card: DecisionCard) => Promise<void>;
  /** The same for a request about locked text, which has that in every paper (the User, 2027-01-02). `chosen`: what its card shows as picked; it may not be in the batch yet. */
  sendRequest: (card: DecisionCard, chosen: AnswerWords) => Promise<void>;
}

/** The questions of the artifact on screen. */
export interface ArtifactDecisions {
  answerOf: (card: DecisionCard) => CardAnswer;
  /** How many still ask her (CardAnswer.asks). */
  open: number;
  /** What is marked as new in them (ArtifactChanges). */
  marks?: Pick<ArtifactChanges, "questions" | "answers">;
  /** Absent where they only read: an older version, an archived artifact, no chat to send to. */
  answering?: CardAnswering;
}

export const ArtifactDecisionsContext = createContext<ArtifactDecisions | undefined>(undefined);

/** The questions of an artifact's current version with what the User answered,
 *  sent or not, and what she can do with them. */
export function useArtifactDecisions(detail: PublishedArtifactReadResult): ArtifactDecisions {
  const chat = useContext(ChatCommentsContext);
  const { drafts, open: openDraft, change, close } = useCommentDrafts(chat?.conversationId);
  const to = useArtifactAddressee(detail);
  const { summary: { id: artifactId, name, headVersion, archivedAt, paper }, version: { version, content, draft: isDraft }, decisions, locks } = detail;
  const isCurrent = version === headVersion;
  const cards = useMemo(() => askedCards(content, locks), [content, locks]);

  return useMemo(() => {
    const answerOfCard = (card: DecisionCard): CardAnswer => {
      const kept = decisions?.find(({ id }) => id === card.id);
      if (!isCurrent) return { made: kept?.answer };
      const here = <T extends ChatComment>(comment: T): comment is DecisionComment<T> => isDecisionComment(comment)
        && comment.place.artifactId === artifactId && comment.place.decisionId === card.id
        && isAnswerTo(card, comment.place.question, { option: comment.place.option?.label });
      const sent = chat?.sent.find((comment) => here(comment) && comment.place.version === version);
      // Her message is in the chat a moment before the artifact has its answer.
      const known = kept?.answer?.unsent ? kept.sent : kept?.answer;
      const made = laterAnswer(known, sent && answerOf(sent as DecisionComment, sent.messageId));
      const waiting = chat?.waiting.find(here);
      const isGoing = card.lock !== undefined && waiting !== undefined && Boolean(chat?.sending?.includes(waiting.id));
      const begun = drafts.filter(({ place }) => place.kind === "decision" && place.artifactId === artifactId && place.decisionId === card.id);
      const put = asideId({ artifactId, decisionId: card.id });
      const draft = begun.find(({ id }) => id !== put);
      // Written for the question as it is asked now.
      const aside = begun.find(({ id, place, createdAt }) => id === put && place.kind === "decision" && place.question === card.question && !(made && made.at >= createdAt));
      // An empty field refuses a change only once she has picked that.
      const isIdle = card.lock && !made && !waiting && !draft?.text.trim();
      return {
        asks: !made && !(paper && kept?.answer), made, waiting, draft: isIdle ? undefined : draft, aside, isGoing,
        isApplying: (isGoing && waiting.place.option?.label === ALLOW_LOCKED_CHANGE) || isBeingMade(card, made, known)
      };
    };
    const open = isCurrent && !archivedAt ? cards.filter((card) => answerOfCard(card).asks).length : 0;
    if (!isCurrent || archivedAt || !chat) return { answerOf: answerOfCard, open };

    const placeOf = ({ id: decisionId, question, lock }: DecisionCard): DecisionPlace =>
      ({ kind: "decision", artifactId, name, version, ...(isDraft ? { draft: true } : {}), decisionId, question, ...(lock ? changeOfPlace(lock) : {}) });
    // Who asked to change locked text need not be who owns the paper.
    const askedBy = ({ lock }: DecisionCard): string | undefined => (lock && chat.members.find(({ handle }) => normalizeArtifactMember(handle) === lock.asked.by)?.id) ?? to;
    // The same answer under the same id for as long as it waits, whoever it was turned to.
    const started = (card: DecisionCard, text: string, place = placeOf(card)): CommentDraft => {
      const { waiting } = answerOfCard(card);
      return { id: waiting?.id ?? (paper ? answerId(place) : crypto.randomUUID()), ...(waiting ? { to: waiting.to } : {}), text, createdAt: new Date().toISOString(), place };
    };
    const recipient = (card: DecisionCard, { to: picked }: CommentDraft): string => chat.recipient(picked ?? askedBy(card))?.id ?? "";
    // On the question as it is asked now: it may have been reworded under what she writes.
    const written = (card: DecisionCard, draft: CommentDraft): ChatComment => {
      const option = draft.place.kind === "decision" ? draft.place.option : undefined;
      return draftedComment({ ...draft, place: { ...placeOf(card), ...(option ? { option } : {}) } }, recipient(card, draft));
    };
    /** The decision that stands, as one text. */
    const standing = (card: DecisionCard): string | undefined => {
      const { made } = answerOfCard(card);
      return made && answerText(offeredAnswer(card, made));
    };
    const drop = async (card: DecisionCard): Promise<void> => {
      const { waiting } = answerOfCard(card);
      // One she picked a moment ago is on its way to the paper.
      const id = waiting?.id ?? (paper && answerId(placeOf(card)));
      if (id) await chat.remove(id);
    };
    /** What she wrote herself, or what waits. */
    const given = (card: DecisionCard): ChatComment | undefined => {
      const { draft, waiting } = answerOfCard(card);
      return draft ? (canSend({ ...draft, place: placeOf(card) }) ? written(card, draft) : undefined) : waiting;
    };
    const keepDraft = async (card: DecisionCard, draft: CommentDraft): Promise<void> => {
      if (!canSend({ ...draft, place: placeOf(card) })) return drop(card);
      const comment = written(card, draft);
      if (standing(card) === comment.text) await drop(card);
      else await chat.save(comment);
      // What she has written since stays in the field.
      if (draftNow(chat.conversationId, draft.id) === draft) close(draft.id);
    };
    /** The words she has written on the card since she last answered it. */
    const typedOn = (card: DecisionCard): string => {
      const answer = answerOfCard(card);
      return typedOf(chosenOf(card, { ...answer, made: undefined })) || (answer.aside?.text ?? "");
    };
    const picked: CardAnswering["picked"] = (card, { label: option }) => {
      const { made } = answerOfCard(card);
      const why = asksWhy(card, option) && (typedOn(card) || (made && offeredAnswer(card, made).why));
      return { option, ...(why ? { why } : {}) };
    };
    const answering: CardAnswering = {
      batch: artifactId,
      picked,
      pick: async (card, option) => {
        const { draft, aside } = answerOfCard(card);
        const typed = typedOn(card);
        const answer = started(card, answerText(picked(card, option)), { ...placeOf(card), option });
        // Back to the decision that stands: nothing is left to send.
        if (standing(card) === answer.text) await drop(card);
        else await chat.save({ ...answer, to: recipient(card, answer) });
        if (draft) close(draft.id);
        if (typed && !asksWhy(card, option.label)) openDraft(putAside(placeOf(card), typed, answer.createdAt));
        else if (aside) close(aside.id);
      },
      unpick: async (card) => {
        const { draft } = answerOfCard(card);
        const typed = typedOn(card);
        await drop(card);
        if (draft) close(draft.id);
        if (typed) openDraft(putAside(placeOf(card), typed, new Date().toISOString()));
      },
      own: async (card) => {
        const { made, aside } = answerOfCard(card);
        const draft = started(card, typedOn(card) || (made?.words ?? ""));
        if (aside) close(aside.id);
        openDraft(draft);
        await drop(card);
      },
      write: (card, text) => {
        const { draft, aside } = answerOfCard(card);
        if (draft) change(draft.id, { text });
        else openDraft(started(card, text));
        if (aside) close(aside.id);
      },
      keep: async (card) => {
        const { draft } = answerOfCard(card);
        if (draft) await keepDraft(card, draft);
      },
      late: async (card, typed, add) => {
        const draft = answerOfCard(card).draft ?? started(card, typed);
        const now = addWords(chat.conversationId, draft.id, add, draft);
        if (now) await keepDraft(card, now);
      },
      ...(paper ? {} : { send: async (card) => {
        const { draft } = answerOfCard(card);
        const comment = given(card);
        if (!comment) return;
        if (await chat.send({ comment }) && draft) close(draft.id);
      } }),
      sendRequest: async (card, chosen) => {
        const { draft, aside } = answerOfCard(card);
        const option = card.options.find(({ label }) => label === chosen.option);
        const answer = { ...started(card, answerText(chosen), { ...placeOf(card), ...(option ? { option } : {}) }), id: crypto.randomUUID() };
        if (await chat.send({ comment: { ...answer, to: recipient(card, answer) } })) [draft, aside].forEach((begun) => begun && close(begun.id));
      }
    };
    return { answerOf: answerOfCard, open, answering };
  }, [chat, drafts, openDraft, change, close, to, artifactId, name, version, isDraft, isCurrent, archivedAt, paper, cards, decisions]);
}
