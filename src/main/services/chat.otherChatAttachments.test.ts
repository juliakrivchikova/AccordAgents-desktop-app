import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { wireArtifactToolHandler } from "../appToolWiring";
import { APP_ARTIFACT_LIST_TOOL, APP_ARTIFACT_READ_TOOL } from "./appMcp";
import { chatParts } from "./chat/test/chatParts";
import { chatConversation, chatParticipant, testService, turnActor } from "./chat/test/permissionFixtures";
import type { HubMemoryRequest, MemoryResult } from "../../shared/memory";

// The pictures, files and documents of another chat of the project, read
// through the attachment and artifact tools with `conversationId` (the User,
// 2026-12-13: everything of every chat of the project is readable). Reading
// only; the answer about where things are comes from the User's server.

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64");
const picture = { id: "img-1", filename: "shot.png", mimeType: "image/png", sizeBytes: PNG.length, width: 1, height: 1, storageKey: "attachments/img-1.png", createdAt: "2026-12-01T10:00:00.000Z" };
const notes = { id: "doc-1", filename: "notes.txt", mimeType: "text/plain", sizeBytes: 11, storageKey: "attachments/doc-1.txt", createdAt: "2026-12-01T10:00:00.000Z" };
const sheet = { id: "bin-1", filename: "sheet.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", sizeBytes: 4, storageKey: "attachments/bin-1.xlsx", createdAt: "2026-12-01T10:00:00.000Z" };

test("attachments of another chat of the project are listed and read from this device's copy of what the server says about them", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "other-chat-attachments-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await mkdir(path.join(root, "attachments"), { recursive: true });
  await writeFile(path.join(root, "attachments", "img-1.png"), PNG);
  await writeFile(path.join(root, "attachments", "doc-1.txt"), "hello world");
  await writeFile(path.join(root, "attachments", "bin-1.xlsx"), "PK\u0003\u0004");
  const participant = chatParticipant("codex-cli");
  const conversation = chatConversation([participant]);
  const { service } = testService({ conversation });
  chatParts(service).attachments.attachmentPath = (_id: string, storageKey: string) => path.join(root, storageKey);
  const asked: HubMemoryRequest[] = [];
  let answer: MemoryResult<unknown>;
  const entries = [picture, notes, sheet].map((attachment, n) => ({
    messageId: `m${n}`, sequence: n, author: "@taylor", ...(n === 0 ? { threadId: "t1" } : {}), kind: attachment === picture ? "image" : "file", attachment
  }));
  service.setMemoryAccess(() => ({ memory: async <T>(request: HubMemoryRequest) => {
    asked.push(request);
    return answer as MemoryResult<T>;
  } }));
  const actor = turnActor(participant, { snapshotMaxSequence: undefined });

  // The list: each with the call that reads it, which names the chat.
  answer = { ok: true, value: { conversationId: "other", chatTitle: "Designs", attachments: entries, more: true } };
  const list = await service.listChatAttachmentsForTool(actor, { conversationId: "other", threadId: "t1", limit: 80 });
  assert.equal(list.chatTitle, "Designs");
  assert.deepEqual((list.attachments as Array<{ attachment: { id: string; storageKey?: unknown; hubBlob?: unknown }; readArguments: unknown }>).map((entry) => [entry.attachment.id, entry.attachment.storageKey, entry.readArguments]),
    [["img-1", undefined, { attachmentId: "img-1", conversationId: "other" }], ["doc-1", undefined, { attachmentId: "doc-1", conversationId: "other" }], ["bin-1", undefined, { attachmentId: "bin-1", conversationId: "other" }]],
    "where the bytes are stays on the device, the member gets the ids and the call that reads them");
  assert.equal(list.hasMore, true);
  assert.deepEqual(asked.at(-1), { action: "chat-attachments", conversationId: conversation.id, participantId: participant.id, chatId: "other", threadId: "t1", limit: 50 });

  // Reading: a picture as base64, a text file as its text, a binary as its path.
  const one = (attachment: Record<string, unknown>) => { answer = { ok: true, value: { conversationId: "other", chatTitle: "Designs", attachments: entries.filter((entry) => entry.attachment === attachment), more: false } }; };
  one(picture);
  const image = await service.readChatAttachmentForTool(actor, { conversationId: "other", attachmentId: "img-1" });
  assert.equal(image.dataBase64, PNG.toString("base64"));
  assert.equal(image.chatTitle, "Designs");
  assert.deepEqual(asked.at(-1), { action: "chat-attachments", conversationId: conversation.id, participantId: participant.id, chatId: "other", attachmentId: "img-1" });
  one(notes);
  const text = await service.readChatAttachmentForTool(actor, { conversationId: "other", attachmentId: "doc-1" });
  assert.equal(text.textContent, "hello world");
  assert.match(String(text.localPath), /doc-1/);
  one(sheet);
  const binary = await service.readChatAttachmentForTool(actor, { conversationId: "other", attachmentId: "bin-1" });
  assert.equal(binary.binary, true);
  assert.match(String(binary.localPath), /sheet\.xlsx$/);
  assert.doesNotMatch(String(binary.note), /app_chat_export_attachment/, "export copies out of the member's own chat only");

  // Not there; a chat id that is no id; a server older than this app; no link yet.
  answer = { ok: true, value: { conversationId: "other", chatTitle: "Designs", attachments: [], more: false } };
  await assert.rejects(() => service.readChatAttachmentForTool(actor, { conversationId: "other", attachmentId: "nope" }), /no such attachment in that chat/);
  await assert.rejects(() => service.readChatAttachmentForTool(actor, { conversationId: "../etc", attachmentId: "img-1" }), /not a chat id/);
  answer = { ok: false, error: { code: "invalid_request", message: "Unknown memory action: chat-attachments." } };
  await assert.rejects(() => service.listChatAttachmentsForTool(actor, { conversationId: "other" }), /server is older than this app and cannot read the pictures and files of other chats yet/);
  service.setMemoryAccess(() => undefined);
  await assert.rejects(() => service.listChatAttachmentsForTool(actor, { conversationId: "other" }), /not connected on this device yet/);

  // The member's own chat, named or not, never asks the server.
  asked.length = 0;
  assert.deepEqual((await service.listChatAttachmentsForTool(actor, { conversationId: conversation.id })).attachments, []);
  assert.equal(asked.length, 0);
});

test("the artifact tools read the documents of another chat from the User's server, and only read", async () => {
  const asked: HubMemoryRequest[] = [];
  let answer: MemoryResult<unknown> = { ok: true, value: { conversationId: "other", chatTitle: "Specs", result: [{ id: "a1", name: "Plan" }] } };
  let handler: ((actor: unknown, toolName: string, request: unknown) => Promise<{ ok: boolean; value?: Record<string, unknown>; error?: { code: string; message: string } }>) | undefined;
  const dispatched: string[] = [];
  wireArtifactToolHandler(
    { setArtifactToolHandler: (next: typeof handler) => { handler = next; } } as never,
    { artifactActorMember: async () => "gera", accordCollectionOrigin: async () => ({}) } as never,
    (async (_member: string, conversationId: string, toolName: string) => { dispatched.push(`${conversationId}:${toolName}`); return { ok: true, value: [] }; }) as never,
    () => ({ memory: async <T>(request: HubMemoryRequest) => { asked.push(request); return answer as MemoryResult<T>; } })
  );
  const actor = { conversationId: "here", participantId: "p1" };

  const listed = await handler!(actor, APP_ARTIFACT_LIST_TOOL, { conversationId: "other" });
  assert.equal(listed.ok, true);
  assert.equal(listed.value?.chatTitle, "Specs");
  assert.match(String(listed.value?.note), /read only/);
  assert.deepEqual(asked.at(-1), { action: "chat-artifacts", conversationId: "here", participantId: "p1", chatId: "other", op: "list", includeHistory: false });
  answer = { ok: true, value: { conversationId: "other", chatTitle: "Specs", result: { lifecycle: "published" } } };
  await handler!(actor, APP_ARTIFACT_READ_TOOL, { conversationId: "other", name: "Plan", version: 2, includeHistory: true });
  assert.deepEqual(asked.at(-1), { action: "chat-artifacts", conversationId: "here", participantId: "p1", chatId: "other", op: "read", name: "Plan", version: 2, includeHistory: true });
  // The member's own chat, named or not, stays with its own documents.
  asked.length = 0;
  await handler!(actor, APP_ARTIFACT_LIST_TOOL, { conversationId: "here" });
  await handler!(actor, APP_ARTIFACT_LIST_TOOL, {});
  assert.equal(asked.length, 0);
  assert.deepEqual(dispatched, ["here:app_artifact_list", "here:app_artifact_list"]);
  // A refusal keeps its kind; an old server says so.
  answer = { ok: false, error: { code: "not_found", message: "No artifact named \"X\" in this chat." } };
  const missing = await handler!(actor, APP_ARTIFACT_READ_TOOL, { conversationId: "other", name: "X" });
  assert.deepEqual([missing.ok, missing.error?.code], [false, "not_found"]);
  answer = { ok: false, error: { code: "invalid_request", message: "Unknown memory action: chat-artifacts." } };
  const old = await handler!(actor, APP_ARTIFACT_LIST_TOOL, { conversationId: "other" });
  assert.deepEqual([old.ok, old.error?.code], [false, "server_unavailable"]);
  assert.match(String(old.error?.message), /server is older than this app and cannot read the documents of other chats yet/);
});
