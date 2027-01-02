import { useCallback, useEffect, type SetStateAction } from "react";

import { draftKey, isEmptyDraftList, setStoredDraft, storedDraft, useStoredDraft } from "../../app/composer-draft-store";
import { typedIn } from "../../../shared/decisionCards";
import { isLockedChange, refusal } from "../../../shared/lockedChange";
import type { ChatComment, ChatImageAttachment, DecisionComment, DecisionPlace } from "../../../shared/types";
import { heldNames, holdNames } from "../../lib/held-names";
import { spokenInto } from "../chat/microphone-lock";
import { isSpeakingInto } from "../chat/speaking-field";
import { revokePendingImageUrls, storedDraftImages, type PendingChatImage } from "../chat/use-chat-composer-images";

/** A comment being written: a new one, or (`editing`) the new text of one
 *  that waits in the batch, under the same id. */
export interface CommentDraft extends Omit<ChatComment, "to"> {
  /** The member the User picked; none, the one the comment is for by itself. */
  to?: string;
  /** Where its box is: under the lines, or in the batch above the composer. */
  editing?: "place" | "batch";
  /** Its words stand in an earlier text of the paper alone: it began there, or she took them out herself. */
  isOnEarlier?: true;
}

/** Whether what is written can be sent. `pictures` say it without words. */
export const canSend = ({ text }: Pick<CommentDraft, "text">, pictures: readonly PendingChatImage[] = []): boolean =>
  pictures.every(({ status }) => status === "ready") && (text.trim() !== "" || pictures.length > 0);

const NO_PICTURES: PendingChatImage[] = [];

/** Where the pictures of a comment being written are kept: apart from its text, which is saved with every word. */
export const commentComposer = (conversationId: string, id: string): string => `comment:${conversationId}:${id}`;

export const picturesKey = (conversationId: string, id: string): string => draftKey("images", commentComposer(conversationId, id));

/** The pictures of a comment being written. */
export const draftPictures = (conversationId: string, id: string): PendingChatImage[] => storedDraft(picturesKey(conversationId, id), NO_PICTURES);

const setPictures = (conversationId: string, id: string, pictures: SetStateAction<PendingChatImage[]>): void =>
  setStoredDraft(picturesKey(conversationId, id), pictures, NO_PICTURES, isEmptyDraftList, storedDraftImages);

const keepPictures = (conversationId: string, id: string, pictures: PendingChatImage[]): void => {
  revokePendingImageUrls(draftPictures(conversationId, id));
  setPictures(conversationId, id, pictures);
};

const unreadPicture = ({ id, filename, mimeType, sizeBytes }: ChatImageAttachment): PendingChatImage =>
  ({ id, kind: "image", filename, mimeType, sizeBytes, status: "loading", kept: true });

const readPicture = (conversationId: string, picture: PendingChatImage): Promise<PendingChatImage> =>
  window.consensus.readChatAttachment({ conversationId, attachmentId: picture.id }).then(
    ({ dataBase64 }): PendingChatImage => ({ ...picture, dataBase64, status: "ready", error: undefined }),
    (): PendingChatImage => ({ ...picture, status: "error", error: "Could not read this image." })
  );

/** The pictures of a waiting comment, whole: the ones kept with the chat go once it is saved or deleted. */
export const picturesToEdit = (conversationId: string, pictures: readonly ChatImageAttachment[]): Promise<PendingChatImage[]> =>
  Promise.all(pictures.map((picture) => readPicture(conversationId, unreadPicture(picture))));

/** Reads those a waiting comment being edited has without their bytes: once its box is opened, again after a restart, and before it is sent. */
export const readKeptPictures = async (conversationId: string, id: string): Promise<void> => {
  const unread = draftPictures(conversationId, id).filter(({ kept, dataBase64 }) => kept && !dataBase64);
  await Promise.all(unread.map(async (picture) => {
    const read = await readPicture(conversationId, picture);
    // One taken out meanwhile stays out.
    setPictures(conversationId, id, (current) => current.map((item) => (item.id === read.id ? read : item)));
  }));
};

/** What a draft becomes once it is added or sent. An option put in other words is an answer of her own;
 *  to a request about locked text that keeps the text as it is. */
export function draftedComment({ id, text, createdAt, place }: CommentDraft, to: string): ChatComment {
  const words = text.trim();
  if (place.kind !== "decision" || place.option?.label === words) return { id, to, text: words, createdAt, place };
  if (isLockedChange(place)) return { id, to, createdAt, ...refusal(place, words) };
  const { option: _, ...question } = place;
  return { id, to, text: words, createdAt, place: question };
}

/** The words of a waiting comment that can be edited; none where she accepted or declined a change of locked text, as she wrote nothing there. */
export const wordsToEdit = ({ place, text }: ChatComment): string | undefined =>
  (place.kind === "decision" && isLockedChange(place) ? typedIn({ place, text }) || undefined : text);

/** The draft that keeps what she picked on a card, or writes there, until she says what becomes of it: on this device alone, and no answer yet. */
export const pickId = ({ artifactId, decisionId }: Pick<DecisionPlace, "artifactId" | "decisionId">): string => `pick ${artifactId} ${decisionId}`;

/** An answer that was in the batch, picked on its card again. */
export function pickAgain({ place: { option, ...place }, text }: Pick<DecisionComment, "place" | "text">): CommentDraft {
  const typed = typedIn({ place: { ...place, option }, text });
  return { id: pickId(place), createdAt: new Date().toISOString(), ...(typed || !option ? { text: typed, place } : { text: option.label, place: { ...place, option } }) };
}

/** The draft that keeps her words on a card while its answer is an option that takes none: no answer itself, they come back with the one they are for. */
export const asideId = ({ artifactId, decisionId }: Pick<DecisionPlace, "artifactId" | "decisionId">): string => `aside ${artifactId} ${decisionId}`;

/** `createdAt`: that of the answer they give way to. Once that is sent, or a later one, they are gone. */
export function putAside({ option: _, ...place }: DecisionPlace, text: string, createdAt: string): CommentDraft {
  return { id: asideId(place), text, createdAt, place };
}

const NONE: readonly CommentDraft[] = [];

const draftsKey = (conversationId: string): string => draftKey("comments", `files:${conversationId}`);

/** The comments being written in a chat, as they stand now. */
export const draftsNow = (conversationId: string): readonly CommentDraft[] => storedDraft(draftsKey(conversationId), NONE);

export function closeDraft(conversationId: string, id: string): void {
  setStoredDraft(draftsKey(conversationId), (current) => current.filter((item) => item.id !== id), NONE, isEmptyDraftList);
  keepPictures(conversationId, id, NO_PICTURES);
}

/** A comment being written as it stands now, whoever draws it; none once it is closed. */
export const draftNow = (conversationId: string, id: string): CommentDraft | undefined =>
  draftsNow(conversationId).find((draft) => draft.id === id);

/** Whether these stand on an earlier text of their paper alone (CommentDraft). */
export function keepOnEarlier(conversationId: string, ids: readonly string[], isOnEarlier: boolean): void {
  if (!ids.length) return;
  setStoredDraft(draftsKey(conversationId), (current) => current.map(({ isOnEarlier: was, ...item }) => ((ids.includes(item.id) ? isOnEarlier : was) ? { ...item, isOnEarlier: true as const } : item)), NONE, isEmptyDraftList);
}

const GOING = "accordagents-comment";
const going = new Set<string>();

/** A comment is being added or sent: its draft stays until that is done. */
export async function whileGoing<Done>(id: string, act: () => Promise<Done>): Promise<Done> {
  going.add(id);
  const end = holdNames([`${GOING} ${id}`]);
  try {
    return await act();
  } finally {
    going.delete(id);
    end();
  }
}

/** Whether a comment is being added, sent or dictated into, in whichever window. */
export async function commentsInUse(): Promise<(id: string) => boolean> {
  const [isHeld, isSpoken] = await Promise.all([heldNames(), spokenInto()]);
  return (id) => going.has(id) || isHeld(`${GOING} ${id}`) || isSpeakingInto(id) || isSpoken(id);
}

/** Adds words she said to a comment whose field is gone by now. One closed meanwhile stays closed, or begins again as `closed`. */
export function addWords(conversationId: string, id: string, add: (text: string) => string, closed?: CommentDraft): CommentDraft | undefined {
  setStoredDraft(draftsKey(conversationId), (current) => (
    (closed && !current.some((item) => item.id === id) ? [...current, closed] : current).map((item) => (item.id === id ? { ...item, text: add(item.text) } : item))
  ), NONE, isEmptyDraftList);
  return draftNow(conversationId, id);
}

/** Before these are sent: one she is still changing goes as it reads now, with what she writes until it is saved, and its box closes. Throws where one cannot go. */
export async function keepEdits(conversationId: string, waiting: readonly ChatComment[], save: (comment: ChatComment) => Promise<void>): Promise<void> {
  for (const { id, to } of waiting) {
    await readKeptPictures(conversationId, id);
    for (let isKept = false; !isKept;) {
      const [edit, pictures] = [draftNow(conversationId, id), draftPictures(conversationId, id)];
      // One that cannot go holds them all until she takes it off, as in the composer.
      const held = pictures.find(({ status }) => status !== "ready");
      if (held) throw new Error(held.error ?? "Could not read this image.");
      if (!edit) break;
      const isWhole = canSend(edit, pictures);
      // She took all of it out: the old one is not what she means to send.
      if (!isWhole && edit.place.kind !== "decision") throw new Error("A comment is empty. Write it or delete it.");
      if (isWhole) await save(draftedComment(edit, edit.to ?? to));
      isKept = draftNow(conversationId, id) === edit && draftPictures(conversationId, id) === pictures;
      if (isKept) closeDraft(conversationId, id);
    }
  }
}

/** Boxes opened in this window, by id, each with its chat, until they close; what is written in another one is drawn here too, and leaves the keys where they are. */
const openedHere = new Map<string, string>();
export const isOpenedHere = (id: string): boolean => openedHere.has(id);

/** The comments being written in a chat, kept as every unsent draft is:
 *  another file, another chat or a restart leaves them where they were. */
export function useCommentDrafts(conversationId: string | undefined) {
  const [drafts, setDrafts] = useStoredDraft<readonly CommentDraft[]>(
    conversationId === undefined ? undefined : draftsKey(conversationId), NONE, isEmptyDraftList
  );
  // Closed in another window too.
  useEffect(() => {
    for (const [id, chat] of openedHere) if (chat === conversationId && !drafts.some((draft) => draft.id === id)) openedHere.delete(id);
  }, [drafts, conversationId]);
  /** Opens a box; a new one nobody has written in, or is dictating into, closes, as it holds nothing: one opened elsewhere
   *  once the other windows have said so. `pictures`: those of `draft`, where they are read already. */
  const open = useCallback(({ images = [], ...draft }: CommentDraft, pictures = images.map(unreadPicture)) => {
    if (conversationId === undefined) return;
    openedHere.set(draft.id, conversationId);
    keepPictures(conversationId, draft.id, pictures);
    const isBlank = (item: CommentDraft): boolean => item.id !== draft.id && !item.editing && !item.text.trim()
      && !isSpeakingInto(item.id) && draftPictures(conversationId, item.id).length === 0;
    const ofOthers = draftsNow(conversationId).filter((item) => isBlank(item) && !isOpenedHere(item.id)).map(({ id }) => id);
    setDrafts((current) => [...current.filter((item) => item.id !== draft.id && !(isOpenedHere(item.id) && isBlank(item))), draft]);
    if (ofOthers.length === 0) return;
    void spokenInto().then((isSpoken) => setDrafts((current) => current.filter((item) => !ofOthers.includes(item.id) || isSpoken(item.id) || !isBlank(item))));
  }, [conversationId, setDrafts]);
  const change = useCallback((id: string, next: Pick<CommentDraft, "text"> | Pick<CommentDraft, "to">) => {
    setDrafts((current) => current.map((item) => (item.id === id ? { ...item, ...next } : item)));
  }, [setDrafts]);
  const close = useCallback((id: string) => {
    if (conversationId !== undefined) closeDraft(conversationId, id);
  }, [conversationId]);
  return { drafts, open, change, close };
}
