import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { StorageService, type SavedMessageRow } from "../main/services/storage";
import { storageParts } from "../main/services/storage/test/storageParts";
import type { ChatMessage, Conversation } from "../shared/types";
import { CACHE_BYTES_LIMIT, ChatCache } from "./hubOps/chatCache";

function message(id: string, content: string, index: number): ChatMessage {
  return { id, role: "user", content, createdAt: `2026-01-01T00:00:${String(index).padStart(2, "0")}.000Z`, metadata: { serverSeq: index } };
}

function chat(id: string, messages: ChatMessage[]): Conversation {
  return {
    id, title: "Chat", kind: "chat", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    messages, findings: [], metadata: { participants: [] }
  } as unknown as Conversation;
}

async function serverCache(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-chat-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, "hub.sqlite3");
  const storage = new StorageService({ dbPath, sqliteExecutable: "sqlite3" });
  await storage.init();
  await storage.hubOps().head();
  const rowsSaved: SavedMessageRow[][] = [];
  const reads: string[] = [];
  const save = storage.saveConversation.bind(storage);
  storage.saveConversation = (conversation, options = {}) => {
    rowsSaved.push(options.rows ?? []);
    return save(conversation, options);
  };
  const get = storage.getConversation.bind(storage);
  storage.getConversation = (id) => {
    reads.push(id);
    return get(id);
  };
  const cache = new ChatCache({ storage });
  let seq = 0;
  // As an operation does: the change and its place in the feed, in one commit.
  const put = async (conversation: Conversation): Promise<void> => {
    seq += 1;
    const opId = `op-${seq}`;
    await cache.save(conversation, {
      result: { opId, status: "accepted", seq },
      entry: { seq, opId, deviceId: "device-1", conversationId: conversation.id, acceptedAt: new Date().toISOString(), effect: { kind: "chat.import", last: false } }
    });
  };
  const assertStored = async (conversation: Conversation, label: string): Promise<void> => {
    const stored = await storageParts(storage).sqlite.queryJson(`select message_id as messageId, payload_json as payload from conversation_messages
      where conversation_id = '${conversation.id}' order by sequence;`) as Array<{ messageId: string; payload: string }>;
    assert.deepEqual(stored.map((row) => row.messageId), conversation.messages.map((item) => item.id), label);
    const hashes = new Map(rowsSaved.at(-1)?.map((row) => [row.id, row.hash]));
    for (const [index, row] of stored.entries()) {
      assert.equal(row.payload, JSON.stringify(conversation.messages[index]), `${label}: ${row.messageId}`);
      assert.equal(createHash("sha1").update(row.payload).digest("hex"), hashes.get(row.messageId), `${label}: ${row.messageId} hash`);
    }
  };
  return { storage, cache, put, rowsSaved, reads, assertStored, dbPath };
}

const withJson = (rows: SavedMessageRow[] | undefined): string[] => (rows ?? []).filter((row) => row.json !== undefined).map((row) => row.id);

test("the server's chat cache keeps each message's hash, not its JSON; rows it must rewrite are written from their messages", async (t) => {
  const { cache, put, rowsSaved, reads, assertStored, dbPath } = await serverCache(t);
  const texts = ["plain", "emoji 😀 and 漢字", "line\u2028separator \"quoted\" back\\slash", "lone \ud800 surrogate", "last"];
  let conversation = chat("chat-1", texts.map((text, index) => message(`m-${index}`, text, index)));
  await put(conversation);
  assert.deepEqual(withJson(rowsSaved.at(-1)), conversation.messages.map((item) => item.id), "new to the server: every message serialized");
  await assertStored(conversation, "first save");
  reads.length = 0;
  assert.equal(await cache.load("chat-1"), conversation, "kept between operations");
  assert.deepEqual(reads, []);

  // Operations copy the kept chat and replace the messages they change.
  conversation = { ...conversation, messages: [...conversation.messages, message("m-5", "appended ✓", 5)] };
  await put(conversation);
  assert.deepEqual(withJson(rowsSaved.at(-1)), ["m-5"], "only the new message is serialized");
  await assertStored(conversation, "append");

  conversation = { ...conversation, messages: conversation.messages.map((item) => item.id === "m-1" ? { ...item, content: "edited 🚀" } : item) };
  await put(conversation);
  assert.deepEqual(withJson(rowsSaved.at(-1)), ["m-1"]);
  await assertStored(conversation, "edit");

  // A chat moved to the server puts its messages in the device's order.
  conversation = { ...conversation, messages: [conversation.messages[0], conversation.messages[5], ...conversation.messages.slice(1, 5)] };
  await put(conversation);
  assert.deepEqual(withJson(rowsSaved.at(-1)), [], "a move serializes nothing ahead of the write");
  await assertStored(conversation, "reorder");

  conversation = { ...conversation, messages: conversation.messages.filter((item) => item.id !== "m-2") };
  await put(conversation);
  await assertStored(conversation, "removal");

  const restarted = new StorageService({ dbPath, sqliteExecutable: "sqlite3" });
  assert.deepEqual((await restarted.getConversation("chat-1"))?.messages, conversation.messages, "read back the same after a restart");
});

test("a chat larger than the cache's byte cap is not kept: it is read again whole, and the other chats stay", async (t) => {
  const { cache, put, reads, assertStored } = await serverCache(t);
  const small = chat("small", [message("s-1", "hello", 1)]);
  await put(small);
  const huge = chat("huge", [message("h-1", "x".repeat(CACHE_BYTES_LIMIT), 1)]);
  await put(huge);
  assert.deepEqual([...cache.cache.keys()], ["small"], "the oversized chat is not kept, the other one is");
  reads.length = 0;
  assert.equal(await cache.load("small"), small);
  assert.deepEqual(reads, [], "the kept chat is not read again");

  const loaded = await cache.load("huge");
  assert.deepEqual(reads, ["huge"], "the oversized chat is read from storage");
  assert.ok(loaded);
  assert.notEqual(loaded, huge);
  assert.equal(loaded.messages[0].content, huge.messages[0].content);

  const next = { ...loaded, messages: [...loaded.messages, message("h-2", "more", 2)] };
  await put(next);
  await assertStored(next, "a change to the oversized chat");
  assert.deepEqual([...cache.cache.keys()], ["small"], "still not kept, and the other chat survives");
  assert.deepEqual((await cache.load("huge"))?.messages.map((item) => item.id), ["h-1", "h-2"]);
});

test("chats leave the cache oldest first once their messages' JSON passes the byte cap, only as many as needed", async (t) => {
  const { cache, put } = await serverCache(t);
  const large = Math.floor(CACHE_BYTES_LIMIT * 0.6);
  await put(chat("first", [message("f-1", "a".repeat(large), 1)]));
  await put(chat("second", [message("s-1", "hello", 1)]));
  assert.deepEqual([...cache.cache.keys()], ["first", "second"]);
  await put(chat("third", [message("t-1", "b".repeat(large), 1)]));
  assert.deepEqual([...cache.cache.keys()], ["second", "third"]);
  const kept = [...cache.cache.values()].reduce((total, entry) => total + entry.bytes, 0);
  assert.ok(kept <= CACHE_BYTES_LIMIT, `kept ${kept} bytes`);
});
