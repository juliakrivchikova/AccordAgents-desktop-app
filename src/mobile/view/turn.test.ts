import assert from "node:assert/strict";
import test from "node:test";
import { readEvent } from "../protocol/timeline";
import type { Row } from "./rows";
import { answerOf, filesOf, piecesOf, stateOf, type TurnPiece } from "./turn";

const rowOf = (fields: object): Row => {
  const row = readEvent({ id: "reply", role: "participant", participantLabel: "@drew", status: "pending", createdAt: "2026-12-25T10:00:00.000Z", content: "", ...fields });
  assert.ok(row);
  return row;
};
const step = (text: string, more: object = {}): object => ({ kind: "read", text, ...more });

/** What each piece says, one word for its kind. */
const said = (pieces: TurnPiece[]): string[] => pieces.map((piece) => {
  switch (piece.is) {
    case "words": return `words ${piece.text.trim()}`;
    case "steps": return `steps ${piece.label}: ${piece.rows.map(({ text }) => text).join(", ")}${piece.current ? `; at ${piece.current.text}` : ""}`;
    case "notice": return `notice ${piece.row.text}`;
    case "card": return `card ${piece.cardId}`;
    case "omitted": return `omitted ${piece.texts}`;
  }
});

const question = "User choice:\nQ: Which?\nO1: A\nO2: B";
const content = "Before.\n\nAfter.";
const posts = [{ id: "p1", content: "A post", createdAt: "2026-12-25T10:00:01.000Z" }];
const activity = [step("one"), step("Retrying", { notice: true }), step("two")];

test("what a member did in a turn, in the order it came", () => {
  const order = (len: number, pieces: object[]): object => ({ activityOrder: { len, pieces } });
  const cases: [string, object, string[]][] = [
    ["words, steps, a post, a card and the step it is at", {
      content, interimPosts: posts,
      ...order(content.length, [{ text: [0, 9] }, { steps: 2, key: 0, rows: [step("one"), step("two")] }, { post: "p1" }, { card: "c1" }, { text: [9, 15] }, { steps: 1, key: 2, rows: [step("three")], live: true }])
    }, ["words Before.", "steps 2 steps: one, two", "words A post", "card c1", "words After.", "steps 1 step: three; at three"]],
    ["folded steps: the newest names the line, what they came to stands in the list", {
      content: "@drew is running...",
      ...order(0, [{ steps: 4, key: 0, rows: [step("one"), step("c.ts", { folded: true })], live: true, summary: "Read 3 files" }])
    }, ["steps 4 steps: one, Read 3 files; at c.ts"]],
    ["an order counted for other words is not used", { content, activity, interimPosts: posts, ...order(3, [{ text: [0, 3] }]) },
      ["steps 2 steps: one, two; at two", "notice Retrying", "words A post", "words Before.\n\nAfter."]],
    ["a stand-in for words is no word", { content: "@drew is running...", activity: [step("one")] }, ["steps 1 step: one; at one"]],
    ["a question to her is on its card", { content: `Look.\n\n${question}` }, ["words Look."]],
    ["ended: its work, then its posts, without its answer", {
      content, status: "done", interimPosts: posts,
      workedOrder: [{ earlier: 2 }, { words: "First." }, { steps: 9, key: 0, label: "Read 9 files", rows: [] }]
    }, ["omitted 2", "words First.", "steps Read 9 files: ", "words A post"]],
    ["ended, from a server without the order", { content, status: "done", activity, activityMore: 3 }, ["steps 5 steps: one, two", "notice Retrying"]]
  ];
  for (const [name, fields, expected] of cases) assert.deepEqual(said(piecesOf(rowOf(fields))), expected, name);
});

test("a finished message that was only its question says that it asked", () => {
  assert.equal(answerOf(rowOf({ status: "done", content: question })), "Asked you a question.");
  assert.equal(answerOf(rowOf({ status: "done", content })), content);
});

test("a file of a post stands with the post, not with the answer", () => {
  const attachments = [{ id: "a", filename: "a.png" }, { id: "b", filename: "b.png" }];
  assert.deepEqual(filesOf(rowOf({ content, attachments, interimPosts: [{ ...posts[0], attachmentIds: ["a"] }] })).map(({ id }) => id), ["b"]);
});

test("a running turn thinks until it writes or takes a step", () => {
  const state = (fields: object): string => {
    const turn = stateOf(rowOf(fields));
    return turn.is === "said" ? turn.words : turn.is;
  };
  assert.equal(state({ content: "@drew is running..." }), "thinking");
  assert.equal(state({ content: "@drew is running...", activity: [step("Retrying", { notice: true })], interimPosts: posts }), "thinking");
  assert.equal(state({ content: "@drew is running...", activity: [step("one")] }), "working");
  assert.equal(state({ content: "A word" }), "working");
  assert.equal(state({ content: "Preparing the workspace", liveStatus: true }), "Preparing the workspace");
});
