import { inCodeBlock } from "./codeFence";
import { PASSAGE_AROUND } from "./documentText";
import { fileBasename } from "./filePreview";
import { shownRequestText } from "./lockedChangeWords";
import { mainSessionMemberOf } from "./mainSession";
import { messageDelivery } from "./messageDelivery";
import type { ArtifactCommentPlace, ChatComment, ChatImageAttachment, ChatMessage, CommentedLine, CommentedPicture, CommentPlace, DecisionComment, DecisionPlace, FileCommentPlace, SentComment } from "./types";

/** What a comment keeps of the lines it is about: the member has the file. */
export const COMMENT_LINES_MAX = 80;
const COMMENT_LINES_MAX_CHARS = 8_000;
/** At most this many sent comments are shown on their places, the newest. */
const SENT_COMMENTS_MAX = 100;

type Members = readonly { id: string }[];

/** Whether it is the User's answer to a question of a paper. */
export const isDecisionComment = <T extends ChatComment>(comment: T): comment is DecisionComment<T> => comment.place.kind === "decision";

/** One question of one paper. */
export const decisionKey = ({ artifactId, decisionId }: Pick<DecisionPlace, "artifactId" | "decisionId">): string => `${artifactId} ${decisionId}`;

/** What is on files and replies, which goes together (batchKey). */
export const ON_FILES = "files";

/** What goes with one press of Send all: what she has on one paper, by its id, or on files and replies (the User, 2027-01-02: «у каждого paper свой send all должен быть»). */
export const batchKey = (place: CommentPlace): string => ("artifactId" in place ? place.artifactId : ON_FILES);

interface ChatOfComments {
  messages: readonly Pick<ChatMessage, "id" | "role" | "metadata">[];
  metadata: Record<string, unknown>;
}

function numbers(lines: readonly CommentedLine[], side: "old" | "new"): string {
  const all = lines.flatMap((line) => line[side] ?? []);
  const [first, last] = [Math.min(...all), Math.max(...all)];
  return first === last ? `line ${first}` : `lines ${first}-${last}`;
}

/** Which lines, as the User reads it: by the file as it is now, or by the
 *  one before the change when the change took them all out. */
export function commentWhere(lines: readonly CommentedLine[]): string {
  if (lines.every((line) => line.kind === "removed")) return `removed ${numbers(lines, "old")}`;
  return numbers(lines.filter((line) => line.kind !== "removed"), "new");
}

/** The place of a comment on these lines. */
export function fileCommentPlace(file: { path: string; displayPath: string; changeOf?: string }, lines: readonly CommentedLine[]): FileCommentPlace {
  let chars = 0;
  const kept = lines.slice(0, COMMENT_LINES_MAX).filter((line, index) => (chars += line.text.length + 1) <= COMMENT_LINES_MAX_CHARS || index === 0)
    .map((line) => line.text.length > COMMENT_LINES_MAX_CHARS ? { ...line, text: line.text.slice(0, COMMENT_LINES_MAX_CHARS) } : line);
  return { kind: "file", ...file, where: commentWhere(lines), lines: kept, ...(kept.length < lines.length ? { linesLeftOut: lines.length - kept.length } : {}) };
}

/** A place among others in a list: "chatExport.ts, lines 23-26", the words of
 *  an artifact or a reply in quotes, a picture by its file's name, or the
 *  question that was answered. */
export function commentPlaceLabel(place: CommentPlace): string {
  if (place.kind === "file") return `${fileBasename(place.displayPath)}, ${place.where}`;
  if (place.kind === "decision") return place.question;
  return place.picture?.filename ?? `“${placeWords(place)}”`;
}
const LABEL_WORDS_MAX = 80;

/** The words of a paper or a reply a comment is on, in one line of a list. */
export function placeWords({ passage: { quote } }: Pick<ArtifactCommentPlace, "passage">): string {
  const words = quote.replace(/\s+/g, " ");
  return words.length > LABEL_WORDS_MAX ? `${words.slice(0, LABEL_WORDS_MAX).trimEnd()}…` : words;
}

/** A place by itself: an artifact's words with its name before them. */
export function commentPlaceName(place: CommentPlace): string {
  return place.kind === "artifact" ? `${place.name}, ${commentPlaceLabel(place)}` : commentPlaceLabel(place);
}

/** The picture a comment is on, when it is on one. */
export const commentedPicture = (place: CommentPlace): CommentedPicture | undefined =>
  place.kind === "reply" || place.kind === "artifact" ? place.picture : undefined;

/** The pictures she attached to these comments, in their order: that of their message's. */
export const commentImages = (comments: readonly ChatComment[] | undefined): ChatImageAttachment[] => (comments ?? []).flatMap(({ images }) => images ?? []);

/** The lines with their numbers and, on a change, its signs. */
export function quotedLines({ lines, linesLeftOut }: Pick<FileCommentPlace, "lines" | "linesLeftOut">): string {
  const onChange = lines.some((line) => line.kind);
  const width = Math.max(...lines.map((line) => String(line.new ?? line.old ?? "").length));
  const sign = { added: "+", removed: "-", same: " " };
  return [
    ...lines.map((line) => `${onChange ? `${sign[line.kind ?? "same"]} ` : ""}${String(line.new ?? line.old ?? "").padStart(width)}  ${line.text}`),
    ...(linesLeftOut ? [`(${linesLeftOut} more ${linesLeftOut === 1 ? "line" : "lines"})`] : [])
  ].join("\n");
}

/** An artifact's words with a little of what stands around them, themselves
 *  between [[ and ]]: a word alone may stand in several places. */
export function quotedPassage({ passage: { from, to, quote, before, after } }: Pick<ArtifactCommentPlace, "passage">): string {
  const leftOut = to - from - quote.length;
  return `${before.length < from ? "…" : ""}${before}[[${quote}${leftOut > 0 ? `… (${leftOut} more characters)` : ""}]]${after}${after.length < PASSAGE_AROUND ? "" : "…"}`;
}

/** What a comment is on, in the words that stood there. */
export function commentQuote(place: CommentPlace): string {
  if (place.kind === "decision") {
    const { question, replaces, wording } = place;
    return [question, ...(replaces === undefined ? [] : [`Now: ${replaces}`]), ...(wording === undefined ? [] : [replaces === undefined ? wording : `New: ${wording || "(taken out)"}`])].join("\n\n");
  }
  if (place.kind === "file") return quotedLines(place);
  return place.kind === "reply" && place.picture ? place.picture.filename : quotedPassage(place);
}

/** What the words of a message say a comment is on, where its lines follow. */
function placeTitle(place: CommentPlace): string {
  if (place.kind === "decision") return `A decision in ${place.name}`;
  if (place.kind === "reply") return place.picture ? "A picture in a reply" : "A reply";
  return commentPlaceName(place);
}

/** The message that carries the comments, in words alone: for search, the
 *  chat as other members read it, and a program that does not draw them.
 *  What each is on stands in a code block: the chat reads no `@name`,
 *  command or file in one. */
export function commentsText(comments: readonly ChatComment[]): string {
  return comments.map((comment) => {
    const { place, images = [] } = comment;
    return [`${placeTitle(place)}:\n${inCodeBlock(commentQuote(place))}`, shownRequestText(comment), picturesWords(images)].filter(Boolean).join("\n");
  }).join("\n\n");
}

const picturesWords = (images: readonly ChatImageAttachment[]): string => (images.length > 0 ? `(pictures: ${images.map(({ filename }) => filename).join(", ")})` : "");

/** What the User said in a message of comments, without the lines: a chat list's last words. */
export function commentsWords({ metadata }: Pick<ChatMessage, "metadata">): string | undefined {
  return metadata?.comments?.map((comment) => shownRequestText(comment) || picturesWords(comment.images ?? [])).join(" ");
}

/** The member a comment goes to now: the one it was written for, or the main
 *  session once that one has left the chat. */
export function presentRecipient<T extends { id: string; roleConfigId?: string }>(members: readonly T[], to: string | undefined): T | undefined {
  return members.find((member) => member.id === to) ?? mainSessionMemberOf(members) ?? members[0];
}

/** The comments of a chat's batch that have not been sent, oldest first. */
export function waitingCommentsOf(metadata: Record<string, unknown> | undefined): readonly ChatComment[] {
  const waiting = metadata?.waitingComments;
  return Array.isArray(waiting) ? waiting as ChatComment[] : NONE;
}
const NONE: readonly never[] = [];

/** One comment under two texts, or two answers to one question: the later stands for both. */
const isSameComment = (one: ChatComment, other: ChatComment): boolean =>
  one.id === other.id || (isDecisionComment(one) && isDecisionComment(other) && decisionKey(one.place) === decisionKey(other.place));

/** Of each comment, and of each question, the last one. */
export const lastOfEach = (...lists: readonly (readonly ChatComment[])[]): ChatComment[] =>
  [...new Map(lists.flat().map((comment) => [isDecisionComment(comment) ? decisionKey(comment.place) : comment.id, comment])).values()];

/** What she sends, with what a message it takes the place of carried: her last word on each. An answer she took back to what its member knows is none. */
export function withUnread(batch: readonly ChatComment[], unread: readonly ChatComment[]): ChatComment[] {
  const last = lastOfEach(unread);
  const now = batch.map((comment): ChatComment => {
    const carried = last.find((item) => isSameComment(item, comment));
    if (!carried || !isDecisionComment(carried) || !isDecisionComment(comment)) return comment;
    // Its member never read the answer that waited.
    const { before: _unread, ...place } = comment.place;
    const known = carried.place.before;
    return { ...comment, place: { ...place, ...(known === undefined ? {} : { before: known }) } };
  });
  return lastOfEach(unread, now).filter((comment) => !(isDecisionComment(comment) && comment.place.before === comment.text));
}

/** The batch with a comment put in, in its old place when it was there. */
export function withWaitingComment(waiting: readonly ChatComment[], comment: ChatComment): ChatComment[] {
  return waiting.some((item) => isSameComment(item, comment)) ? waiting.map((item) => (isSameComment(item, comment) ? comment : item)) : [...waiting, comment];
}

/** The batch once these have gone out. */
export function withoutSentComments(waiting: readonly ChatComment[], sent: readonly ChatComment[]): ChatComment[] {
  return waiting.filter((item) => !sent.some((comment) => isSameComment(item, comment)));
}

/** Two copies' marks of one reply: a comment once done stays done. */
export function mergeCommentsDone(left: readonly string[] | undefined, right: readonly string[] | undefined): string[] | undefined {
  return left?.length || right?.length ? [...new Set([...left ?? [], ...right ?? []])] : undefined;
}

/** What went out with the User's messages, oldest first; none of a message
 *  the server refused, which says so itself, and no yes to a change of locked
 *  text that it could not make: the chat says why, and the paper asks still. */
const sentWith = (messages: ChatOfComments["messages"]): SentComment[] =>
  messages.flatMap((message) => {
    const { comments = [], lockedChanges = {} } = message.metadata ?? {};
    const isTaken = ({ id }: ChatComment): boolean => !("problem" in (lockedChanges[id] ?? {}));
    return message.role !== "user" || messageDelivery(message)?.state === "refused" ? [] : comments.filter(isTaken).map((comment) => ({ ...comment, messageId: message.id }));
  });

/** The sent comments nobody has taken off, oldest first: those of members
 *  still in the chat, as nobody else would. An answer is no work to be done. */
export function openComments(messages: ChatOfComments["messages"], members: Members): SentComment[] {
  const done = new Set(messages.flatMap((message) => message.metadata?.commentsDone ?? []));
  const present = new Set(members.map(({ id }) => id));
  return sentWith(messages).filter((comment) => !isDecisionComment(comment) && !done.has(comment.id) && present.has(comment.to));
}

/** The papers whose questions a message answers. */
export const papersAnsweredIn = ({ metadata }: Pick<ChatMessage, "metadata">): string[] => [...new Set((metadata?.comments ?? []).filter(isDecisionComment).map(({ place }) => place.artifactId))];

/** Of her answers, those no message of hers carries to her server yet: until it is there, the papers call them unsent. */
export function leftToSend<T extends ChatComment>(answers: readonly T[], messages: ChatOfComments["messages"]): T[] {
  const going = new Map(messages.filter((message) => messageDelivery(message)?.state === "unsent").flatMap(({ metadata }) => metadata?.comments ?? []).filter(isDecisionComment).map(({ place, text }) => [decisionKey(place), text]));
  return answers.filter((answer) => !isDecisionComment(answer) || going.get(decisionKey(answer.place)) !== answer.text);
}

/** These without the answers to questions that one of `messages` answers later: said after it, an old one would take its place. */
export function withoutOldAnswers<T extends ChatComment>(comments: readonly T[], messages: ChatOfComments["messages"]): T[] {
  const answers = sentWith(messages).filter(isDecisionComment);
  return comments.filter((comment) => !isDecisionComment(comment) || !answers.some((later) => later.createdAt > comment.createdAt && decisionKey(later.place) === decisionKey(comment.place)));
}

/** The User's last answer to each question, as her messages hold it. */
export function sentAnswers(messages: ChatOfComments["messages"]): DecisionComment<SentComment>[] {
  return [...new Map(sentWith(messages).filter(isDecisionComment).map((answer) => [decisionKey(answer.place), answer])).values()];
}

/** The chat's record of both, as every save writes it into its metadata
 *  (ConversationMetadata.sentComments): the window has only a page of the
 *  messages. */
export function sentCommentsOf(messages: ChatOfComments["messages"], members: Members): SentComment[] {
  return [...openComments(messages, members).slice(-SENT_COMMENTS_MAX), ...sentAnswers(messages).slice(-SENT_COMMENTS_MAX)];
}

export function recordSentComments(conversation: ChatOfComments): void {
  const open = sentCommentsOf(conversation.messages, (conversation.metadata.participants ?? []) as Members);
  if (open.length > 0) conversation.metadata.sentComments = open;
  else delete conversation.metadata.sentComments;
}
