import { useContext } from "react";

import type { ArtifactSummary } from "../../../shared/types";
import { draftKey, isEmptyDraftList, useStoredDraft } from "../../app/composer-draft-store";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import { useCommentDrafts } from "../comments/use-comment-drafts";

/** Whether a paper waits for the User: a question or a request about her locked text, a change of its Draft, or her signature. */
export const waitsForUser = (summary: Pick<ArtifactSummary, "archivedAt" | "openDecisions" | "paper"> | undefined): boolean =>
  Boolean(summary && !summary.archivedAt && (summary.openDecisions || summary.paper?.change || summary.paper?.signRequest));

const NONE: readonly { artifactId: string }[] = [];

/** Whether something of hers on a paper has not gone anywhere yet: comments and answers that are not sent, a comment she is writing, words she is changing in their place. */
export function useUnsent(conversationId: string, artifactId: string): boolean {
  const chat = useContext(ChatCommentsContext);
  const [words] = useStoredDraft(draftKey("words", `files:${conversationId}`), NONE, isEmptyDraftList);
  const { drafts } = useCommentDrafts(conversationId);
  return Boolean(chat?.hasUnsent?.(artifactId)) || words.some((edit) => edit.artifactId === artifactId)
    || drafts.some(({ place, text }) => place.kind === "artifact" && place.artifactId === artifactId && text.trim() !== "");
}
