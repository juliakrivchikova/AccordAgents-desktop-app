import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { buildConversationSnapshot, cloneConversationBody, snapshotRowsBytes } from "./chatSnapshotDelta";
import type { ChatMessage, Conversation } from "../../shared/types";

function message(id: string, content: string, index: number): ChatMessage {
  return {
    id,
    role: "user",
    content,
    createdAt: `2026-01-01T00:00:${String(index).padStart(2, "0")}.000Z`,
    metadata: { runId: `run-${id}` }
  };
}

function conversation(messages: ChatMessage[]): Conversation {
  return {
    id: "chat-1",
    title: "Chat",
    kind: "chat",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    messages,
    findings: [],
    metadata: { participants: [] }
  } as unknown as Conversation;
}

test("the first snapshot of a conversation is a full update and a deep copy", () => {
  const live = conversation([message("m1", "one", 1), message("m2", "two", 2)]);
  const built = buildConversationSnapshot(live, undefined, 1);
  assert.equal(built.update.messageDelta, undefined);
  assert.deepEqual(built.update.messages.map((item) => item.id), ["m1", "m2"]);
  assert.deepEqual(built.changedMessageIds, ["m1", "m2"]);
  assert.deepEqual(built.removedMessageIds, []);
  assert.notEqual(built.snapshot.messages[0], live.messages[0]);
  assert.deepEqual(built.snapshot.messages[0], live.messages[0]);
  live.messages[0].content = "edited after the build";
  assert.equal(built.snapshot.messages[0].content, "one");
  assert.equal(built.snapshot.metadata, built.snapshot.metadata);
  assert.notEqual(built.snapshot.metadata, live.metadata);
});

test("the next snapshot reuses unchanged rows and describes the delta", () => {
  const first = buildConversationSnapshot(conversation([message("m1", "one", 1), message("m2", "two", 2), message("m3", "three", 3)]), undefined, 2);
  const next = conversation([message("m1", "one", 1), message("m2", "two changed", 2), message("m4", "four", 4)]);
  const built = buildConversationSnapshot(next, first.rows, 2);
  assert.equal(built.rows[0], first.rows[0], "unchanged row object is reused");
  assert.equal(built.snapshot.messages[0], first.snapshot.messages[0], "unchanged parsed message is shared");
  assert.notEqual(built.snapshot.messages[1], first.snapshot.messages[1]);
  assert.deepEqual(built.changedMessageIds, ["m2", "m4"]);
  assert.deepEqual(built.removedMessageIds, ["m3"]);
  assert.deepEqual(built.update.messageDelta, { totalMessages: 3, tailCount: 2, removedIds: ["m3"], replyPending: false, waitingChoice: false, waitsForUser: false, lastMessageAt: "2026-01-01T00:00:04.000Z" });
  assert.deepEqual(built.update.messages.map((item) => item.id), ["m2", "m4"]);
  assert.deepEqual(built.snapshot.messages.map((item) => item.id), ["m1", "m2", "m4"]);
});

test("a changed message outside the newest window travels ahead of the window", () => {
  const messages = [1, 2, 3, 4, 5].map((index) => message(`m${index}`, `text ${index}`, index));
  const first = buildConversationSnapshot(conversation(messages), undefined, 2);
  const next = conversation(messages.map((item) => item.id === "m1" ? { ...item, content: "text 1 edited" } : item));
  const built = buildConversationSnapshot(next, first.rows, 2);
  assert.deepEqual(built.update.messages.map((item) => item.id), ["m1", "m4", "m5"]);
  assert.deepEqual(built.update.messageDelta, { totalMessages: 5, tailCount: 2, removedIds: [], replyPending: false, waitingChoice: false, waitsForUser: false, lastMessageAt: "2026-01-01T00:00:05.000Z" });
  assert.deepEqual(built.changedMessageIds, ["m1"]);
});

test("a body-only change still emits the newest window so the receiver re-anchors", () => {
  const messages = [1, 2, 3].map((index) => message(`m${index}`, `text ${index}`, index));
  const first = buildConversationSnapshot(conversation(messages), undefined, 2);
  const next = { ...conversation(messages), title: "Renamed" };
  const built = buildConversationSnapshot(next, first.rows, 2);
  assert.equal(built.update.title, "Renamed");
  assert.deepEqual(built.update.messages.map((item) => item.id), ["m2", "m3"]);
  assert.deepEqual(built.changedMessageIds, []);
  assert.equal(built.rows[0], first.rows[0]);
});

test("rows carry the json and sha1 storage would compute itself", () => {
  const live = conversation([message("m1", "one", 1)]);
  const built = buildConversationSnapshot(live, undefined);
  const json = JSON.stringify(live.messages[0]);
  assert.equal(built.rows[0].json, json);
  assert.equal(built.rows[0].hash, createHash("sha1").update(json).digest("hex"));
  assert.equal(JSON.stringify(built.snapshot.messages[0]), json, "the parsed copy re-serializes identically");
});

test("an insertion ahead of unchanged messages shifts their index but keeps their rows", () => {
  const first = buildConversationSnapshot(conversation([message("m1", "one", 1), message("m2", "two", 2)]), undefined, 5);
  const next = conversation([message("m0", "zero", 0), message("m1", "one", 1), message("m2", "two", 2)]);
  const built = buildConversationSnapshot(next, first.rows, 5);
  assert.deepEqual(built.rows.map((row) => [row.id, row.index]), [["m0", 0], ["m1", 1], ["m2", 2]]);
  assert.equal(built.rows[1].hash, first.rows[0].hash);
  assert.equal(built.rows[1].message, first.rows[0].message);
  assert.deepEqual(built.changedMessageIds, ["m0"]);
  assert.deepEqual(built.update.messages.map((item) => item.id), ["m0", "m1", "m2"]);
});

test("a message moved back behind the newest window sends the whole order once; a move inside the window stays a delta", () => {
  // A reply bubble that ended on this device moves from the end back to where
  // it was written: a delta would leave it where the open chat last saw it.
  const messages = Array.from({ length: 6 }, (_, index) => message(`m${index}`, `n${index}`, index));
  const first = buildConversationSnapshot(conversation(messages), undefined, 2);
  const movedBack = buildConversationSnapshot(conversation([messages[0], messages[5], messages[1], messages[2], messages[3], messages[4]]), first.rows, 2);
  assert.equal(movedBack.update.messageDelta, undefined, "a full update");
  assert.deepEqual(movedBack.update.messages.map((item) => item.id), ["m0", "m5", "m1", "m2", "m3", "m4"]);
  assert.deepEqual(movedBack.changedMessageIds, [], "no message changed, only the order");
  const inWindow = buildConversationSnapshot(conversation([messages[0], messages[1], messages[2], messages[3], messages[5], messages[4]]), first.rows, 2);
  assert.ok(inWindow.update.messageDelta, "the newest window carries its own order");
});

test("edge cases: an empty conversation, an empty previous row set, and every message removed", () => {
  const empty = buildConversationSnapshot(conversation([]), undefined);
  assert.deepEqual(empty.update.messages, []);
  assert.equal(empty.update.messageDelta, undefined);
  const fromEmptyRows = buildConversationSnapshot(conversation([message("m1", "one", 1)]), []);
  assert.deepEqual(fromEmptyRows.update.messageDelta, { totalMessages: 1, tailCount: 1, removedIds: [], replyPending: false, waitingChoice: false, waitsForUser: false, lastMessageAt: "2026-01-01T00:00:01.000Z" });
  assert.deepEqual(fromEmptyRows.changedMessageIds, ["m1"]);
  const allRemoved = buildConversationSnapshot(conversation([]), fromEmptyRows.rows);
  assert.deepEqual(allRemoved.update.messageDelta, { totalMessages: 0, tailCount: 0, removedIds: ["m1"], replyPending: false, waitingChoice: false, waitsForUser: false });
  assert.deepEqual(allRemoved.update.messages, []);
  assert.equal(snapshotRowsBytes(fromEmptyRows.rows), fromEmptyRows.rows[0].json.length);
  const body = cloneConversationBody(conversation([message("m1", "one", 1)]));
  assert.deepEqual(body.messages, []);
  assert.equal(body.title, "Chat");
});

test("a delta says whether the whole chat has a member's reply not ended, also outside the messages it carries", () => {
  // A machine member's reply, asked from the phone: no run of this device
  // marks the chat, and later messages push the reply out of the window.
  const reply: ChatMessage = { id: "r1", role: "participant", participantId: "victor", content: "", status: "pending", createdAt: "2026-01-01T00:00:01.000Z", metadata: { runId: "turn-1" } };
  const first = buildConversationSnapshot(conversation([reply, message("m2", "two", 2), message("m3", "three", 3)]), undefined, 1);
  assert.equal(first.update.messageDelta, undefined, "a full update carries every message");
  const later = buildConversationSnapshot(conversation([reply, message("m2", "two", 2), message("m3", "three", 3), message("m4", "four", 4)]), first.rows, 1);
  assert.deepEqual(later.update.messages.map((item) => item.id), ["m4"], "the pending reply is not carried");
  assert.equal(later.update.messageDelta?.replyPending, true);
  const ended = buildConversationSnapshot(conversation([{ ...reply, status: "done", content: "Done." }, message("m2", "two", 2), message("m3", "three", 3), message("m4", "four", 4)]), later.rows, 1);
  assert.equal(ended.update.messageDelta?.replyPending, false);
});

test("a delta says whether a member's choice card waits for the User anywhere in the chat", () => {
  const asking: ChatMessage = {
    id: "ask", role: "participant", participantId: "victor", content: "Pick one.", status: "done", createdAt: "2026-01-01T00:00:01.000Z",
    metadata: { pendingChoice: { id: "c", title: "Which?", question: "Which?", options: [{ id: "a", label: "A" }], status: "pending" } }
  };
  const first = buildConversationSnapshot(conversation([asking, message("m2", "two", 2)]), undefined, 1);
  const later = buildConversationSnapshot(conversation([asking, message("m2", "two", 2), message("m3", "three", 3)]), first.rows, 1);
  assert.deepEqual(later.update.messages.map((item) => item.id), ["m3"], "the card is not carried");
  assert.equal(later.update.messageDelta?.waitingChoice, true);
  const answered = { ...asking, metadata: { pendingChoice: { ...asking.metadata!.pendingChoice!, status: "selected" as const } } };
  const after = buildConversationSnapshot(conversation([answered, message("m2", "two", 2), message("m3", "three", 3)]), later.rows, 1);
  assert.equal(after.update.messageDelta?.waitingChoice, false);
});

test("a delta says when the whole chat's last message was, which no save of a chat at work moves", () => {
  // Her message, then a member's reply that worked 40 s and ended after a
  // post it wrote meanwhile: the reply counts when it ended, though the
  // window carries only the newest message.
  const asked = message("ask", "go", 1);
  const reply: ChatMessage = { id: "r1", role: "participant", participantId: "victor", content: "", status: "pending", createdAt: "2026-01-01T00:00:02.000Z" };
  const post: ChatMessage = { id: "p1", role: "participant", participantId: "victor", content: "Halfway.", status: "done", createdAt: "2026-01-01T00:00:20.000Z" };
  const first = buildConversationSnapshot(conversation([asked, reply, post]), undefined, 1);
  const working = buildConversationSnapshot(conversation([asked, reply, post]), first.rows, 1);
  assert.equal(working.update.messageDelta?.lastMessageAt, "2026-01-01T00:00:20.000Z", "the reply at work does not count; the post does");
  // A save that changes no message (the run's heartbeat, a session saved)
  // says the same moment.
  const heartbeat = conversation([asked, reply, post]);
  heartbeat.updatedAt = "2026-01-01T00:05:00.000Z";
  heartbeat.metadata = { ...heartbeat.metadata, activeRunIds: ["run-1"] };
  const beat = buildConversationSnapshot(heartbeat, working.rows, 1);
  assert.equal(beat.update.messageDelta?.lastMessageAt, "2026-01-01T00:00:20.000Z");
  const ended = buildConversationSnapshot(conversation([asked, { ...reply, status: "done", content: "Done.", metadata: { workedMs: 40_000 } }, post]), beat.rows, 1);
  assert.deepEqual(ended.update.messages.map((item) => item.id), ["r1", "p1"]);
  assert.equal(ended.update.messageDelta?.lastMessageAt, "2026-01-01T00:00:42.000Z", "the reply counts when it ended");
});

test("a delta says whether the chat's work is all held up by her cards, the card and the reply outside the messages it carries", () => {
  // A machine member's turn, asked from the phone: its reply and the card
  // mirrored from its machine are all that says it waits for her.
  const reply: ChatMessage = { id: "r1", role: "participant", participantId: "victor", content: "", status: "pending", createdAt: "2026-01-01T00:00:01.000Z", metadata: { runId: "turn-1" } };
  const withCard = (status: "pending" | "approved"): Conversation => {
    const chat = conversation([reply, message("m2", "two", 2), message("m3", "three", 3)]);
    chat.metadata = {
      ...chat.metadata, participants: [{ id: "victor", handle: "victor" }],
      pendingAppToolApprovals: [{ id: "q", requesterParticipantId: "victor", toolName: "app_tool_permission", status, createdAt: "2026-01-01T00:00:02.000Z" }]
    } as unknown as Conversation["metadata"];
    return chat;
  };
  const first = buildConversationSnapshot(withCard("pending"), undefined, 1);
  const later = buildConversationSnapshot({ ...withCard("pending"), messages: [...withCard("pending").messages, message("m4", "four", 4)] }, first.rows, 1);
  assert.deepEqual(later.update.messages.map((item) => item.id), ["m4"], "the pending reply is not carried");
  assert.equal(later.update.messageDelta?.waitsForUser, true);
  const answered = buildConversationSnapshot({ ...withCard("approved"), messages: [...withCard("approved").messages, message("m4", "four", 4)] }, later.rows, 1);
  assert.equal(answered.update.messageDelta?.waitsForUser, false, "she answered: it works again");
});
