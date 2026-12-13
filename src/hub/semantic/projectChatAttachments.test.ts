import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { StorageService } from "../../main/services/storage";
import { CHAT_ATTACHMENTS_LIST_MAX, type ChatAttachmentsValue, type MemoryResult } from "../../shared/memory";
import type { ChatMessage, Conversation } from "../../shared/types";
import { readProjectChatAttachments } from "./projectChatAttachments";

// The pictures and files of another chat of the member's project, read from
// the User's server (the User, 2026-12-13: everything of every chat of the
// project is readable).

const at = (n: number): string => new Date(Date.UTC(2026, 11, 1, 10, n)).toISOString();
const picture = (id: string, extra: Record<string, unknown> = {}) => ({
  id, filename: `${id}.png`, mimeType: "image/png", sizeBytes: 10, width: 1, height: 1, storageKey: `attachments/${id}.png`, createdAt: at(1),
  hubBlob: { blobHash: `hash-${id}`, byteLength: 10 }, ...extra
});
const file = (id: string) => ({ id, filename: `${id}.txt`, mimeType: "text/plain", sizeBytes: 5, storageKey: `attachments/${id}.txt`, createdAt: at(1), hubBlob: { blobHash: `hash-${id}`, byteLength: 5 } });

function message(id: string, n: number, content: string, metadata: Record<string, unknown> = {}): ChatMessage {
  return { id, role: n % 2 ? "user" : "participant", ...(n % 2 ? {} : { participantId: "p1", participantLabel: "@taylor" }), content, createdAt: at(n), status: "done", metadata } as ChatMessage;
}

function chat(id: string, title: string, repoPath: string | undefined, messages: ChatMessage[]): Conversation {
  return { id, title, kind: "chat", createdAt: at(0), updatedAt: at(59), ...(repoPath ? { repoPath } : {}), messages, findings: [], metadata: { participants: [] } } as unknown as Conversation;
}

async function storageWith(t: test.TestContext, chats: Conversation[]): Promise<StorageService> {
  const dir = await mkdtemp(path.join(tmpdir(), "project-chat-attachments-"));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  for (const conversation of chats) await storage.saveConversation(conversation);
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return storage;
}

const valueOf = (result: MemoryResult<ChatAttachmentsValue>): ChatAttachmentsValue => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};

test("a member lists and finds the pictures and files of another chat of its project, each with its record and the message it came with", async (t) => {
  const there = chat("there", "Designs", "/work/a", [
    message("a0", 1, "no attachment here"),
    message("a1", 2, "the mockup", { threadId: "t1", imageAttachments: [picture("img-1"), picture("img-2")] }),
    message("a2", 3, "the notes", { fileAttachments: [file("doc-1")], activityEvents: [{ id: "e", sequence: 1 }] })
  ]);
  const storage = await storageWith(t, [chat("here", "Here", "/work/a", [message("h0", 0, "hello")]), there,
    chat("elsewhere", "Other project", "/work/b", [message("b0", 1, "x", { imageAttachments: [picture("img-9")] })])]);
  const deps = { storage };
  const member = { conversationId: "here", projectPath: "/work/a" };

  const all = valueOf(await readProjectChatAttachments(deps, member, { chatId: "there" }));
  assert.equal(all.chatTitle, "Designs");
  assert.deepEqual(all.attachments.map((entry) => [entry.attachment.id, entry.kind, entry.messageId, entry.author, entry.threadId]), [
    ["img-1", "image", "a1", "@taylor", "t1"], ["img-2", "image", "a1", "@taylor", "t1"], ["doc-1", "file", "a2", "User", undefined]
  ]);
  assert.deepEqual(all.attachments[0]!.attachment.hubBlob, { blobHash: "hash-img-1", byteLength: 10 }, "the whole record: it says where the bytes are");
  assert.equal(all.more, false);

  // By message, by thread, by id.
  assert.deepEqual(valueOf(await readProjectChatAttachments(deps, member, { chatId: "there", messageId: "a2" })).attachments.map((entry) => entry.attachment.id), ["doc-1"]);
  assert.deepEqual(valueOf(await readProjectChatAttachments(deps, member, { chatId: "there", threadId: "t1" })).attachments.map((entry) => entry.attachment.id), ["img-1", "img-2"]);
  assert.deepEqual(valueOf(await readProjectChatAttachments(deps, member, { chatId: "there", attachmentId: "img-2" })).attachments.map((entry) => entry.messageId), ["a1"]);
  assert.deepEqual(valueOf(await readProjectChatAttachments(deps, member, { chatId: "there", attachmentId: "nope" })).attachments, []);
  // The newest, with `more` saying there are others.
  const newest = valueOf(await readProjectChatAttachments(deps, member, { chatId: "there", limit: 1 }));
  assert.deepEqual(newest.attachments.map((entry) => entry.attachment.id), ["doc-1"]);
  assert.equal(newest.more, true);

  // Another project's chat is not there; so is no chat at all; the words are the same.
  const denied = await readProjectChatAttachments(deps, member, { chatId: "elsewhere" });
  const missing = await readProjectChatAttachments(deps, member, { chatId: "nothing" });
  assert.deepEqual(denied, missing);
  assert.ok(!denied.ok && denied.error.code === "access_denied");
  // Bad asks.
  assert.ok(!(await readProjectChatAttachments(deps, member, { chatId: "" })).ok);
  assert.ok(!(await readProjectChatAttachments(deps, member, { chatId: "there", limit: CHAT_ATTACHMENTS_LIST_MAX + 1 })).ok);
});

test("one attachment is found by its id however far back it is", async (t) => {
  const messages = Array.from({ length: 2_100 }, (_, n) => message(`m${n}`, n + 1, `message ${n}`, { imageAttachments: [picture(`img-${n}`)] }));
  const storage = await storageWith(t, [chat("here", "Here", "/work/a", [message("h0", 0, "hello")]), chat("there", "Many", "/work/a", messages)]);
  const value = valueOf(await readProjectChatAttachments({ storage }, { conversationId: "here", projectPath: "/work/a" }, { chatId: "there", attachmentId: "img-3" }));
  assert.deepEqual(value.attachments.map((entry) => entry.messageId), ["m3"]);
});

test("a chat of a project is as long as it likes: the answer holds only the newest attachments", async (t) => {
  const messages = Array.from({ length: 70 }, (_, n) => message(`m${n}`, n + 1, `message ${n}`, { imageAttachments: [picture(`img-${n}`)] }));
  const storage = await storageWith(t, [chat("here", "Here", "/work/a", [message("h0", 0, "hello")]), chat("there", "Many", "/work/a", messages)]);
  const value = valueOf(await readProjectChatAttachments({ storage }, { conversationId: "here", projectPath: "/work/a" }, { chatId: "there" }));
  assert.equal(value.attachments.length, CHAT_ATTACHMENTS_LIST_MAX);
  assert.equal(value.attachments.at(-1)!.attachment.id, "img-69");
  assert.equal(value.more, true);
});
