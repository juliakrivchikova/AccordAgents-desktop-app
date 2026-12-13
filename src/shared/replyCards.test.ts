// An answered card stays inside the turn that asked it, where it was asked
// (the User, 2026-12-13), on the computer and on the phone.
import assert from "node:assert/strict";
import test from "node:test";

import { chatLiveReplyPieces, finishedTurnBlocks, phoneLiveOrder, phoneWorkedOrder, replyAnswerSplit } from "./liveReplyOrder";
import { chatProcessingTranscriptView } from "./processingTranscript";
import { chatReplyCardPlacement, isReplyCardEvent, replyCardApprovalId, replyCardsOfMessage, withReplyCardEvents } from "./replyCards";
import type { ChatAgentActivityEvent, ChatAppToolApproval, ChatMessage, Conversation } from "./types";

const at = (second: number): string => `2026-12-13T10:00:${String(second).padStart(2, "0")}.000Z`;
let sequence = 0;
const step = (detail: string, offset: number, second: number, label = "Running command"): ChatAgentActivityEvent =>
  ({ id: `e${++sequence}`, sequence, kind: "command", label, detail, createdAt: at(second), afterContentLength: offset });
const card = (id: string, second: number, extra: Partial<ChatAppToolApproval> = {}): ChatAppToolApproval => ({
  id, conversationId: "c1", requesterParticipantId: "main", requesterHandle: "main", requesterRoleConfigId: "role", toolName: "claude_tool_permission",
  status: "approved", request: {} as ChatAppToolApproval["request"], createdAt: at(second), updatedAt: at(second + 5),
  resumeContext: { runId: "run-1", triggerMessageId: "u1" }, ...extra
}) as ChatAppToolApproval;
const reply = (id: string, second: number, runId = "run-1", participantId = "main"): ChatMessage =>
  ({ id, role: "participant", participantId, content: "Some words.", createdAt: at(second), status: "done", metadata: { runId } }) as ChatMessage;

test("a card goes to the reply whose run asked it; of a turn's parts, the newest begun by then", () => {
  const messages = [reply("r1", 0), reply("r1b", 30), reply("other", 1, "run-2", "drew")];
  const { byMessageId, unplaced } = chatReplyCardPlacement(messages, [
    card("q1", 10), card("q2", 40), card("q-drew", 12, { requesterParticipantId: "drew" }), card("q-lost", 12, { resumeContext: undefined }),
    card("q-waiting", 50, { status: "pending" })
  ]);
  assert.deepEqual(byMessageId.get("r1")?.map((item) => item.id), ["q1"]);
  assert.deepEqual(byMessageId.get("r1b")?.map((item) => item.id), ["q2"]);
  assert.equal(byMessageId.has("other"), false, "another member's card is not put in a reply of a run it did not ask in");
  assert.deepEqual(unplaced.map((item) => item.id), ["q-drew", "q-lost", "q-waiting"]);
});

test("an empty finished reply, drawn as no row, draws no card: the turn's other part takes it, else it stays a row", () => {
  const empty = { ...reply("r-empty", 20), content: "" } as ChatMessage;
  const { byMessageId, unplaced } = chatReplyCardPlacement([reply("r1", 0), empty, { ...reply("r3", 0, "run-3"), content: "" } as ChatMessage],
    [card("q1", 25), card("q3", 5, { resumeContext: { runId: "run-3", triggerMessageId: "u3" } })]);
  assert.deepEqual(byMessageId.get("r1")?.map((item) => item.id), ["q1"]);
  assert.equal(byMessageId.has("r-empty"), false);
  assert.deepEqual(unplaced.map((item) => item.id), ["q3"]);
});

test("in a running reply the card stands after the step it was asked in, and the work goes on under it", () => {
  const text = "First.\n\nSecond.";
  const events = [step("echo one", 6, 1), step("AskUserQuestion", 6, 2, "AskUserQuestion"), step("echo two", text.length, 20)];
  const placed = withReplyCardEvents(events, [card("q1", 3)]);
  const pieces = chatLiveReplyPieces(text, placed, []);
  const kinds = pieces.map((piece) => piece.kind === "notice" ? `card:${replyCardApprovalId(piece.event)}` : piece.kind === "steps" ? `steps:${piece.events.length}${piece.live ? ":live" : ""}` : piece.kind);
  assert.deepEqual(kinds, ["text", "steps:2", "card:q1", "text", "steps:1:live"]);

  // Answered and nothing after it yet: the run before it is not the live step.
  const waiting = chatLiveReplyPieces("First.", withReplyCardEvents(events.slice(0, 2), [card("q1", 3)]), []);
  assert.equal(waiting.some((piece) => piece.kind === "steps" && piece.live), false);
  assert.equal(isReplyCardEvent(waiting.at(-1)!.kind === "notice" ? (waiting.at(-1) as { event: ChatAgentActivityEvent }).event : { id: "" }), true);
});

test("a card asked before any step stands first", () => {
  const placed = withReplyCardEvents([step("echo late", 0, 30)], [card("q1", 3)]);
  const pieces = chatLiveReplyPieces("", placed, []);
  assert.equal(pieces[0]?.kind === "notice" && replyCardApprovalId(pieces[0].event), "q1");
});

test("the phone gets when each run began, to put its cards where they were asked", () => {
  const text = "First.\n\nSecond.";
  const events = [step("echo one", 6, 1), step("echo two", text.length, 20)];
  const order = phoneLiveOrder(text, events, []);
  const runs = order?.pieces.filter((piece) => "steps" in piece) as Array<{ at?: string }>;
  assert.deepEqual(runs.map((run) => run.at), [at(1), at(20)]);
  const transcript = "Before.\n\nDone.";
  const worked = phoneWorkedOrder(chatProcessingTranscriptView(transcript, "Done."), [step("echo x", 7, 4), step("echo y", 7, 9)]);
  const steps = worked?.filter((piece) => "steps" in piece) as Array<{ at?: string }>;
  assert.equal(steps[0]?.at, at(4));
});

const kindsOf = (pieces: ReturnType<typeof chatLiveReplyPieces>): string[] =>
  pieces.map((piece) => piece.kind === "notice" ? `card:${replyCardApprovalId(piece.event)}` : piece.kind === "steps" ? `steps:${piece.events.length}` : piece.kind === "text" ? `text:${piece.text.trim()}` : piece.kind);

test("a card stands after the words written before it was asked (where the turn had come, recorded with the card)", () => {
  const text = "First.\n\nI'll run the deploy.\n\nDeployed.";
  const asked = "First.\n\nI'll run the deploy.".length;
  const events = [step("echo one", 6, 1), step("deploy", asked, 20)];
  // A Codex or app-tool card: the tool's own step comes only after the answer.
  const withPosition = withReplyCardEvents(events, [card("q1", 10, { afterContentLength: asked, afterActivitySequence: events[0]!.sequence })]);
  assert.deepEqual(kindsOf(chatLiveReplyPieces(text, withPosition, [])), ["text:First.", "steps:1", "text:I'll run the deploy.", "card:q1", "steps:1", "text:Deployed."]);
  // A card from before the position was recorded: after its newest step, as before.
  const without = withReplyCardEvents(events, [card("q1", 10)]);
  assert.deepEqual(kindsOf(chatLiveReplyPieces(text, without, [])).slice(0, 3), ["text:First.", "steps:1", "card:q1"]);
  // The phone gets the card as a piece of its own, where it was asked.
  const order = phoneLiveOrder(text, withPosition, []);
  assert.deepEqual(order?.pieces.map((piece) => "card" in piece ? `card:${piece.card}` : "text" in piece ? "text" : "steps" in piece ? "steps" : "?"),
    ["text", "steps", "text", "card:q1", "steps", "text"]);
});

test("a block made only of the question is not drawn above its answered card; a block with other steps keeps its line", () => {
  const text = "First.\n\nThanks.";
  const only = [step("Pick a color", 6, 2, "AskUserQuestion"), step("echo after", text.length, 20)];
  only[0]!.kind = "tool";
  const placed = withReplyCardEvents(only, [card("q1", 3, { afterContentLength: 6, afterActivitySequence: only[0]!.sequence })]);
  assert.deepEqual(kindsOf(chatLiveReplyPieces(text, placed, [])), ["text:First.", "card:q1", "text:Thanks.", "steps:1"]);
  const blocks = finishedTurnBlocks(chatProcessingTranscriptView(`${text}\n\nDone.`, "Done."), placed);
  assert.deepEqual(blocks.map((block) => block.kind === "activity-group" ? `steps:${block.events.length}` : block.kind), ["text", "activity", "text", "steps:1"]);
  const mixed = [step("echo one", 6, 1), step("Pick a color", 6, 2, "AskUserQuestion"), step("echo after", text.length, 20)];
  mixed[1]!.kind = "tool";
  const kept = withReplyCardEvents(mixed, [card("q1", 3, { afterContentLength: 6, afterActivitySequence: mixed[1]!.sequence })]);
  assert.deepEqual(kindsOf(chatLiveReplyPieces(text, kept, [])), ["text:First.", "steps:2", "card:q1", "text:Thanks.", "steps:1"]);
  // Still waiting for her answer (no card yet): the question is the live line.
  const waiting = chatLiveReplyPieces("First.", only.slice(0, 1), []);
  assert.equal(waiting.some((piece) => piece.kind === "steps" && piece.live), true);
});

test("a running answer to a member: the words before its newest step or card are its turn's, the rest its Replied row's", () => {
  assert.deepEqual(replyAnswerSplit("Checked.\n\nUse staging.", [{ afterContentLength: 8 }]), { turn: "Checked.", answer: "\n\nUse staging." });
  assert.deepEqual(replyAnswerSplit("Use staging.", []), { turn: "", answer: "Use staging." });
  assert.deepEqual(replyAnswerSplit("Short", [{ afterContentLength: 99 }]), { turn: "Short", answer: "" });
});

test("a card a failed attempt asked is placed by its time: a retry starts the reply again", () => {
  const retried = [step("echo again", 5, 30), step("deploy", 12, 31)];
  const placed = withReplyCardEvents(retried, [card("q1", 10, { afterContentLength: 500, afterActivitySequence: 10 })]);
  assert.equal(kindsOf(chatLiveReplyPieces("Again.\n\nDone.", placed, []))[0], "card:q1", "before the new attempt's steps, not after all of them");
  // Its step there but a step made after it stood before its words: the same.
  const restarted = [step("echo one", 6, 1), step("echo two", 3, 30)];
  const stale = withReplyCardEvents(restarted, [card("q2", 10, { afterContentLength: 400, afterActivitySequence: restarted[0]!.sequence })]);
  assert.equal(stale.find((event) => isReplyCardEvent(event))?.afterContentLength, 6, "by the step made before it");
});

test("the server places the cards the computer's timeline draws, no others", () => {
  const drawn = card("asked", 5, { toolName: "app_tool_permission", answeredBy: { participantId: "main", handle: "main" } });
  const notDrawn = card("cancelled", 6, { toolName: "app_tool_permission", status: "denied" });
  const conversation = { messages: [reply("r1", 1)], metadata: { pendingAppToolApprovals: [drawn, notDrawn] } } as unknown as Conversation;
  assert.deepEqual(replyCardsOfMessage(conversation, "r1")?.map((placed) => placed.id), ["asked"]);
});

test("a running answer to a member is cut at a post too", () => {
  assert.deepEqual(replyAnswerSplit("Ran it.\n\nI'll tell her.\n\nUse staging.", [{ afterContentLength: 7 }, { afterContentLength: 23 }]).answer, "\n\nUse staging.");
});
