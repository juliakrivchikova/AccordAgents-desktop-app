import { useContext, useEffect, useRef } from "react";

import { chatDraftKey, draftKey, isEmptyDraftText, setStoredDraft } from "../../app/composer-draft-store";
import { requestComposerFocus } from "../../app/composer-focus-request";
import { documentText, locatePassage } from "../../../shared/documentText";
import { askedCards } from "../../../shared/lockedChange";
import type { PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext } from "./chat-comments-context";
import { asideId, useCommentDrafts, type CommentDraft } from "./use-comment-drafts";

/** Of what she is writing on a paper, what stands on words or a question the next text no longer has; `words`: those, as she read them. */
export function draftsOnGoneText(drafts: readonly CommentDraft[], before: string, { summary: { id: artifactId }, version: { content }, locks }: PublishedArtifactReadResult): { draft: CommentDraft; words: string }[] {
  const [was, is] = [documentText(before).text, documentText(content).text];
  const questions = new Set(askedCards(content, locks).map(({ id }) => id));
  return drafts.flatMap((draft) => {
    const { place, editing } = draft;
    // The comment she is changing stays in the batch, where she can go on with it.
    if (editing) return [];
    if (place.kind === "decision") {
      const isHers = place.artifactId === artifactId && !place.option && !questions.has(place.decisionId) && draft.id !== asideId(place);
      return isHers ? [{ draft, words: place.question }] : [];
    }
    if (place.kind !== "artifact" || place.artifactId !== artifactId) return [];
    return locatePassage(was, place.passage).found && !locatePassage(is, place.passage).found ? [{ draft, words: place.passage.quote }] : [];
  });
}

const quoted = (words: string): string => words.trim().split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");

/**
 * A member's change of the Draft went through while the User was writing about
 * words it takes out: what she has written goes on in the chat's composer,
 * under those words and after what was in it (the User, 2027-01-01).
 */
export function useGoneWords(detail: PublishedArtifactReadResult): void {
  const conversationId = useContext(ChatCommentsContext)?.conversationId;
  const { drafts, close } = useCommentDrafts(conversationId);
  const last = useRef(detail);
  useEffect(() => {
    const before = last.current;
    last.current = detail;
    const isThrough = before.summary.paper?.change && before.summary.paper.change.id !== detail.summary.paper?.change?.id;
    if (!conversationId || !isThrough || before.version.content === detail.version.content) return;
    let length: number | undefined;
    for (const { draft, words } of draftsOnGoneText(drafts, before.version.content, detail)) {
      close(draft.id);
      const text = draft.text.trim();
      if (!text) continue;
      setStoredDraft<string>(draftKey("text", chatDraftKey(conversationId)), (written) => {
        const next = [written.trimEnd(), quoted(words), text].filter(Boolean).join("\n\n");
        length = next.length;
        return next;
      }, "", isEmptyDraftText);
    }
    if (length !== undefined) requestComposerFocus(conversationId, length);
  }, [detail, conversationId, drafts, close]);
}
