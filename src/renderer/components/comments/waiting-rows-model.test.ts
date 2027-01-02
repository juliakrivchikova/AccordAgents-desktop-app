import assert from "node:assert/strict";
import test from "node:test";

import { awaitingPapers, type AwaitingPaper, type ChatAwaitingItem } from "../../../shared/awaitingItems";
import type { TaskPaper } from "../../../shared/taskPapers";
import type { ArtifactSummary, ChatComment, Conversation, SentComment } from "../../../shared/types";
import { taskWaits } from "../tasks/task-cards-data";
import { waitingRows } from "./waiting-rows-model";

const at = (minute: number): string => `2026-12-31T10:${String(minute).padStart(2, "0")}:00.000Z`;
const plan: AwaitingPaper = { artifactId: "plan", name: "Plan", taskId: "t", questions: ["day", "place", "topic"].map((decisionId) => ({ decisionId, askedAt: at(5) })) };
const answer = (decisionId: string, minute = 6): ChatComment =>
  ({ id: decisionId, to: "main", text: "Yes", createdAt: at(minute), place: { kind: "decision", artifactId: "plan", name: "Plan", version: 1, decisionId, question: "?" } });
const words = { id: "words", to: "main", text: "Why?", createdAt: at(6), place: { kind: "artifact", artifactId: "plan", name: "Plan", version: 1 } } as ChatComment;
const onFile = { ...words, id: "file", place: { kind: "file", path: "/a.ts", displayPath: "a.ts", lines: [] } } as unknown as ChatComment;
const onReply = { ...words, id: "reply", place: { kind: "reply", messageId: "r" } } as unknown as ChatComment;
const sent = (comment: ChatComment): SentComment => ({ ...comment, messageId: "m" }) as SentComment;

/** Each line in short: what it is about, how much of what it asks is answered, what else is not sent. */
const shown = (asked: AwaitingPaper[], waiting: ChatComment[], gone: SentComment[] = [], papers?: Parameters<typeof waitingRows>[3]): string[] =>
  waitingRows(asked, waiting, gone, papers).map(({ paper, open, answered, comments, answers }) => `${paper?.name ?? "files"}: ${answered} of ${open}, ${comments} + ${answers}`);

test("a paper that asks is one line, with her answers and comments that are not sent; those on files and replies come last", () => {
  assert.deepEqual(shown([plan], []), ["Plan: 0 of 3, 0 + 0"]);
  assert.deepEqual(shown([plan], [onFile, onReply, answer("day"), words]), ["Plan: 1 of 3, 1 + 0", "files: 0 of 0, 2 + 0"]);
  assert.deepEqual(shown([], [words, answer("old")]), ["Plan: 0 of 0, 1 + 1"], "an answer that changes a decision answers no question");
  assert.deepEqual(shown([], [answer("day")], [], new Map([["plan", { name: "Plan, new name", openDecisionIds: ["day", "place"] }]])), ["Plan, new name: 1 of 2, 0 + 0"], "asked by no task");
  assert.deepEqual(shown([], [answer("made")], [], new Map([["plan", { name: "Plan", openDecisionIds: ["day", "place"] }]])), ["Plan: 0 of 2, 0 + 1"], "a made decision changed answers none of the open ones");
});

test("the lines of two papers keep their places, whatever she writes next and whichever is read first: each has a button of its own", () => {
  const onNotes = { ...words, id: "notes", place: { kind: "artifact", artifactId: "notes", name: "Notes", version: 1 } } as ChatComment;
  const both: Parameters<typeof waitingRows>[3] = new Map([["notes", { name: "Notes", createdAt: at(2) }], ["plan", { name: "Plan", createdAt: at(1) }]]);
  for (const waiting of [[answer("day"), onNotes], [onNotes, answer("day")], [onNotes, words, answer("day")]]) {
    assert.deepEqual(waitingRows([], waiting, [], both).map(({ key }) => key), ["plan", "notes"]);
  }
});

test("a paper that keeps her answers counts every one that is not sent, a changed decision and one it has not read yet too", () => {
  const keeps = (openDecisionIds: string[], unsentAnswers: number): Parameters<typeof waitingRows>[3] => new Map([["plan", { name: "Plan", openDecisionIds, paper: { status: "draft", signable: false, unsentAnswers } }]]);
  assert.deepEqual(shown([], [answer("day"), words], [], keeps(["day", "place"], 1)), ["Plan: 1 of 2, 1 + 0"]);
  assert.deepEqual(shown([], [answer("made")], [], keeps([], 1)), ["Plan: 1 of 1, 0 + 0"]);
  assert.deepEqual(shown([plan], [answer("day")], [], keeps(["day", "place", "topic"], 2)), ["Plan: 2 of 3, 0 + 0"]);
  assert.deepEqual(shown([], [words], [], new Map([["plan", { ...keeps([], 1)!.get("plan")!, archivedAt: at(7) }]])), ["Plan: 0 of 0, 1 + 0"], "an archived paper sends no answer");
  const [read] = waitingRows([], [answer("day")], [], keeps(["topic"], 2), new Map([["plan", ["place", "topic"]]]));
  assert.deepEqual([read!.answered, read!.open], [1, 3], "once it has read the paper, a summary from before says nothing of them");
});

test("a task waits for her over what its cards ask, not over a paper of it she wrote on", () => {
  const now = new Map([["plan", { paper: { status: "draft", signable: false, unsentAnswers: 1 } } as ArtifactSummary]]);
  assert.deepEqual(taskWaits([], { metadata: { waitingComments: [words] } as unknown as Conversation["metadata"] }, [{ artifactId: "plan", name: "Plan" } as TaskPaper], now), { papers: [], cards: [] });
});

test("a paper on two tasks of the chat asks each question once", () => {
  const asks = (taskId: string, decisionId: string) => ({ kind: "approval", id: taskId + decisionId, askedAt: at(5), approval: { request: { kind: "userQuestion", blocksTask: { taskId, title: "T", participantId: "p", handle: "nora", paper: { artifactId: "plan", name: "Plan", decisionId } } } } }) as unknown as ChatAwaitingItem;
  const { papers, cards } = awaitingPapers([asks("a", "day"), asks("b", "day"), asks("a", "place"), asks("b", "place")]);
  assert.deepEqual([shown(papers, []), cards], [["Plan: 0 of 2, 0 + 0"], []]);
});

test("what she sent no longer waits, though its card is still there; asked again after that, it does", () => {
  const all = ["day", "place", "topic"].map((id) => sent(answer(id)));
  assert.deepEqual(shown([plan], [], all.slice(1)), ["Plan: 0 of 1, 0 + 0"]);
  assert.deepEqual(shown([plan], [], all), []);
  assert.deepEqual(shown([plan], [], all.map((comment) => ({ ...comment, createdAt: at(4) }))), ["Plan: 0 of 3, 0 + 0"]);
});
