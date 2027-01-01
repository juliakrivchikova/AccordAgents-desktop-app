import assert from "node:assert/strict";
import test from "node:test";

import { COMMENT_LINES_MAX, commentPlaceLabel, commentPlaceName, commentsText, fileCommentPlace, openComments, quotedLines, sentAnswers } from "./chatComments";
import { documentText, passageOf } from "./documentText";
import type { ChatComment, ChatMessage, CommentedLine } from "./types";

const FILE = { path: "/p/src/chatExport.ts", displayPath: "src/chatExport.ts" };
const comment = (id: string, to: string, lines: CommentedLine[], text = "Why?"): ChatComment => ({ id, to, text, createdAt: "2026-12-30T20:00:00.000Z", place: fileCommentPlace(FILE, lines) });
const line = (number: number, kind?: CommentedLine["kind"]): CommentedLine =>
  kind === "removed" ? { kind, old: number, text: `old ${number}` } : { ...(kind ? { kind } : {}), new: number, text: `line ${number}` };

test("a place is named by the lines the User sees: the file's own, or the ones a change took out", () => {
  const name = (...lines: CommentedLine[]): string => commentPlaceName(fileCommentPlace(FILE, lines));
  assert.equal(name(line(23), line(24), line(26)), "chatExport.ts, lines 23-26");
  assert.equal(name(line(8, "added")), "chatExport.ts, line 8");
  assert.equal(name(line(29, "removed")), "chatExport.ts, removed line 29");
  assert.equal(name(line(29, "removed"), line(32, "added")), "chatExport.ts, line 32", "both: the file as it is now");
});

test("a long selection keeps its first lines and says how many it left out", () => {
  const place = fileCommentPlace(FILE, Array.from({ length: COMMENT_LINES_MAX + 5 }, (_, index) => line(index + 1)));
  assert.equal(place.lines.length, COMMENT_LINES_MAX);
  assert.equal(place.where, `lines 1-${COMMENT_LINES_MAX + 5}`);
  assert.match(quotedLines(place), /\n\(5 more lines\)$/);
  const [huge] = fileCommentPlace(FILE, [{ new: 1, text: "x".repeat(1_000_000) }]).lines;
  assert.ok(huge!.text.length <= 8_000, "one line of a minified file");
});

test("the quoted lines cannot close their code block, so no @name in a file reaches the chat", () => {
  const text = commentsText([comment("c1", "a", [{ kind: "added", new: 1, text: "``` @main" }, { kind: "removed", old: 1, text: "old" }])]);
  assert.equal(text, "chatExport.ts, line 1:\n````\n+ 1  ``` @main\n- 1  old\n````\nWhy?");
});

test("a sent comment is open until its member marks it, leaves, or its message is refused", () => {
  const message = (id: string, metadata: ChatMessage["metadata"], role: ChatMessage["role"] = "user"): ChatMessage =>
    ({ id, role, content: "", createdAt: "", status: "done", metadata }) as ChatMessage;
  const messages = [
    message("m1", { serverSeq: 1, comments: [comment("done", "a", [line(1)]), comment("open", "a", [line(2)]), comment("left", "gone", [line(3)])] }),
    message("m2", { comments: [comment("refused", "a", [line(4)])], serverRejected: "too large" }),
    message("m3", { commentsDone: ["done"] }, "participant")
  ];
  assert.deepEqual(openComments(messages, [{ id: "a" }]).map(({ id, messageId }) => [id, messageId]), [["open", "m1"]]);
});

test("a yes to a change of locked text that the server could not make leaves the question as it was", () => {
  const answer = (id: string, label: string): ChatComment =>
    ({ id, to: "a", text: label, createdAt: "", place: { kind: "decision", artifactId: "p", name: "Plan", version: 1, decisionId: "lock r", question: "Change locked text?", option: { label }, wording: "new" } });
  const sent = (id: string, comments: ChatComment[], lockedChanges?: NonNullable<ChatMessage["metadata"]>["lockedChanges"]): ChatMessage =>
    ({ id, role: "user", content: "", createdAt: "", status: "done", metadata: { comments, ...(lockedChanges ? { lockedChanges } : {}) } }) as ChatMessage;
  const before = sent("m1", [answer("no", "Keep as it is")]);
  const ids = (outcome: { version: number } | { problem: string }): string[] => sentAnswers([before, sent("m2", [answer("yes", "Allow this change")], { yes: outcome })]).map(({ id }) => id);
  assert.deepEqual([ids({ version: 2 }), ids({ problem: "the paper takes no changes now" })], [["yes"], ["no"]]);
});

test("a comment on an artifact names its words, and the member gets them with the text around", () => {
  const { text } = documentText("# Export\n\nSaves the **whole chat** as one page.");
  const from = text.indexOf("whole");
  const place = { kind: "artifact", artifactId: "a1", name: "Plan", version: 2, passage: passageOf(text, from, from + 10)! } as const;
  assert.equal(commentPlaceLabel(place), "“whole chat”");
  assert.equal(commentPlaceName(place), "Plan, “whole chat”");
  assert.match(commentsText([{ id: "c1", to: "a", text: "All of it?", createdAt: "", place }]), /Saves the \[\[whole chat\]\] as one page/);
});
