import type { ChatComment, ChatMessageMetadata, CommentPlace, DecisionPlace } from "../../../../shared/types";
import { commentImages, commentQuote, isDecisionComment } from "../../../../shared/chatComments";
import {
  APP_ARTIFACT_PUBLISH_TOOL, APP_ARTIFACT_READ_FILE_TOOL, APP_ARTIFACT_REQUEST_SIGNATURE_TOOL, APP_ARTIFACT_REVISE_TOOL, APP_CHAT_READ_ATTACHMENT_TOOL, APP_CHAT_READ_MESSAGES_TOOL, APP_COMMENT_DONE_TOOL
} from "../../../../shared/appMcpToolContracts";
import { isLockedChange } from "../../../../shared/lockedChange";
import { laterChanged, paperAnswersNote, paperOf, paperSentNote, requestedChange } from "../../../../shared/paperAnswerNote";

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
type CameOfIt = Pick<ChatMessageMetadata, "lockedChanges" | "paperOutcomes" | "sentAll" | "signCardsGone" | "laterChanges">;

/** Which of the message's pictures User attached to this comment: they come beside the text, those of the comments above (`before`) first. */
function attachedPictures({ id, text, images = [] }: ChatComment, before: number, all: number): string {
  const [whose, which] = images.length === 1 ? ["this picture", "It is"] : [`these ${images.length} pictures`, "They are"];
  return [
    `User attached ${whose} to comment ${id}${text ? "" : ", and wrote no words"}. ${which} among the pictures of this message (open one again with \`${APP_CHAT_READ_ATTACHMENT_TOOL}\`):`,
    ...images.map(({ id: attachmentId, filename }, index) => `- picture ${before + index + 1} of ${all}: "${filename}" (attachmentId ${attachmentId})`)
  ].join("\n");
}

/**
 * What a comment that changes nothing in the text leaves to do. It took down
 * the card that asks her to sign, and only a member brings that back: told
 * just to ask whether that was all, Haiku did, and the card stayed away.
 * `gone`: the versions the server says the card asked about.
 */
const unchangedText = (gone: string): string => "If nothing in the text has to change and the paper has no Draft, there is nothing to publish, so do not ask whether that is all: answer her, take the comment off, and " +
  `${gone ? "put that card up again" : "if the card that asks her to sign was up (a comment takes it down), put it up again"} for the same version, in this turn, with \`${APP_ARTIFACT_REQUEST_SIGNATURE_TOOL}\`.`;
const cardGone = (gone: string): string => (gone ? ` Her comment took down the card that asks her to sign ${gone}.` : "");
const PAPER_ROUND_DONE = ` Make every change this calls for in one call of \`${APP_ARTIFACT_REVISE_TOOL}\` with publish: true; with nothing to change, publish the Draft as it is with \`${APP_ARTIFACT_PUBLISH_TOOL}\`. Then do what the answer of that call names as next, before you reply.`;
const PAPER_COMMENT_ALONE = "If it asks for a change, make it in the Draft and do not publish yet. While the paper has a Draft, also one from before: once you have dealt with everything she sent and no question of the paper is open, ask her in the chat whether that is all, and publish when she says so.";

/** The app's note on what to do with the comments and answers above it. */
function whatNext(comments: readonly ChatComment[], { lockedChanges, paperOutcomes = {}, sentAll, signCardsGone = {}, laterChanges = {} }: CameOfIt): string {
  const [decided, asked] = [comments.filter(isDecisionComment), comments.filter((comment) => !isDecisionComment(comment))];
  const nameOf = (artifactId: string): string | undefined => comments.flatMap(({ place }) => ("artifactId" in place && place.artifactId === artifactId ? [place.name] : []))[0];
  // One her message published already has a note of its own (paperSentNote).
  const onPaper = comments.some(({ place }) => "artifactId" in place && !paperOutcomes[place.artifactId]);
  const isPublished = Object.keys(paperOutcomes).length > 0;
  const gone = Object.entries(signCardsGone).map(([artifactId, version]) => paperOf({ artifactId, name: nameOf(artifactId), version })).join(" and ");
  const lines: string[] = [];
  if (asked.length > 0) {
    const [one, many] = [asked.length === 1, asked.map(({ id }) => id).join(", ")];
    const on = asked.some(({ place }) => "picture" in place) ? "text or picture" : "text";
    lines.push(`User wrote ${one ? `this comment on the ${on} quoted above it` : `these ${asked.length} comments, each on the ${on} quoted above it`}. ` +
      `Once ${one ? "it is" : "each is"} done, or its question answered in your reply, take ${one ? "it" : "them"} off with \`${APP_COMMENT_DONE_TOOL}\` (${one ? "id" : "ids"} ${many}): until then User sees ${one ? "it" : "them"} on its place as waiting for you.`);
  }
  lines.push(...paperAnswersNote(decided.map(({ id, place }) => ({ ...place, ...(lockedChanges?.[id] ? { outcome: lockedChanges[id] } : {}) }))));
  lines.push(...Object.entries(paperOutcomes).map(([artifactId, outcome]) => paperSentNote({ artifactId, name: nameOf(artifactId) }, outcome, laterChanges[artifactId])));
  lines.push(...Object.entries(laterChanges).filter(([artifactId]) => !paperOutcomes[artifactId]?.signed).map(([artifactId, later]) => laterChanged({ artifactId, name: nameOf(artifactId) }, later)));
  if (sentAll === "goes-on") lines.push("This is the first part of what User sent you at once (Send all): the rest comes in her next message. Publish nothing until you have read it; if it does not come, ask her in the chat whether that is all." +
    (gone ? `${cardGone(gone)} Once the rest is done too, and nothing in the text had to change, put it up again for the same version with \`${APP_ARTIFACT_REQUEST_SIGNATURE_TOOL}\`.` : ""));
  else if (sentAll) lines.push(`User sent you all she had at once (Send all): she is done with this round.${onPaper ? `${cardGone(gone)}${PAPER_ROUND_DONE}${asked.length > 0 ? ` ${unchangedText(gone)}` : ""}` : isPublished ? "" : " Go on with your work."}`);
  else if (onPaper && asked.length > 0) lines.push(`User sent this by itself, so more may follow.${cardGone(gone)} ${PAPER_COMMENT_ALONE} ${unchangedText(gone)}`);
  return lines.join("\n");
}

/**
 * Comments as their member reads them: before each, what it is on between
 * QUOTE markers (a file's or an artifact's text, never the User's words),
 * then her own words outside any block; last, the app's note on what to do
 * with them. An answer to a question of a paper reads the same way. Under a
 * comment with pictures the app says which of the message's they are.
 */
export function commentsPromptText(comments: readonly ChatComment[], nonce: string, cameOfIt: CameOfIt = {}): string {
  const note = (words: string): string => `<<<APP ${nonce}>>>\n${words}\n<<<END APP ${nonce}>>>`;
  const all = commentImages(comments).length;
  return [
    ...comments.flatMap((comment, index) => [
      [`<<<QUOTE ${nonce}>>>\n${quoted(comment)}\n<<<END QUOTE ${nonce}>>>`, comment.text].filter(Boolean).join("\n"),
      ...(comment.images?.length ? [note(attachedPictures(comment, commentImages(comments.slice(0, index)).length, all))] : [])
    ]),
    note(whatNext(comments, cameOfIt))
  ].join("\n\n");
}
