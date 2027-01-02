import { useContext, useMemo } from "react";

import { paperProgress, type PaperProgress } from "../../../shared/paperProgress";
import type { ChatComment, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import { useBegun } from "../comments/use-begun";

/** How far the User is with the version on screen. `begunAnswers`: to questions that have one. `isEdited`: she is rewriting its text. */
export function usePaperProgress({ summary, version, decisions, locks, files }: PublishedArtifactReadResult, begunAnswers: number, isEdited: boolean): PaperProgress | undefined {
  const { id, conversationId, paper, headVersion, archivedAt } = summary;
  const chat = useContext(ChatCommentsContext);
  const { comments, isReworded } = useBegun(conversationId, id, version.content);
  const isOnPaper = ({ place }: ChatComment): boolean => place.kind === "artifact" && place.artifactId === id;
  const waiting = (chat?.waiting ?? []).filter(isOnPaper);
  const unsentComments = waiting.length;
  // One that waits and is changed is the same comment.
  const begunComments = comments.filter((begun) => !waiting.some((comment) => comment.id === begun.id)).length;
  const openComments = (chat?.sent ?? []).filter(isOnPaper).length;
  const isUnsaved = isEdited || isReworded;
  // An archived one is done with, as an older version is.
  const isNewest = version.version === headVersion && !archivedAt;
  const change = paper?.change;
  return useMemo(() => paperProgress({ content: version.content, decisions, locks, files, isNewest, change, unsentComments, begunComments, begunAnswers, openComments, isEdited: isUnsaved }),
    [version.content, decisions, locks, files, isNewest, change, unsentComments, begunComments, begunAnswers, openComments, isUnsaved]);
}
