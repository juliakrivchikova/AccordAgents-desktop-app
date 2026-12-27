import { stripChatControlBlocks } from "../../shared/chatControlBlocks";
import type { PhoneLivePiece, PhoneWorkedPiece } from "../../shared/liveReplyOrder";
import type { PhoneActivityRow } from "../../shared/sessionsActivity";
import type { Attachment } from "../protocol/timeline";
import type { Row } from "./rows";

/** One piece of what a member did and wrote in a turn. Its key stays the same while the turn grows. */
export type TurnPiece = { key: string } & (
  /** `fileIds`: what came with these words. */
  | { is: "words"; text: string; fileIds?: readonly string[] }
  /** Steps with no words between them. `earlier`: how many more there were before `rows`. `current`: the one it is at. */
  | { is: "steps"; label: string; rows: readonly PhoneActivityRow[]; earlier: number; current?: PhoneActivityRow }
  /** Something about the run itself: a warning, a retry. */
  | { is: "notice"; row: PhoneActivityRow }
  | { is: "card"; cardId: string }
  | { is: "omitted"; texts: number }
);

/** The words of an answer being written, as the server counted them for `activityOrder`. */
export const writtenIn = (row: Row): string => row.liveStatus ? "" : row.content.replace(/\r\n/g, "\n");

/** What a member did and wrote in a turn, in the order it came; of one that has ended its answer is the last. `last`: the pieces it was drawn in before. */
export const piecesOf = (row: Row, last: readonly TurnPiece[] = []): TurnPiece[] => {
  const { interimPosts: posts = [], activityOrder: order } = row;
  if (row.status !== "pending") {
    const answer = answerOf(row);
    return keyedAs(last, [
      ...row.workedOrder?.flatMap(pieceOf("", posts)) ?? unordered(row), ...posts.flatMap(postOf), ...(answer ? [{ key: "answer", is: "words" as const, text: answer }] : [])
    ]);
  }
  const written = writtenIn(row);
  // Counted for another text, the places of the pieces would cut words in half.
  if (!order?.pieces.length || order.len !== written.length) return [...unordered(row), ...posts.flatMap(postOf), ...wordsOf("text 0", written)];
  // The page can know a post that came after the order was made.
  const placed = posts.map(({ id }) => order.pieces.some((piece) => "post" in piece && piece.post === id)).lastIndexOf(true);
  return [...order.pieces.flatMap(pieceOf(written, posts)), ...posts.slice(placed + 1).flatMap(postOf)];
};

/** Words of a turn that has ended keep the key they were written under, the last ones as its answer: what she unwrapped or moved in them stays so. */
const keyedAs = (last: readonly TurnPiece[], ended: readonly TurnPiece[]): TurnPiece[] => {
  let written = last.filter(({ key }) => key.startsWith("text "));
  return ended.map((piece) => {
    const at = piece.is === "words" ? written.findIndex((words) => words.is === "words" && piece.text.trim().startsWith(words.text.trim())) : -1;
    const words = written[at];
    if (!words) return piece;
    written = written.slice(at + 1);
    return { ...piece, key: words.key };
  });
};

/** All that was written in a turn that has ended, by the words it had while it ran: the server keeps the last of them as its answer. */
export const endedWith = (written: string, answer: string): string => {
  // Of a long text the server sends the end alone while it is written: that can begin in the middle of the answer.
  if (answer.includes(written.trim())) return answer;
  const starts = [0, ...[...written.matchAll(/\n/g)].map(({ index }) => index + 1)];
  const at = starts.find((start) => answer.startsWith(written.slice(start).trimEnd()) && written.slice(start).trim());
  return at === undefined ? [written, answer].filter(Boolean).join("\n\n") : written.slice(0, at) + answer;
};

/** What a turn came to. A message of nothing but its question says so: the question itself is a card. */
export const answerOf = ({ content }: Row): string => stripChatControlBlocks(content) || (/^\s*user choice\s*:/im.test(content) ? "Asked you a question." : "");

/** The files that came with no post of the turn. */
export const filesOf = ({ attachments = [], interimPosts = [] }: Row): Attachment[] =>
  attachments.filter(({ id }) => !interimPosts.some(({ attachmentIds }) => attachmentIds?.includes(id)));

type Posts = NonNullable<Row["interimPosts"]>;

const pieceOf = (written: string, posts: Posts) => (piece: PhoneLivePiece | PhoneWorkedPiece, index: number): TurnPiece[] => {
  if ("text" in piece) return wordsOf(`text ${piece.text[0]}`, written.slice(...piece.text));
  if ("words" in piece) return wordsOf(`words ${index}`, piece.words);
  if ("post" in piece) return posts.filter((post) => post.id === piece.post).flatMap(postOf);
  if ("notice" in piece) return [{ key: `notice ${piece.key}`, is: "notice", row: piece.notice }];
  if ("card" in piece) return [{ key: `card ${piece.card}`, is: "card", cardId: piece.card }];
  if ("earlier" in piece) return [{ key: `omitted ${index}`, is: "omitted", texts: piece.earlier }];
  const label = "label" in piece && piece.label ? piece.label : countOf(piece.steps);
  const run = "live" in piece && piece.live ? runningOf(piece.rows, piece.summary) : { rows: piece.rows };
  return [{ key: `steps ${piece.key}`, is: "steps", label, earlier: piece.more ?? 0, ...run }];
};

/** From an older server, or in a chat that shows no steps once a turn has ended. */
const unordered = ({ activity = [], activityMore = 0, activitySteps = activity.length + activityMore, activityLiveSummary, status }: Row): TurnPiece[] => {
  const steps = activity.filter((step) => !step.notice);
  // One row can stand for several steps.
  const count = activitySteps - (activity.length - steps.length);
  const run = status === "pending" ? runningOf(steps, activityLiveSummary) : { rows: steps };
  return [
    ...(steps.length > 0 ? [{ key: "steps", is: "steps" as const, label: countOf(count), earlier: activityMore, ...run }] : []),
    ...activity.filter((step) => step.notice).map((row, index) => ({ key: `notice ${index}`, is: "notice" as const, row }))
  ];
};

/** Steps the server folded into one are named by the newest of them; among the others it is `summary`, what they came to so far. */
const runningOf = (rows: readonly PhoneActivityRow[], summary: string | undefined): Pick<Extract<TurnPiece, { is: "steps" }>, "rows" | "current"> => {
  const current = rows.at(-1);
  return { current, rows: current?.folded && summary ? [...rows.slice(0, -1), { ...current, kind: "status", text: summary }] : rows };
};

const wordsOf = (key: string, written: string): TurnPiece[] => {
  const text = stripChatControlBlocks(written);
  return text.trim() ? [{ key, is: "words", text }] : [];
};

const postOf = ({ id, content, attachmentIds: fileIds }: Posts[number]): TurnPiece[] => {
  const key = `post ${id}`;
  return fileIds?.length ? [{ key, is: "words", text: stripChatControlBlocks(content), fileIds }] : wordsOf(key, content);
};

const countOf = (steps: number): string => steps === 1 ? "1 step" : `${steps} steps`;

/** How a running turn stands, as far as its row says. `since`: a clock runs beside it. */
export type TurnState = { is: "said"; words: string } | { is: "thinking" | "working"; since: string };

/** "@drew is running...", "Thinking": they say no more than that it runs. */
const SAYS_NOTHING = /^(thinking|running)\b|\bis running\.\.\.$/i;

/** It has written something or taken a step. A warning or a post in between is no work yet. */
export const isAtWork = (row: Row): boolean => writtenIn(row).trim() !== "" || (row.activity?.some((step) => !step.notice) ?? false);

export const stateOf = (row: Row): TurnState => {
  if (row.compacting) return { is: "said", words: "Compacting…" };
  // Where its machine stands before the first step.
  if (row.liveStatus && row.content && !row.activity?.length && !SAYS_NOTHING.test(row.content)) return { is: "said", words: row.content };
  return { is: isAtWork(row) ? "working" : "thinking", since: row.startedAt ?? row.createdAt };
};
