import type { ChatComment, ChatMessageMetadata, CommentPlace, DecisionPlace } from "../../../../shared/types";
import { commentQuote, isDecisionComment } from "../../../../shared/chatComments";
import { APP_ARTIFACT_READ_FILE_TOOL, APP_CHAT_READ_ATTACHMENT_TOOL, APP_CHAT_READ_MESSAGES_TOOL, APP_COMMENT_DONE_TOOL } from "../../../../shared/appMcpToolContracts";
import { isLockedChange } from "../../../../shared/lockedChange";
import { paperAnswersNote, paperOf, paperSentNote, requestedChange } from "../../../../shared/paperAnswerNote";

/** What a comment is on, as its member `to` can find it. */
function placeSentence(place: Exclude<CommentPlace, DecisionPlace>, to: string): string {
  if (place.kind !== "file") {
    const isPaper = place.kind === "artifact";
    const where = isPaper ? paperOf(place) : `${place.author.id === to ? "your" : `@${place.author.handle}'s`} reply (message ${place.messageId})`;
    if (!place.picture) {
      return `text of ${where}. Her words are on what stands between [[ and ]], here as it reads, without its markdown${isPaper ? "" : ` (\`${APP_CHAT_READ_MESSAGES_TOOL}\` with the message's id${place.part ? " and detail \"turn\"" : ""} gives the whole reply)`}:`;
    }
    const { id, filename } = place.picture;
    // Its member may never have seen it, or have lost it to a compaction.
    const open = isPaper ? `\`${APP_ARTIFACT_READ_FILE_TOOL}\` (artifactId ${place.artifactId}, file ${id})` : `\`${APP_CHAT_READ_ATTACHMENT_TOOL}\` (attachmentId ${id})`;
    return `the whole of the picture "${filename}" in ${where}. Open it with ${open}.${isPaper ? " It stands between [[ and ]] in the paper's text:" : ""}`;
  }
  const file = place.displayPath === place.path ? place.path : `${place.displayPath} (${place.path})`;
  const signs = place.lines.some((line) => line.kind) ? "\nA change made in this chat: + a line it added, - one it removed." : "";
  return `${place.where} of ${file}, as they were when User wrote it:${signs}`;
}

/** What stands above the User's words: a comment's text or lines, an answer's question. */
function quoted({ id, place, to }: ChatComment): string {
  if (place.kind === "decision" && isLockedChange(place)) return `Your request to change locked text in ${paperOf(place)}. ${requestedChange(place)}`;
  if (place.kind !== "decision") return `Comment ${id} is on ${placeSentence(place, to)}${place.kind === "reply" && place.picture ? "" : `\n\n${commentQuote(place)}`}`;
  const meaning = !place.option ? "\n\nUser answers in her own words." : place.option.description ? `\n\nThe option she picked means: ${place.option.description}` : "";
  return `Question "${place.decisionId}" in ${paperOf(place)}:\n\n${place.question}${meaning}`;
}

/** What her server says came of her message, and whether it was all she had. */
type CameOfIt = Pick<ChatMessageMetadata, "lockedChanges" | "paperOutcomes" | "sentAll">;

/** The app's note on what to do with the comments and answers above it. */
function whatNext(comments: readonly ChatComment[], { lockedChanges, paperOutcomes = {}, sentAll }: CameOfIt): string {
  const [decided, asked] = [comments.filter(isDecisionComment), comments.filter((comment) => !isDecisionComment(comment))];
  const lines: string[] = [];
  if (asked.length > 0) {
    const [one, many] = [asked.length === 1, asked.map(({ id }) => id).join(", ")];
    const on = asked.some(({ place }) => "picture" in place) ? "text or picture" : "text";
    lines.push(`User wrote ${one ? `this comment on the ${on} quoted above it` : `these ${asked.length} comments, each on the ${on} quoted above it`}. ` +
      `Once ${one ? "it is" : "each is"} done, or its question answered in your reply, take ${one ? "it" : "them"} off with \`${APP_COMMENT_DONE_TOOL}\` (${one ? "id" : "ids"} ${many}): until then User sees ${one ? "it" : "them"} on its place as waiting for you.`);
  }
  lines.push(...paperAnswersNote(decided.map(({ id, place }) => ({ ...place, ...(lockedChanges?.[id] ? { outcome: lockedChanges[id] } : {}) }))));
  const nameOf = (artifactId: string): string | undefined => comments.flatMap(({ place }) => ("artifactId" in place && place.artifactId === artifactId ? [place.name] : []))[0];
  lines.push(...Object.entries(paperOutcomes).map(([artifactId, outcome]) => paperSentNote({ artifactId, name: nameOf(artifactId) }, outcome)));
  if (sentAll) lines.push("User sent you all she had at once (Send all): she is done with this round, go on with your work.");
  return lines.join("\n");
}

/**
 * Comments as their member reads them: before each, what it is on between
 * QUOTE markers (a file's or an artifact's text, never the User's words),
 * then her own words outside any block; last, the app's note on what to do
 * with them. An answer to a question of a paper reads the same way.
 */
export function commentsPromptText(comments: readonly ChatComment[], nonce: string, cameOfIt: CameOfIt = {}): string {
  return [
    ...comments.map((comment) => `<<<QUOTE ${nonce}>>>\n${quoted(comment)}\n<<<END QUOTE ${nonce}>>>\n${comment.text}`),
    `<<<APP ${nonce}>>>\n${whatNext(comments, cameOfIt)}\n<<<END APP ${nonce}>>>`
  ].join("\n\n");
}
