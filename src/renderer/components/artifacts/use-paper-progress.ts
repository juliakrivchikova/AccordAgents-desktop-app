import { useContext, useMemo } from "react";

import { answerText } from "../../../shared/decisionCards";
import { paperProgress, type PaperProgress } from "../../../shared/paperProgress";
import type { ChatComment, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import { useBegun } from "../comments/use-begun";

/** How far the User is with the version on screen. `isEdited`: she is rewriting its text. */
export function usePaperProgress({ summary, version, decisions, locks, files }: PublishedArtifactReadResult, isEdited: boolean): PaperProgress | undefined {
  const { id, conversationId, paper, headVersion } = summary;
  const chat = useContext(ChatCommentsContext);
  const { comments, answers, isReworded } = useBegun(conversationId, id, version.content);
  const isOnPaper = ({ place }: ChatComment): boolean => place.kind === "artifact" && place.artifactId === id;
  const waiting = (chat?.waiting ?? []).filter(isOnPaper);
  const unsentComments = waiting.length;
  // One that waits and is changed is the same comment.
  const begunComments = comments.filter((begun) => !waiting.some((comment) => comment.id === begun.id)).length;
  // To a question without one it is no answer yet: that is what is left there.
  const begunAnswers = answers.filter(({ place, text }) => {
    const answer = place.kind === "decision" && decisions?.find((decision) => decision.id === place.decisionId)?.answer;
    return answer && !answer.unsent && answerText(answer).trim() !== text.trim();
  }).length;
  const openComments = (chat?.sent ?? []).filter(isOnPaper).length;
  const isUnsaved = isEdited || isReworded;
  const isNewest = version.version === headVersion;
  const change = paper?.change;
  return useMemo(() => paperProgress({ content: version.content, decisions, locks, files, isNewest, change, unsentComments, begunComments, begunAnswers, openComments, isEdited: isUnsaved }),
    [version.content, decisions, locks, files, isNewest, change, unsentComments, begunComments, begunAnswers, openComments, isUnsaved]);
}
