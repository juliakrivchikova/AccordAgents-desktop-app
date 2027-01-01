import type { ArtifactCommentPlace, ChatComment, ChatMessageMetadata, FileCommentPlace } from "../../../../shared/types";
import { commentQuote, isDecisionComment } from "../../../../shared/chatComments";
import { APP_COMMENT_DONE_TOOL } from "../../../../shared/appMcpToolContracts";
import { isLockedChange } from "../../../../shared/lockedChange";
import { paperAnswersNote, paperOf, requestedChange } from "../../../../shared/paperAnswerNote";

/** What a comment is on, as its member can find it. */
function placeSentence(place: FileCommentPlace | ArtifactCommentPlace): string {
  if (place.kind === "artifact") {
    return `text of ${paperOf(place)}. Her words are on what stands between [[ and ]], here as it reads, without its markdown:`;
  }
  const file = place.displayPath === place.path ? place.path : `${place.displayPath} (${place.path})`;
  const signs = place.lines.some((line) => line.kind) ? "\nA change made in this chat: + a line it added, - one it removed." : "";
  return `${place.where} of ${file}, as they were when User wrote it:${signs}`;
}

/** What stands above the User's words: a comment's text or lines, an answer's question. */
function quoted({ id, place }: ChatComment): string {
  if (place.kind === "decision" && isLockedChange(place)) return `Your request to change locked text in ${paperOf(place)}. ${requestedChange(place)}`;
  if (place.kind !== "decision") return `Comment ${id} is on ${placeSentence(place)}\n\n${commentQuote(place)}`;
  const meaning = !place.option ? "\n\nUser answers in her own words." : place.option.description ? `\n\nThe option she picked means: ${place.option.description}` : "";
  return `Question "${place.decisionId}" in ${paperOf(place)}:\n\n${place.question}${meaning}`;
}

/** The app's note on what to do with the comments and answers above it. */
function whatNext(comments: readonly ChatComment[], lockedChanges: ChatMessageMetadata["lockedChanges"]): string {
  const [decided, asked] = [comments.filter(isDecisionComment), comments.filter((comment) => !isDecisionComment(comment))];
  const lines: string[] = [];
  if (asked.length > 0) {
    const [one, many] = [asked.length === 1, asked.map(({ id }) => id).join(", ")];
    lines.push(`User wrote ${one ? "this comment on the text quoted above it" : `these ${asked.length} comments, each on the text quoted above it`}. ` +
      `Once ${one ? "it is" : "each is"} done, or its question answered in your reply, take ${one ? "it" : "them"} off with \`${APP_COMMENT_DONE_TOOL}\` (${one ? "id" : "ids"} ${many}): until then User sees ${one ? "it" : "them"} on its place as waiting for you.`);
  }
  lines.push(...paperAnswersNote(decided.map(({ id, place }) => ({ ...place, ...(lockedChanges?.[id] ? { outcome: lockedChanges[id] } : {}) }))));
  return lines.join("\n");
}

/**
 * Comments as their member reads them: before each, what it is on between
 * QUOTE markers (a file's or an artifact's text, never the User's words),
 * then her own words outside any block; last, the app's note on what to do
 * with them. An answer to a question of a paper reads the same way.
 * `lockedChanges`: what came of the changes of locked text they let through.
 */
export function commentsPromptText(comments: readonly ChatComment[], nonce: string, lockedChanges?: ChatMessageMetadata["lockedChanges"]): string {
  return [
    ...comments.map((comment) => `<<<QUOTE ${nonce}>>>\n${quoted(comment)}\n<<<END QUOTE ${nonce}>>>\n${comment.text}`),
    `<<<APP ${nonce}>>>\n${whatNext(comments, lockedChanges)}\n<<<END APP ${nonce}>>>`
  ].join("\n\n");
}
