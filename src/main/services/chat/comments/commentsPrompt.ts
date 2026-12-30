import type { ArtifactCommentPlace, ChatComment, DecisionPlace, FileCommentPlace } from "../../../../shared/types";
import { commentQuote, isDecisionComment } from "../../../../shared/chatComments";
import { APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REVISE_TOOL, APP_COMMENT_DONE_TOOL } from "../../../../shared/appMcpToolContracts";
import { allowsLockedChange, isLockedChange } from "../../../../shared/lockedChange";

const paperOf = ({ artifactId, name, version }: ArtifactCommentPlace | DecisionPlace): string => `version ${version} of the paper "${name}" (artifactId ${artifactId})`;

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
  if (place.kind === "decision" && isLockedChange(place)) return `Your request to change locked text in ${paperOf(place)}. The new text you asked for:\n\n${place.wording}`;
  if (place.kind !== "decision") return `Comment ${id} is on ${placeSentence(place)}\n\n${commentQuote(place)}`;
  const meaning = !place.option ? "\n\nUser answers in her own words." : place.option.description ? `\n\nThe option she picked means: ${place.option.description}` : "";
  return `Question "${place.decisionId}" in ${paperOf(place)}:\n\n${place.question}${meaning}`;
}

/** The app's note on what to do with the comments and answers above it. */
function whatNext(comments: readonly ChatComment[]): string {
  const [decided, asked] = [comments.filter(isDecisionComment), comments.filter((comment) => !isDecisionComment(comment))];
  const [answers, changes] = [decided.filter(({ place }) => !isLockedChange(place)), decided.filter(({ place }) => isLockedChange(place))];
  const lines: string[] = [];
  if (asked.length > 0) {
    const [one, many] = [asked.length === 1, asked.map(({ id }) => id).join(", ")];
    lines.push(`User wrote ${one ? "this comment on the text quoted above it" : `these ${asked.length} comments, each on the text quoted above it`}. ` +
      `Once ${one ? "it is" : "each is"} done, or its question answered in your reply, take ${one ? "it" : "them"} off with \`${APP_COMMENT_DONE_TOOL}\` (${one ? "id" : "ids"} ${many}): until then User sees ${one ? "it" : "them"} on its place as waiting for you.`);
  }
  if (answers.length > 0) {
    const one = answers.length === 1;
    lines.push(`User made ${one ? "the decision quoted above" : `the ${answers.length} decisions quoted above`}. The paper keeps ${one ? "it" : "each"} on its card: leave ${one ? "that card" : "those cards"} in place and unchanged in later versions, since only User changes a decision. ` +
      `\`${APP_ARTIFACT_READ_TOOL}\` lists every question of the paper with its answer.`);
  }
  if (changes.some(({ place }) => allowsLockedChange(place))) {
    lines.push(`User lets the locked text change. Make the change now: revise the paper with \`${APP_ARTIFACT_REVISE_TOOL}\`, with exactly the text quoted above in the place of the locked text. This lets that one change through; the lock stays on the new text.`);
  }
  if (changes.some(({ place }) => !allowsLockedChange(place))) {
    lines.push("User did not let the locked text change as you asked: it stays exactly as it is" +
      (changes.some(({ place }) => !place.option) ? `. If what she wrote asks for another wording, ask for that one with \`${APP_ARTIFACT_REQUEST_CHANGE_TOOL}\`: only her answer to a request lets locked text change.` : "."));
  }
  return lines.join("\n");
}

/**
 * Comments as their member reads them: before each, what it is on between
 * QUOTE markers (a file's or an artifact's text, never the User's words),
 * then her own words outside any block; last, the app's note on what to do
 * with them. An answer to a question of a paper reads the same way.
 */
export function commentsPromptText(comments: readonly ChatComment[], nonce: string): string {
  return [
    ...comments.map((comment) => `<<<QUOTE ${nonce}>>>\n${quoted(comment)}\n<<<END QUOTE ${nonce}>>>\n${comment.text}`),
    `<<<APP ${nonce}>>>\n${whatNext(comments)}\n<<<END APP ${nonce}>>>`
  ].join("\n\n");
}
