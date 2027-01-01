import { useCallback } from "react";

import { draftKey, isEmptyDraftList, useStoredDraft } from "../../app/composer-draft-store";
import { answerWords, type AnswerWords } from "../../../shared/decisionCards";
import { allowsLockedChange, isLockedChange, refusal } from "../../../shared/lockedChange";
import type { ChatComment, DecisionPlace } from "../../../shared/types";

/** A comment being written: a new one, or (`editing`) the new text of one
 *  that waits in the batch, under the same id. */
export interface CommentDraft extends Omit<ChatComment, "to"> {
  /** The member the User picked; none, the one the comment is for by itself. */
  to?: string;
  /** Where its box is: under the lines, or in the batch above the composer. */
  editing?: "place" | "batch";
}

/** Whether what is written can be sent: what is wrong with a change of locked text is up to her to say. */
export const canSend = ({ text, place }: Pick<CommentDraft, "text" | "place">): boolean => text.trim() !== "" || (place.kind === "decision" && isLockedChange(place));

/** What a draft becomes once it is added or sent. An option put in other words is an answer of her own;
 *  on a change of locked text she writes only what is wrong with it, or nothing. */
export function draftedComment({ id, text, createdAt, place }: CommentDraft, to: string): ChatComment {
  const words = text.trim();
  if (place.kind !== "decision" || place.option?.label === words) return { id, to, text: words, createdAt, place };
  if (isLockedChange(place)) return { id, to, createdAt, ...refusal(place, words) };
  const { option: _, ...question } = place;
  return { id, to, text: words, createdAt, place: question };
}

/** The words of a waiting comment that can be edited; none where she lets locked text change, as she wrote nothing there. */
export function wordsToEdit({ place, text }: ChatComment): string | undefined {
  if (place.kind !== "decision" || !isLockedChange(place)) return text;
  const { why, words } = answerWords({ place, text });
  return allowsLockedChange(place) ? undefined : why ?? words ?? "";
}

/** What she typed herself of an answer: words of her own, or what is wrong with a change. */
export const typedOf = ({ why = "", words = "" }: AnswerWords = {}): string => why.trim() || words.trim();

/** The draft that keeps her words on a card while its answer is an option that takes none: no answer itself, they come back with the one they are for. */
export const asideId = ({ artifactId, decisionId }: Pick<DecisionPlace, "artifactId" | "decisionId">): string => `aside ${artifactId} ${decisionId}`;

/** `createdAt`: that of the answer they give way to. Once that is sent, or a later one, they are gone. */
export function putAside({ option: _, ...place }: DecisionPlace, text: string, createdAt: string): CommentDraft {
  return { id: asideId(place), text, createdAt, place };
}

const NONE: readonly CommentDraft[] = [];

/** The comments being written in a chat, kept as every unsent draft is:
 *  another file, another chat or a restart leaves them where they were. */
export function useCommentDrafts(conversationId: string | undefined) {
  const [drafts, setDrafts] = useStoredDraft<readonly CommentDraft[]>(
    conversationId === undefined ? undefined : draftKey("comments", `files:${conversationId}`), NONE, isEmptyDraftList
  );
  /** Opens a box; a new one nobody has written in closes, as it holds nothing. */
  const open = useCallback((draft: CommentDraft) => {
    setDrafts((current) => [...current.filter((item) => item.id !== draft.id && (item.editing || item.text.trim())), draft]);
  }, [setDrafts]);
  const change = useCallback((id: string, next: Pick<CommentDraft, "text"> | Pick<CommentDraft, "to">) => {
    setDrafts((current) => current.map((item) => (item.id === id ? { ...item, ...next } : item)));
  }, [setDrafts]);
  const close = useCallback((id: string) => {
    setDrafts((current) => current.filter((item) => item.id !== id));
  }, [setDrafts]);
  return { drafts, open, change, close };
}
