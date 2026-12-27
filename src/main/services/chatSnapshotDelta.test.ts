import { applyConversationUpdate, rememberConversationRowHashes } from "../../shared/conversationUpdates";
import { mergeStoredChatMessages } from "./chat/store/mergeStoredChat";
import { ChatWindowUpdates } from "../desktopApp/chatWindowUpdates";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { buildConversationSnapshot, cloneConversationBody, retainedSnapshotRow, snapshotRowsBytes } from "./chatSnapshotDelta";
import type { AppBridge, ChatMessage, Conversation, ConversationUpdate } from "../../shared/types";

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
  assert.deepEqual(built.update.messageDelta, { changedIds: ["m2", "m4"], rowHashes: Object.fromEntries(built.rows.slice(-2).map(row => [row.id, row.hash])), totalMessages: 3, tailCount: 2, removedIds: ["m3"], replyPending: false, waitingChoice: false, waitsForUser: false, openUrgentAlert: false, lastMessageAt: "2026-01-01T00:00:04.000Z" });
  assert.deepEqual(built.update.messages.map((item) => item.id), ["m2", "m4"]);
  assert.deepEqual(built.snapshot.messages.map((item) => item.id), ["m1", "m2", "m4"]);
});

test("a changed message outside the newest window travels ahead of the window", () => {
  const messages = [1, 2, 3, 4, 5].map((index) => message(`m${index}`, `text ${index}`, index));
  const first = buildConversationSnapshot(conversation(messages), undefined, 2);
  const next = conversation(messages.map((item) => item.id === "m1" ? { ...item, content: "text 1 edited" } : item));
  const built = buildConversationSnapshot(next, first.rows, 2);
  assert.deepEqual(built.update.messages.map((item) => item.id), ["m1", "m4", "m5"]);
  assert.deepEqual(built.update.messageDelta, { changedIds: ["m1"], rowHashes: Object.fromEntries(built.rows.filter(row => ["m1", "m4", "m5"].includes(row.id)).map(row => [row.id, row.hash])), totalMessages: 5, tailCount: 2, removedIds: [], replyPending: false, waitingChoice: false, waitsForUser: false, openUrgentAlert: false, lastMessageAt: "2026-01-01T00:00:05.000Z" });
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

test("a kept row drops only its JSON: the parsed copy gives back the same text and hash, and its size still counts", () => {
  const texts = ["plain", "emoji 😀 and 漢字", "lone \ud800 surrogate", "line\u2028separator \"quoted\" back\\slash", "nul \u0000 tab \t"];
  const built = buildConversationSnapshot(conversation(texts.map((text, index) => message(`m${index}`, text, index))), undefined);
  const kept = built.rows.map(retainedSnapshotRow);
  for (const [index, row] of kept.entries()) {
    const json = built.rows[index].json;
    assert.ok(json);
    assert.equal("json" in row, false);
    assert.equal(row.message, built.rows[index].message);
    assert.equal(JSON.stringify(row.message), json, `message ${index} serializes again to the same text`);
    assert.equal(createHash("sha1").update(JSON.stringify(row.message)).digest("hex"), row.hash);
    assert.equal(row.bytes, Buffer.byteLength(json));
  }
  assert.notEqual(kept[1].bytes, built.rows[1].json?.length, "bytes, not UTF-16 length");
  assert.equal(snapshotRowsBytes(kept), snapshotRowsBytes(built.rows));
  assert.equal(retainedSnapshotRow(kept[0]), kept[0], "a row without JSON is kept as it is");
});

test("the next snapshot reuses kept rows by their hash, shifts their index, and serializes only what changed", () => {
  const messages = [message("m1", "one 😀", 1), message("m2", "two", 2), message("m3", "three", 3)];
  const first = buildConversationSnapshot(conversation(messages), undefined, 5);
  const kept = first.rows.map(retainedSnapshotRow);
  // Equal as JSON but not as an object (a key left undefined): only the hash
  // can tell it is the same message.
  const sameText = { ...messages[0], status: undefined };
  const next = conversation([message("m0", "zero", 0), sameText, { ...messages[1], content: "two changed" }]);
  const built = buildConversationSnapshot(next, kept, 5);
  assert.deepEqual(built.changedMessageIds, ["m0", "m2"]);
  assert.deepEqual(built.removedMessageIds, ["m3"]);
  assert.deepEqual(built.rows.map((row) => [row.id, row.index, row.json !== undefined]), [["m0", 0, true], ["m1", 1, false], ["m2", 2, true]]);
  assert.equal(built.rows[1].hash, kept[0].hash);
  assert.equal(built.rows[1].message, kept[0].message, "the unchanged parsed message is shared");
  assert.deepEqual(built.update.messageDelta?.rowHashes, Object.fromEntries(built.rows.map((row) =>
    [row.id, createHash("sha1").update(JSON.stringify(built.snapshot.messages[row.index])).digest("hex")])));
  const unchanged = buildConversationSnapshot(built.snapshot, built.rows.map(retainedSnapshotRow), 5);
  assert.deepEqual(unchanged.changedMessageIds, []);
  assert.ok(unchanged.rows.every((row) => row.json === undefined), "nothing changed, nothing serialized for storage");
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
  assert.deepEqual(fromEmptyRows.update.messageDelta, { changedIds: ["m1"], rowHashes: { m1: fromEmptyRows.rows[0].hash }, totalMessages: 1, tailCount: 1, removedIds: [], replyPending: false, waitingChoice: false, waitsForUser: false, openUrgentAlert: false, lastMessageAt: "2026-01-01T00:00:01.000Z" });
  assert.deepEqual(fromEmptyRows.changedMessageIds, ["m1"]);
  const allRemoved = buildConversationSnapshot(conversation([]), fromEmptyRows.rows);
  assert.deepEqual(allRemoved.update.messageDelta, { changedIds: [], rowHashes: {}, totalMessages: 0, tailCount: 0, removedIds: ["m1"], replyPending: false, waitingChoice: false, waitsForUser: false, openUrgentAlert: false });
  assert.deepEqual(allRemoved.update.messages, []);
  assert.ok(fromEmptyRows.rows[0].json);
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

test("saved message identity is immutable, including nested metadata, and a mutable source edit is detected", () => {
  const live = conversation([message("m1", "one", 1)]);
  const first = buildConversationSnapshot(live, undefined);
  const immutable = first.snapshot.messages[0];
  assert.throws(() => { immutable.metadata!.runId = "bad"; }, TypeError);
  const unchanged = buildConversationSnapshot(first.snapshot, first.rows);
  assert.equal(unchanged.rows[0], first.rows[0]);
  live.messages[0].metadata!.runId = "new";
  const changed = buildConversationSnapshot(live, first.rows);
  assert.deepEqual(changed.changedMessageIds, ["m1"]);
  assert.equal(first.rows[0].message.metadata!.runId, "run-m1");
  const remote = { ...live.messages[0], metadata: { ...live.messages[0].metadata, serverSeq: 3 } };
  const [merged] = mergeStoredChatMessages([remote], [immutable]);
  assert.equal(merged.metadata?.serverSeq, 3);
  assert.equal(immutable.metadata?.serverSeq, undefined);
});

test("an update committed during the open read invalidates that read; the installed revision encodes a subsequent edit", () => {
  const desktop = new ChatWindowUpdates();
  const original = buildConversationSnapshot(conversation([message("1", "old", 1), message("2", "unchanged", 2)]), undefined);
  const started = desktop.begin(original.snapshot.id);
  const remote = buildConversationSnapshot(conversation([message("1", "remote", 1), message("2", "unchanged", 2)]), original.rows);
  desktop.encode(remote.update);
  assert.ok(desktop.lastUpdate.get(remote.snapshot.id)! > started);
  desktop.end(remote.snapshot.id);
  const installed = desktop.window({ conversation: remote.snapshot, messagePage: { totalMessages: 2, hasMoreBefore: false } });
  desktop.acknowledge(remote.snapshot.id, installed.revision!);
  const next = buildConversationSnapshot(conversation([message("1", "after open", 1), message("2", "unchanged", 2)]), remote.rows);
  const wire = desktop.encode(next.update);
  assert.ok("windowRevision" in wire);
  assert.equal(wire.windowRevision, installed.revision);
  assert.deepEqual(wire.update.messages.map((m) => m.content), ["after open"]);
  assert.deepEqual(wire.tailIds, ["1", "2"]);
  const current = structuredClone(installed.conversation);
  rememberConversationRowHashes(current.messages, installed.rowHashes);
  const merged = applyConversationUpdate(current, structuredClone(next.update)).conversation;
  assert.equal(merged.messages[1], current.messages[1], "the unchanged row keeps React props stable across IPC");
  assert.notEqual(merged.messages[0], current.messages[0]);
  assert.equal(merged.messages[0].content, "after open");
});

test("one frame carries only edited bodies and the latest tail and metadata, including a paged-in edit", async () => {
  const desktop = new ChatWindowUpdates();
  const base = conversation(Array.from({ length: 150 }, (_, i) => message(String(i), "x".repeat(4_000), i % 60)));
  base.metadata.large = "m".repeat(35_000);
  const first = buildConversationSnapshot(base, undefined);
  const opened = desktop.window({ conversation: { ...base, messages: base.messages.slice(-80) }, messagePage: { totalMessages: 150, hasMoreBefore: true } });
  desktop.acknowledge(base.id, opened.revision!);
  const packets: ReturnType<ChatWindowUpdates["encode"]>[] = [];
  const send = (packet: ReturnType<ChatWindowUpdates["encode"]>) => packets.push(packet);
  const edit = (index: number, content: string) => { base.messages[index] = { ...base.messages[index], content }; };
  edit(20, "edited after paging"); edit(149, "tail edit");
  base.metadata.stage = 1;
  const second = buildConversationSnapshot(base, first.rows);
  desktop.queue(second.snapshot, second.update, send);
  base.metadata.stage = 2;
  base.messages = base.messages.filter(row => row.id !== "22");
  const third = buildConversationSnapshot(base, second.rows);
  desktop.queue(third.snapshot, third.update, send);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(packets.length, 1);
  const packet = packets[0];
  assert.ok("windowRevision" in packet);
  assert.deepEqual(packet.update.messages.map(row => row.id), ["20", "149"]);
  assert.deepEqual(packet.update.metadata, { stage: 2 });
  const sparse = { ...packet.update, messageDelta: { ...packet.update.messageDelta!, tailIds: packet.tailIds, metadataRemoved: packet.metadataRemoved } };
  const page = { ...first.snapshot, messages: first.snapshot.messages.slice(15) };
  const merged = applyConversationUpdate(page, sparse);
  assert.deepEqual(merged.conversation.messages, third.snapshot.messages.slice(15));
  assert.deepEqual(merged.conversation.metadata, third.snapshot.metadata);
  const last = desktop.encode(third.update);
  assert.ok("windowRevision" in last);
  assert.equal(last.update.messages.length, 0);
  assert.deepEqual(last.update.metadata, {});
  const bytes = Buffer.byteLength(JSON.stringify(packet));
  assert.ok(bytes < 30_000);
  console.log(`Conversation edit+deletion in one frame: ${bytes} bytes, unchanged bodies 0`);
});

test("a gap repair that finishes after reopening cannot replace the newer window", async () => {
  const base = conversation([message("1", "original", 1)]);
  let openRevision = 1;
  let finishRepair!: (result: Conversation) => void;
  let bridge!: AppBridge;
  const ipc = Object.assign(new EventEmitter(), {
    send() {},
    invoke(channel: string) {
      return channel === "conversations:open"
        ? Promise.resolve({ conversation: base, revision: openRevision })
        : new Promise<Conversation>((resolve) => { finishRepair = resolve; });
    }
  });
  const contextBridge = { exposeInMainWorld(_name: string, value: AppBridge) { bridge = value; } };
  runInNewContext(readFileSync(require.resolve("../../preload/index"), "utf8"), {
    exports: {}, process: { argv: [] }, console, require: () => ({ ipcRenderer: ipc, contextBridge })
  });
  const delivered: ConversationUpdate[] = [];
  const off = bridge.onConversationUpdated((update) => delivered.push(update));
  await bridge.openConversation(base.id, 80, true);
  ipc.emit("conversations:updated", {}, { id: base.id, windowRevision: 1, previousRevision: 3, update: { ...base, revision: 4 } });
  openRevision = 5;
  await bridge.openConversation(base.id, 80, true);
  finishRepair(base);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(delivered.length, 0);
  openRevision = 6;
  const opening = bridge.openConversation(base.id, 80, true);
  ipc.emit("conversations:updated", {}, { ...base, revision: 7 });
  await opening;
  ipc.emit("conversations:updated", {}, {
    id: base.id, windowRevision: 6, previousRevision: 7, metadataRemoved: [], tailIds: ["1"],
    update: { ...base, messages: [], revision: 8 }
  });
  assert.deepEqual(delivered.map(update => update.revision), [7, 8]);
  assert.equal(delivered[1].messages.length, 0);
  assert.deepEqual(Array.from(delivered[1].messageDelta!.tailIds!), ["1"]);

  ipc.emit("conversations:updated", {}, { id: base.id, windowRevision: 6, previousRevision: 12, update: { ...base, revision: 13 } });
  openRevision = 14;
  const reopen = bridge.openConversation(base.id, 80, true);
  ipc.emit("conversations:updated", {}, { ...base, messages: [message("1", "during reopen", 1)], revision: 15 });
  await reopen;
  finishRepair(base);
  await new Promise<void>((resolve) => setImmediate(resolve));
  finishRepair(base);
  await new Promise<void>((resolve) => setImmediate(resolve));
  ipc.emit("conversations:updated", {}, {
    id: base.id, windowRevision: 14, previousRevision: 15, metadataRemoved: [], tailIds: ["1"],
    update: { ...base, messages: [], revision: 16 }
  });
  assert.deepEqual(delivered.map(update => update.revision), [7, 8, 15, 16]);
  assert.equal(delivered[2].messages[0].content, "during reopen");
  off();
});
