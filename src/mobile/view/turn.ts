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

/** What a member did in a turn, in the order it came: of one that runs with the words written so far, of one that ended without its answer (answerOf). */
export const piecesOf = (row: Row): TurnPiece[] => {
  const posts = row.interimPosts ?? [];
  if (row.status !== "pending") return [...row.workedOrder?.flatMap(pieceOf("", posts)) ?? unordered(row), ...posts.flatMap(postOf)];
  const written = writtenIn(row);
  // Counted for another text, the places of the pieces would cut words in half.
  return row.activityOrder?.len === written.length
    ? row.activityOrder.pieces.flatMap(pieceOf(written, posts))
    : [...unordered(row), ...posts.flatMap(postOf), ...wordsOf("text 0", written)];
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
const unordered = ({ activity = [], activityMore = 0, activityLiveSummary, status }: Row): TurnPiece[] => {
  const steps = activity.filter((step) => !step.notice);
  const run = status === "pending" ? runningOf(steps, activityLiveSummary) : { rows: steps };
  return [
    ...(steps.length > 0 ? [{ key: "steps", is: "steps" as const, label: countOf(steps.length + activityMore), earlier: activityMore, ...run }] : []),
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

export const stateOf = (row: Row): TurnState => {
  if (row.compacting) return { is: "said", words: "Compacting…" };
  // Where its machine stands before the first step.
  if (row.liveStatus && row.content && !row.activity?.length && !SAYS_NOTHING.test(row.content)) return { is: "said", words: row.content };
  // A warning or a post in between is no work yet.
  const isAtWork = writtenIn(row) !== "" || row.activity?.some((step) => !step.notice);
  return { is: isAtWork ? "working" : "thinking", since: row.startedAt ?? row.createdAt };
};
