// A running reply in the order it was made (the User, 2026-11-28), as the
// computer draws it and as the phone gets it from the server.
import assert from "node:assert/strict";
import test from "node:test";

import { PHONE_LIVE_HEAD_KEPT, PHONE_LIVE_PIECES_MAX, PHONE_LIVE_ROWS_MAX, chatLiveReplyPieces, finishedTurnBlocks, phoneLiveOrder, phoneWorkedOrder, type PhoneLivePiece } from "./liveReplyOrder";
import { chatProcessingTranscriptView } from "./processingTranscript";
import type { ChatAgentActivityEvent, ChatInterimPost } from "./types";

let sequence = 0;
const step = (detail: string, at: number, kind: ChatAgentActivityEvent["kind"] = "command"): ChatAgentActivityEvent =>
  ({ id: `e${++sequence}`, sequence, kind, label: kind === "command" ? "Running command" : "Reading file", detail, createdAt: "2026-11-28T10:00:00.000Z", afterContentLength: at });
const notice = (label: string, at: number): ChatAgentActivityEvent =>
  ({ id: `e${++sequence}`, sequence, kind: "status", label, createdAt: "2026-11-28T10:00:00.000Z", afterContentLength: at });

const FIRST = "I ran the tests.";
const TEXT = `${FIRST}\n\nThe file is fine.`;

test("step, words, step, words, step: each run where it was made, the newest one live", () => {
  const events = [step("npm test", 0), step("src/a.ts", FIRST.length, "tool"), step("npm run build", TEXT.length)];
  const pieces = chatLiveReplyPieces(TEXT, events, []);
  assert.deepEqual(pieces.map((piece) => piece.kind === "steps" ? `steps:${piece.events.map((event) => event.detail).join(",")}${piece.live ? ":live" : ""}`
    : piece.kind === "text" ? `text:${piece.from}-${piece.to}` : piece.kind), ["steps:npm test", "text:0-16", "steps:src/a.ts", "text:16-35", "steps:npm run build:live"]);
  assert.equal(TEXT.slice(16, 35), "\n\nThe file is fine.");

  // Words after the newest step: the member is writing; no run is live.
  assert.equal(chatLiveReplyPieces(`${TEXT}\n\nDone.`, events, []).some((piece) => piece.kind === "steps" && piece.live), false);
  // Nor when the step was made in the middle of a sentence it finished after.
  assert.equal(chatLiveReplyPieces("I'll read it and check.", [step("a.ts", 12, "tool")], []).some((piece) => piece.kind === "steps" && piece.live), false);
  // Whitespace after it is not words.
  assert.equal(chatLiveReplyPieces(`${TEXT}\n\n`, events, []).at(-1)?.kind === "steps", true);
  // A run holds the events as they came, not copies placed at the end of
  // their sentence: an unchanged run is not drawn again on a streamed word.
  const mid = step("a.ts", 5, "tool");
  const placed = chatLiveReplyPieces("I'll read it and check.", [mid], []);
  assert.equal(placed.find((piece) => piece.kind === "steps")?.kind === "steps" && (placed.find((piece) => piece.kind === "steps") as { events: unknown[] }).events[0], mid);
});

test("a step made inside a code block is placed after the block: the block is never cut in two", () => {
  const code = "Here:\n\n```ts\nconst a = 1;\nconst b = 2;\n```";
  const content = `${code}\nDone.`;
  const inside = step("npm test", "Here:\n\n```ts\nconst a = 1;\n".length);
  const pieces = chatLiveReplyPieces(content, [inside], []);
  assert.deepEqual(pieces.map((piece) => piece.kind === "text" ? `text:${piece.text}` : piece.kind), [`text:${code}`, "steps", "text:\nDone."]);
  // Still open at the end of the text: the step goes after it (not live:
  // words came after it); made at the end, it is the live line.
  const open = chatLiveReplyPieces("```sh\nnpm test\n", [step("npm test", 6)], []);
  assert.deepEqual(open.map((piece) => piece.kind === "steps" ? `steps${piece.live ? ":live" : ""}` : `${piece.kind}:${piece.kind === "text" ? piece.text : ""}`),
    ["text:```sh\nnpm test\n", "steps"]);
  assert.equal(chatLiveReplyPieces("```sh\nnpm test\n", [step("npm test", 15)], []).some((piece) => piece.kind === "steps" && piece.live), true);
  // A fence of another kind or shorter does not close it.
  const tilde = "~~~~\na\n```\nb\n~~~~\nDone.";
  assert.equal((chatLiveReplyPieces(tilde, [step("x", 7)], [])[0] as { text: string }).text, "~~~~\na\n```\nb\n~~~~");
});

test("the phone gets the same pieces: words as where they sit in its text, runs as their rows, notices as rows, posts by id", () => {
  const events = [step("npm test", 0), notice("@main has produced no provider output for 5 minutes.", 0), step("npm run lint", 0), step("npm run build", FIRST.length)];
  const post: ChatInterimPost = { id: "p1", content: "Tests started.", createdAt: "2026-11-28T10:00:01.000Z", afterContentLength: FIRST.length, afterActivitySequence: events[3]!.sequence };
  const order = phoneLiveOrder(FIRST, events, [post])!;
  assert.equal(order.len, FIRST.length);
  assert.deepEqual(order.pieces, [
    { steps: 1, key: events[0]!.sequence, rows: [{ kind: "shell", text: "npm test" }], at: "2026-11-28T10:00:00.000Z" },
    { notice: { kind: "status", text: "@main has produced no provider output for 5 minutes.", notice: true }, key: events[1]!.sequence, at: "2026-11-28T10:00:00.000Z" },
    { steps: 1, key: events[2]!.sequence, rows: [{ kind: "shell", text: "npm run lint" }], at: "2026-11-28T10:00:00.000Z" },
    { text: [0, FIRST.length] },
    { steps: 1, key: events[3]!.sequence, rows: [{ kind: "shell", text: "npm run build" }], at: "2026-11-28T10:00:00.000Z", live: true },
    { post: "p1" }
  ] satisfies PhoneLivePiece[]);
  assert.equal(phoneLiveOrder("", [notice("stalled", 0)], []), undefined, "nothing to place: the phone draws the reply as before");

  // A Claude Code member's run folds as its CLI folds it; the live one says
  // what it came to so far beside its current step.
  const claude = phoneLiveOrder("", [step("npm test", 0), step("npm run lint", 0)], [], { claude: true })!;
  assert.deepEqual(claude.pieces, [{ steps: 2, key: sequence - 1, rows: [{ kind: "shell", text: "npm run lint", folded: true }], at: "2026-11-28T10:00:00.000Z", live: true, summary: "Ran 2 shell commands" }]);
});

test("the newest part of a long reply: what was made before it comes first, the offsets are in the text the phone has", () => {
  const whole = `${"Earlier words. ".repeat(10)}Latest words.`;
  const cut = whole.length - "Latest words.".length;
  const events = [step("npm test", 15), step("npm run build", whole.length)];
  const order = phoneLiveOrder(whole.slice(cut), events, [], { offset: cut })!;
  assert.deepEqual(order.pieces.map((piece) => "steps" in piece ? `steps:${piece.rows[0]!.text}${piece.live ? ":live" : ""}` : "text" in piece ? `text:${piece.text.join("-")}` : "?"),
    ["steps:npm test", "text:0-13", "steps:npm run build:live"]);
});

test("a reply of hundreds of runs stays a few kilobytes: the newest pieces, the words of the earlier ones in one piece, the newest runs' rows", () => {
  const events: ChatAgentActivityEvent[] = [];
  let text = "";
  for (let index = 0; index < 400; index += 1) {
    events.push(step(`command number ${index} ${"x".repeat(200)}`, text.length), step(`second ${index}`, text.length));
    text += `Paragraph ${index}.\n\n`;
  }
  events.push(step("npm run build", text.length));
  const order = phoneLiveOrder(text, events, [])!;
  assert.equal(order.pieces.length, PHONE_LIVE_PIECES_MAX + 1);
  const lead = order.pieces[0] as { text: [number, number] };
  const nextWords = order.pieces.slice(1).find((piece) => "text" in piece) as { text: [number, number] };
  assert.equal(lead.text[0], 0, "the left-out words, together, before the rest");
  assert.ok(lead.text[1] > 0 && lead.text[1] <= nextWords.text[0]);
  const runs = order.pieces.filter((piece): piece is Extract<PhoneLivePiece, { steps: number }> => "steps" in piece);
  assert.ok(runs.reduce((total, run) => total + run.rows.length, 0) <= PHONE_LIVE_ROWS_MAX);
  assert.deepEqual(runs.at(-1), { steps: 1, key: sequence, rows: [{ kind: "shell", text: "npm run build" }], at: "2026-11-28T10:00:00.000Z", live: true });
  assert.equal(runs[0]!.rows.length, 0, "an old run keeps its count, not its rows");
  assert.equal(runs[0]!.more, 2);
  assert.ok(runs.every((run) => run.rows.every((row) => row.text.length <= 120)));
  const bytes = JSON.stringify(order).length;
  assert.ok(bytes < 12_000, `${bytes} bytes`);
});

test("a long reply's early posts and notices stay on the phone: kept before the newest pieces, the words between them merged", () => {
  const events: ChatAgentActivityEvent[] = [notice("@main has produced no provider output for 5 minutes.", 0)];
  let text = "";
  for (let index = 0; index < 200; index += 1) {
    events.push(step(`command ${index}`, text.length));
    text += `Paragraph ${index}.\n\n`;
  }
  const firstStep = events[1]!;
  const early: ChatInterimPost = { id: "early", content: "Tests started.", createdAt: "2026-11-28T10:00:01.000Z",
    afterContentLength: "Paragraph 0.\n\n".length, afterActivitySequence: firstStep.sequence };
  const order = phoneLiveOrder(text, events, [early])!;
  assert.deepEqual(order.pieces.slice(0, 4).map((piece) => Object.keys(piece)[0]), ["notice", "text", "post", "text"]);
  assert.deepEqual(order.pieces[0], { notice: { kind: "status", text: "@main has produced no provider output for 5 minutes.", notice: true }, key: events[0]!.sequence, at: "2026-11-28T10:00:00.000Z" });
  assert.equal(order.pieces.length, PHONE_LIVE_PIECES_MAX + 4);

  // Many of them: the newest are kept, so the list stays short.
  const posts = Array.from({ length: 30 }, (_, index): ChatInterimPost => ({ id: `p${index}`, content: "Post.", createdAt: "2026-11-28T10:00:01.000Z",
    afterContentLength: `Paragraph ${index}.\n\n`.length + text.indexOf(`Paragraph ${index}.`), afterActivitySequence: events[index + 1]!.sequence }));
  const many = phoneLiveOrder(text, events, posts)!;
  assert.ok(many.pieces.length <= PHONE_LIVE_PIECES_MAX + 2 * PHONE_LIVE_HEAD_KEPT + 1, `${many.pieces.length} pieces`);
  assert.ok(many.pieces.length <= 128, "within what the phone keeps");
  assert.ok(many.pieces.some((piece) => "post" in piece && piece.post === "p29"));
});

test("finishedTurnBlocks and phoneWorkedOrder omit only the duplicated final span from a full segment", () => {
  const transcript = "Step 1.\n\nFinal answer.\n\nTrailing note.";
  const view = chatProcessingTranscriptView(transcript, "Final answer.");
  assert.equal(view.renderFinalContent, false);
  const events = [step("ls", 7)];
  const blocks = finishedTurnBlocks(view, events);
  assert.deepEqual(blocks.map((block) => block.kind), ["text", "activity-group", "text"]);
  const blockTexts = blocks.filter((b) => b.kind === "text").map((b) => b.text.trim());
  assert.deepEqual(blockTexts, ["Step 1.", "Trailing note."]);
  const phone = phoneWorkedOrder(view, events) ?? [];
  assert.deepEqual(phone.filter((p) => "words" in p).map((p) => p.words), ["Step 1.", "Trailing note."]);
  assert.equal(phone.some((piece) => "steps" in piece), true, "steps stay");
  // Earlier repetition stays; only the last standalone final span is excised; mid-word substrings are never stripped.
  const repeated = finishedTurnBlocks(chatProcessingTranscriptView("Final answer.\n\nChecking.\n\nFinal answer.\n\nExtra.", "Final answer."), []);
  assert.equal(repeated.filter((b) => b.kind === "text").map((b) => b.text.trim()).join("\n"), "Final answer.\n\nChecking.\nExtra.");
  const midWord = finishedTurnBlocks(chatProcessingTranscriptView("Checking BOOKING status.", "OK"), []);
  assert.deepEqual(midWord.filter((b) => b.kind === "text").map((b) => b.text.trim()), ["Checking BOOKING status."]);
  // Standalone match on an earlier line still found after a failed mid-line match; long single line stays linear.
  assert.deepEqual(chatProcessingTranscriptView("X\nYXZ", "X").fullFinalSpan, { start: 0, end: 1 });
  assert.equal(chatProcessingTranscriptView(`${"BOOKING ".repeat(10_000)}end`, "OK", { rawFinalContent: "OK" }).fullFinalSpan, undefined);
  // Failed reply: streamed words do not contain the failure notice, so they stay visible on desktop and phone.
  const failedTranscript = "Checking config.\n\nThe bug is in parseArgs.";
  const failedView = chatProcessingTranscriptView(failedTranscript, "@main stopped before it returned a response (API 529).");
  const failedEvents = [step("ls", 17)];
  assert.deepEqual(finishedTurnBlocks(failedView, failedEvents).map((block) => block.kind), ["text", "activity-group", "text"]);
  assert.equal((phoneWorkedOrder(failedView, failedEvents) ?? []).filter((piece) => "words" in piece).length, 2, "streamed words before error stay on phone");
});
