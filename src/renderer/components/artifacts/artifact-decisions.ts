import { createContext, useContext, useMemo } from "react";

import { normalizeArtifactMember } from "../../../shared/artifacts";
import { answerOf, isAnswerTo, laterAnswer } from "../../../shared/decisionCards";
import { askedCards, changeOfPlace } from "../../../shared/lockedChange";
import { isDecisionComment } from "../../../shared/chatComments";
import type { ChatComment, DecisionAnswer, DecisionCard, DecisionComment, DecisionOption, DecisionPlace, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import { useArtifactAddressee } from "../comments/use-artifact-comments";
import { draftedComment, useCommentDrafts, type CommentDraft } from "../comments/use-comment-drafts";

/** What the User said to one question of an artifact. */
export interface CardAnswer {
  /** The decision she made: what she sent. */
  made?: DecisionAnswer;
  /** In the batch, not sent yet. */
  waiting?: DecisionComment;
  /** Her own words while she writes them. */
  draft?: CommentDraft;
}

/** What she does with a question; a change that fails is thrown to the card. */
interface CardAnswering {
  pick: (card: DecisionCard, option: DecisionOption) => Promise<void>;
  /** Words of her own instead of an option, then each change of them, then into the batch with them. */
  own: (card: DecisionCard) => Promise<void>;
  write: (card: DecisionCard, text: string) => void;
  keep: (card: DecisionCard) => Promise<void>;
  /** This answer at once, without the rest of the batch. */
  send: (card: DecisionCard) => Promise<void>;
}

/** The questions of the artifact on screen. */
export interface ArtifactDecisions {
  answerOf: (card: DecisionCard) => CardAnswer;
  /** How many she has not decided; an answer in the batch decides nothing yet. */
  open: number;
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
  const { summary: { id: artifactId, name, headVersion, archivedAt }, version: { version, content }, decisions, locks } = detail;
  const isCurrent = version === headVersion;
  const cards = useMemo(() => askedCards(content, locks), [content, locks]);

  return useMemo(() => {
    const answerOfCard = (card: DecisionCard): CardAnswer => {
      if (!isCurrent) return {};
      const here = <T extends ChatComment>(comment: T): comment is DecisionComment<T> => isDecisionComment(comment)
        && comment.place.artifactId === artifactId && comment.place.decisionId === card.id
        && isAnswerTo(card, comment.place.question, { option: comment.place.option?.label });
      const sent = chat?.sent.find((comment) => here(comment) && comment.place.version === version);
      return {
        // Her message is in the chat a moment before the artifact has its answer.
        made: laterAnswer(decisions?.find(({ id }) => id === card.id)?.answer, sent && answerOf(sent as DecisionComment, sent.messageId)),
        waiting: chat?.waiting.find(here),
        draft: drafts.find(({ place }) => place.kind === "decision" && place.artifactId === artifactId && place.decisionId === card.id)
      };
    };
    const open = isCurrent && !archivedAt ? cards.filter((card) => !answerOfCard(card).made).length : 0;
    if (!isCurrent || archivedAt || !chat) return { answerOf: answerOfCard, open };

    const placeOf = ({ id: decisionId, question, lock }: DecisionCard): DecisionPlace =>
      ({ kind: "decision", artifactId, name, version, decisionId, question, ...(lock ? changeOfPlace(lock) : {}) });
    // Who asked to change locked text need not be who owns the paper.
    const askedBy = ({ lock }: DecisionCard): string | undefined => (lock && chat.members.find(({ handle }) => normalizeArtifactMember(handle) === lock.asked.by)?.id) ?? to;
    // The same answer under the same id for as long as it waits, whoever it was turned to.
    const started = (card: DecisionCard, text: string, place = placeOf(card)): CommentDraft => {
      const { waiting } = answerOfCard(card);
      return { id: waiting?.id ?? crypto.randomUUID(), ...(waiting ? { to: waiting.to } : {}), text, createdAt: new Date().toISOString(), place };
    };
    // On the question as it is asked now: it may have been reworded under what she writes.
    const written = (card: DecisionCard, draft: CommentDraft): ChatComment => {
      const option = draft.place.kind === "decision" ? draft.place.option : undefined;
      return draftedComment({ ...draft, place: { ...placeOf(card), ...(option ? { option } : {}) } }, chat.recipient(draft.to ?? askedBy(card))?.id ?? "");
    };
    const drop = async (card: DecisionCard): Promise<void> => {
      const { waiting } = answerOfCard(card);
      if (waiting) await chat.remove(waiting.id);
    };
    /** What she wrote herself, or what waits. */
    const given = (card: DecisionCard): ChatComment | undefined => {
      const { draft, waiting } = answerOfCard(card);
      return draft ? (draft.text.trim() ? written(card, draft) : undefined) : waiting;
    };
    const answering: CardAnswering = {
      pick: async (card, option) => {
        const { made, draft } = answerOfCard(card);
        // Back to the decision that stands: nothing is left to send.
        if (made?.option === option.label) await drop(card);
        else await chat.save(written(card, started(card, option.label, { ...placeOf(card), option })));
        if (draft) close(draft.id);
      },
      own: async (card) => {
        openDraft(started(card, answerOfCard(card).made?.words ?? ""));
        await drop(card);
      },
      write: (card, text) => {
        const { draft } = answerOfCard(card);
        if (draft) change(draft.id, { text });
        else openDraft(started(card, text));
      },
      keep: async (card) => {
        const { draft, made } = answerOfCard(card);
        if (!draft) return;
        const comment = given(card);
        if (!comment) return drop(card);
        if (made?.words === comment.text) await drop(card);
        else await chat.save(comment);
        close(draft.id);
      },
      send: async (card) => {
        const { draft } = answerOfCard(card);
        const comment = given(card);
        if (!comment) return;
        await chat.send(comment);
        if (draft) close(draft.id);
      }
    };
    return { answerOf: answerOfCard, open, answering };
  }, [chat, drafts, openDraft, change, close, to, artifactId, name, version, isCurrent, archivedAt, cards, decisions]);
}
