import { useContext } from "react";

import type { ArtifactSummary } from "../../../shared/types";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import { useBegun } from "../comments/use-begun";

/** Whether a paper waits for the User: a question or a request about her locked text, a change of its Draft, or her signature. */
export const waitsForUser = (summary: Pick<ArtifactSummary, "archivedAt" | "openDecisions" | "paper"> | undefined): boolean =>
  Boolean(summary && !summary.archivedAt && (summary.openDecisions || summary.paper?.change || summary.paper?.signRequest));

/** Whether something of hers on a paper has not gone anywhere yet: comments and answers that are not sent, a comment she is writing, words she is changing in their place. */
export function useUnsent(conversationId: string, artifactId: string, content: string | undefined): boolean {
  const chat = useContext(ChatCommentsContext);
  const { comments, isReworded } = useBegun(conversationId, artifactId, content);
  return Boolean(chat?.hasUnsent?.(artifactId)) || isReworded || comments.length > 0;
}
