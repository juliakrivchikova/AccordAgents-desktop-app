import type { ChatComment, CommentPlace } from "../../../../shared/types";
import { commentQuote } from "../../../../shared/chatComments";
import { APP_COMMENT_DONE_TOOL } from "../../../../shared/appMcpToolContracts";

/** What a comment is on, as its member can find it. */
function placeSentence(place: CommentPlace): string {
  if (place.kind === "artifact") {
    return `text of version ${place.version} of the artifact "${place.name}" (artifactId ${place.artifactId}). ` +
      "Her words are on what stands between [[ and ]], here as it reads, without its markdown:";
  }
  const file = place.displayPath === place.path ? place.path : `${place.displayPath} (${place.path})`;
  const signs = place.lines.some((line) => line.kind) ? "\nA change made in this chat: + a line it added, - one it removed." : "";
  return `${place.where} of ${file}, as they were when User wrote it:${signs}`;
}

/**
 * Comments as their member reads them: before each, what it is on between
 * QUOTE markers (a file's or an artifact's text, never the User's words),
 * then her own words outside any block; last, the app's note on what to do
 * with them.
 */
export function commentsPromptText(comments: readonly ChatComment[], nonce: string): string {
  const parts = comments.map(({ id, place, text }) =>
    `<<<QUOTE ${nonce}>>>\nComment ${id} is on ${placeSentence(place)}\n\n${commentQuote(place)}\n<<<END QUOTE ${nonce}>>>\n${text}`);
  const [one, many] = [comments.length === 1, comments.map(({ id }) => id).join(", ")];
  return [
    ...parts,
    `<<<APP ${nonce}>>>\nUser wrote ${one ? "this comment on the text quoted above it" : `these ${comments.length} comments, each on the text quoted above it`}. ` +
      `Once ${one ? "it is" : "each is"} done, or its question answered in your reply, take ${one ? "it" : "them"} off with \`${APP_COMMENT_DONE_TOOL}\` (${one ? "id" : "ids"} ${many}): until then User sees ${one ? "it" : "them"} on its place as waiting for you.\n<<<END APP ${nonce}>>>`
  ].join("\n\n");
}
