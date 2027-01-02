import { useContext, useEffect, useRef } from "react";

import { chatDraftKey, draftKey, isEmptyDraftList, isEmptyDraftText, setStoredDraft } from "../../app/composer-draft-store";
import { requestComposerFocus } from "../../app/composer-focus-request";
import { documentText, locatePassage } from "../../../shared/documentText";
import { askedCards } from "../../../shared/lockedChange";
import { ARTIFACT_USER_MEMBER, type ArtifactCommentPlace, type PublishedArtifactReadResult } from "../../../shared/types";
import { versionBeside, type TextBeside } from "../artifacts/use-text-beside";
import { isEditable } from "../chat/dictation-target";
import { storedDraftImages, type PendingChatImage } from "../chat/use-chat-composer-images";
import { ChatCommentsContext } from "./chat-comments-context";
import { asideId, closeDraft, commentsInUse, draftPictures, draftsNow, keepOnEarlier, type CommentDraft } from "./use-comment-drafts";

const MOMENT_MS = 500;

/** Of what she is writing on a paper: `gone`, what stands on words or a question its newest text no longer has, with those as she read them;
 *  `back`, what stood on an earlier text and has its words here again. `beside`: the earlier text on screen with it, where a comment on that one has its place. */
export function draftsByWords(all: readonly CommentDraft[], { summary: { id: artifactId }, version: { content }, locks }: PublishedArtifactReadResult, beside?: TextBeside): { gone: { draft: CommentDraft; words: string }[]; back: string[] } {
  // The comment she is changing stays in the batch, where she can go on with it.
  const drafts = all.filter(({ place, editing }) => !editing && (place.kind === "artifact" || place.kind === "decision") && place.artifactId === artifactId);
  if (!drafts.length) return { gone: [], back: [] };
  const [now, before] = [documentText(content).text, beside && documentText(beside.content).text];
  const questions = new Set(askedCards(content, locks).map(({ id }) => id));
  const isHere = ({ id, place }: CommentDraft): boolean => (place.kind === "decision" ? Boolean(place.option) || questions.has(place.decisionId) || id === asideId(place)
    : place.kind === "artifact" && locatePassage(now, place.passage).found);
  const isBeside = ({ place }: CommentDraft): boolean => before !== undefined && place.kind === "artifact" && place.version === versionBeside(beside) && locatePassage(before, place.passage).found;
  return {
    gone: drafts.filter((draft) => !draft.isOnEarlier && !isHere(draft) && !isBeside(draft)).map((draft) => ({ draft, words: draft.place.kind === "decision" ? draft.place.question : (draft.place as ArtifactCommentPlace).passage.quote })),
    back: drafts.filter((draft) => draft.isOnEarlier && isHere(draft)).map(({ id }) => id)
  };
}

const quoted = (words: string): string => words.trim().split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");

/** It goes on in the chat's composer, under those words and after what was in it. Where the caret goes with it; nowhere, there was nothing in it. */
function toComposer(conversationId: string, { id, text }: CommentDraft, words: string): number | undefined {
  const composer = chatDraftKey(conversationId);
  const pictures = storedDraftImages(draftPictures(conversationId, id));
  closeDraft(conversationId, id);
  if (!text.trim() && !pictures.length) return undefined;
  let end = 0;
  setStoredDraft<string>(draftKey("text", composer), (written) => {
    const next = [written.trimEnd(), quoted(words), text.trim()].filter(Boolean).join("\n\n");
    end = next.length;
    return next;
  }, "", isEmptyDraftText);
  if (pictures.length) setStoredDraft<PendingChatImage[]>(draftKey("images", composer), (held) => [...held, ...pictures], [], isEmptyDraftList, storedDraftImages);
  return end;
}

/**
 * A member took out the words the User was writing about, as she let it or
 * while the paper was not on her screen: what she has written goes to the
 * chat's composer (the User, 2027-01-01). `isRead`: the newest text is on
 * screen, and here is where the paper asks her.
 */
export function useGoneWords(detail: PublishedArtifactReadResult, isRead: boolean, beside?: TextBeside): void {
  const conversationId = useContext(ChatCommentsContext)?.conversationId;
  /** The text that stood here last. */
  const last = useRef<string>();
  const { content, author } = detail.version;
  useEffect(() => {
    if (!conversationId || !isRead || last.current === content) return undefined;
    const isHers = last.current !== undefined && author === ARTIFACT_USER_MEMBER;
    let again: ReturnType<typeof setTimeout> | undefined;
    let isOver = false;
    const look = async (): Promise<void> => {
      const isInUse = await commentsInUse();
      if (isOver) return;
      const { gone, back } = draftsByWords(draftsNow(conversationId), detail, beside);
      keepOnEarlier(conversationId, back, false);
      // She took the words out herself: what she writes of them stays where they were.
      if (isHers) keepOnEarlier(conversationId, gone.map(({ draft: { id } }) => id), true);
      const whole = isHers ? [] : gone.filter(({ draft: { id } }) => !isInUse(id) && draftPictures(conversationId, id).every(({ status }) => status !== "loading"));
      const ends = whole.flatMap(({ draft, words }) => toComposer(conversationId, draft, words) ?? []);
      // Once their boxes are closed. Her caret stays where she writes something else.
      if (ends.length) setTimeout(() => { if (!isEditable(document.activeElement)) requestComposerFocus(conversationId, ends.at(-1)); });
      // What is on its way, is being said or has a picture that is still read goes once it is whole.
      if (isHers || whole.length === gone.length) last.current = content;
      else again = setTimeout(() => void look(), MOMENT_MS);
    };
    void look();
    return () => {
      isOver = true;
      clearTimeout(again);
    };
    // Only another text moves anything: how it is drawn (`beside`) does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, isRead, content]);
}
