import type { ChatComment } from "../../../../shared/types";
import { quotedLines } from "../../../../shared/chatComments";
import { APP_COMMENT_DONE_TOOL } from "../../../../shared/appMcpToolContracts";

/**
 * Comments as their member reads them: before each, the lines it is about
 * between QUOTE markers (a file's text, never the User's words), then her
 * own words outside any block; last, the app's note on what to do with them.
 */
export function commentsPromptText(comments: readonly ChatComment[], nonce: string): string {
  const parts = comments.map(({ id, place, text }) => {
    const signs = place.lines.some((line) => line.kind) ? "\nA change made in this chat: + a line it added, - one it removed." : "";
    return `<<<QUOTE ${nonce}>>>\nComment ${id} is on ${place.where} of ${place.displayPath === place.path ? place.path : `${place.displayPath} (${place.path})`}, as they were when User wrote it:${signs}\n\n${quotedLines(place)}\n<<<END QUOTE ${nonce}>>>\n${text}`;
  });
  const [one, many] = [comments.length === 1, comments.map(({ id }) => id).join(", ")];
  return [
    ...parts,
    `<<<APP ${nonce}>>>\nUser wrote ${one ? "this comment on the lines quoted above it" : `these ${comments.length} comments, each on the lines quoted above it`}. ` +
      `Once ${one ? "it is" : "each is"} done, or its question answered in your reply, take ${one ? "it" : "them"} off with \`${APP_COMMENT_DONE_TOOL}\` (${one ? "id" : "ids"} ${many}): until then User sees ${one ? "it" : "them"} on the file as waiting for you.\n<<<END APP ${nonce}>>>`
  ].join("\n\n");
}
