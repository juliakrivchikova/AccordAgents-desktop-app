import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { StorageService } from "../../main/services/storage";
import { TURN_FINISHED_NOTE_SOURCE } from "../../shared/turnFinishedNoteSource";
import { CHAT_READ_BYTES_MAX, type ChatReadValue, type MemoryResult } from "../../shared/memory";
import type { ChatMessage, Conversation } from "../../shared/types";
import { chatMessageForTool } from "../../main/services/chat/store/historyText";
import { chatMessagesAround, chatMessagesPage } from "../../main/services/chat/tools/chatMessageWindow";
import { readProjectChat } from "./projectChatRead";

// Another chat, read from the User's server (the User, 2026-12-13: no ban on
// reading the project's chats; 2026-12-20: nor another project's).

/** The member reading: a chat of /work/a. */
const A = { projectPath: "/work/a" };
const at = (n: number): string => new Date(Date.UTC(2026, 11, 1, 10, n)).toISOString();

function message(id: string, n: number, content: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role: n % 2 ? "user" : "participant", ...(n % 2 ? {} : { participantId: "p1", participantLabel: "@taylor" }), content, createdAt: at(n), status: "done", ...extra } as ChatMessage;
}

function chat(id: string, title: string, repoPath: string | undefined, messages: ChatMessage[]): Conversation {
  return { id, title, kind: "chat", createdAt: at(0), updatedAt: at(59), ...(repoPath ? { repoPath } : {}), messages, findings: [], metadata: { participants: [] } } as unknown as Conversation;
}

async function storageWith(t: test.TestContext, chats: Conversation[]): Promise<StorageService> {
  const dir = await mkdtemp(path.join(tmpdir(), "project-chat-read-"));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  for (const conversation of chats) await storage.saveConversation(conversation);
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return storage;
}

const valueOf = (result: MemoryResult<ChatReadValue>): ChatReadValue => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};
const ids = (value: ChatReadValue): string[] => value.messages.map((item) => String(item.id));

test("a member reads another chat of its project as it reads its own: a page, the neighbours of a message, the chat's title", async (t) => {
  const messages = Array.from({ length: 30 }, (_, n) => message(`m${n}`, n, `message ${n}`));
  // A turn-finished note is the User's pointer back at a reply, not part of the chat members read.
  messages.splice(10, 0, { id: "note", role: "system", content: "", createdAt: at(10), status: "done",
    metadata: { appMessageSource: TURN_FINISHED_NOTE_SOURCE, turnFinishedNote: { messageId: "m9", participantId: "p1", participantLabel: "@taylor" } } } as ChatMessage);
  const storage = await storageWith(t, [chat("here", "Here", "/work/a", [message("h0", 0, "hello")]), chat("there", "Releases", "/work/a", messages)]);
  const deps = { storage };

  // The newest page, as the chat's own is read.
  const page = valueOf(await readProjectChat(deps, A, { chatId: "there", limit: 5 }));
  assert.equal(page.chatTitle, "Releases");
  assert.equal(page.conversationId, "there");
  assert.deepEqual(ids(page), ["m25", "m26", "m27", "m28", "m29"]);
  assert.equal(page.page.hasMoreBefore, true);
  assert.equal(page.page.hasMoreAfter, false);
  assert.equal(page.page.totalMessages, 31);
  // Paging back from its oldest sequence, then forward from a bound.
  const older = valueOf(await readProjectChat(deps, A, { chatId: "there", limit: 3, beforeSequence: page.page.oldestSequence }));
  assert.deepEqual(ids(older), ["m22", "m23", "m24"]);
  const forward = valueOf(await readProjectChat(deps, A, { chatId: "there", limit: 2, afterSequence: older.page.newestSequence }));
  assert.deepEqual(ids(forward), ["m25", "m26"]);

  // The neighbours of a search hit: the message, 2 before and 3 after; the note is never among them.
  const around = valueOf(await readProjectChat(deps, A, { chatId: "there", messageId: "m10", messagesBefore: 2, messagesAfter: 3 }));
  assert.deepEqual(ids(around), ["m8", "m9", "m10", "m11", "m12", "m13"]);
  assert.equal(around.page.hasMoreBefore, true);
  assert.equal(around.page.hasMoreAfter, true);
  // At the edge of the chat only what exists.
  assert.deepEqual(ids(valueOf(await readProjectChat(deps, A, { chatId: "there", messageId: "m0", messagesBefore: 5, messagesAfter: 1 }))), ["m0", "m1"]);
  assert.deepEqual(ids(valueOf(await readProjectChat(deps, A, { chatId: "there", messageId: "m29", messagesAfter: 5 }))), ["m29"]);
  // Alone, as before: the one message.
  assert.deepEqual(ids(valueOf(await readProjectChat(deps, A, { chatId: "there", messageId: "m5" }))), ["m5"]);
  assert.deepEqual(valueOf(await readProjectChat(deps, A, { chatId: "there", messageId: "gone", messagesBefore: 2 })).messages, []);
  assert.deepEqual(ids(valueOf(await readProjectChat(deps, A, { chatId: "there", messageId: "note", messagesBefore: 1 }))), [], "a note is not read");

  // The same messages, the same shape, as the member's own chat gives (the window functions of the local tool).
  const readable = messages.map((item, sequence) => ({ message: item, sequence })).filter((item) => item.message.id !== "note");
  const local = chatMessagesAround(readable, "m10", 2, 3).selected.map((item) => chatMessageForTool(item.message, item.sequence, "text"));
  assert.deepEqual(around.messages, local);
  const localPage = chatMessagesPage(readable, { limit: 5 }).selected.map((item) => chatMessageForTool(item.message, item.sequence, "text"));
  assert.deepEqual(page.messages, localPage);
});

test("any chat is read, whatever its project (the User, 2026-12-20); one that does not exist is said so", async (t) => {
  const storage = await storageWith(t, [
    chat("here", "Here", "/work/a", [message("h0", 0, "hello")]),
    chat("sibling", "Sibling", "/work/a", [message("s0", 0, "same project")]),
    chat("other", "Other project", "/work/b", [message("o0", 0, "elsewhere")]),
    chat("loose", "No project", undefined, [message("l0", 0, "no project")])
  ]);
  const deps = { storage };
  for (const [chatId, id] of [["sibling", "s0"], ["other", "o0"], ["loose", "l0"]]) assert.deepEqual(ids(valueOf(await readProjectChat(deps, A, { chatId: chatId! }))), [id]);
  const refused = await readProjectChat(deps, A, { chatId: "nope" });
  assert.ok(!refused.ok && refused.error.code === "access_denied");
  assert.match(refused.ok ? "" : refused.error.message, /There is no such chat\. Search finds the chats and their ids/);
});

test("before: only the messages written before the moment exist for the read, its neighbours, pages and counts included", async (t) => {
  const messages = Array.from({ length: 10 }, (_, n) => message(`m${n}`, n, `message ${n}`));
  const storage = await storageWith(t, [chat("there", "Releases", "/work/b", messages)]);
  const deps = { storage };
  // m0..m4 are written before 10:05 (strictly), m5 at it.
  const before = at(5);
  const around = valueOf(await readProjectChat(deps, A, { chatId: "there", messageId: "m3", messagesBefore: 2, messagesAfter: 5, before }));
  assert.deepEqual([ids(around), around.page.hasMoreAfter, around.page.totalMessages, around.filters.before], [["m1", "m2", "m3", "m4"], false, 5, before]);
  assert.deepEqual(valueOf(await readProjectChat(deps, A, { chatId: "there", messageId: "m7", messagesBefore: 3, before })).messages, []);
  const page = valueOf(await readProjectChat(deps, A, { chatId: "there", limit: 3, before: "2026-12-01T12:05:00+02:00" }));
  assert.deepEqual([ids(page), page.page.hasMoreAfter, page.page.totalMatchingMessages], [["m2", "m3", "m4"], false, 5]);
  assert.deepEqual(ids(valueOf(await readProjectChat(deps, A, { chatId: "there", limit: 3, afterSequence: 3, before }))), ["m4"]);
  assert.deepEqual(valueOf(await readProjectChat(deps, A, { chatId: "there", before: "2026-01-01" })).messages, []);
  // Without it, as before; a moment without its zone is refused.
  assert.equal(valueOf(await readProjectChat(deps, A, { chatId: "there", limit: 1 })).page.totalMessages, 10);
  const refused = await readProjectChat(deps, A, { chatId: "there", before: "2026-12-01T10:05" });
  assert.ok(!refused.ok && refused.error.code === "invalid_request" && /ISO 8601 with its time zone/.test(refused.error.message));
});

test("before: each message as it stood then, in every detail: a reply still being written is not there, a card answered later is open, later reactions and a request's statuses are not given", async (t) => {
  const ms = (n: number, plus = 0): string => new Date(Date.parse(at(n)) + plus).toISOString();
  const reactor = { actorId: "u", actorLabel: "User", actorKind: "user" as const, at: at(7) };
  const storage = await storageWith(t, [chat("there", "Releases", "/work/b", [
    message("q", 1, "Which one?"),
    // Its turn ran from 10:02 to 10:04.
    message("reply", 2, "the answer", { metadata: { runId: "r1", workedMs: 120_000 } }),
    message("card", 4, "Pick one", { metadata: { runId: "r2", workedMs: 1_000, reactions: { "👍": [reactor] }, pendingChoice: {
      id: "k", title: "Pick", question: "Which?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }], askedAt: ms(4, 1_000),
      status: "selected", selectedOptionId: "b", customAnswer: "B", selectedAt: at(6), responseMessageId: "m9" } } }),
    message("ask", 5, "", { metadata: { participantRequest: { id: "q1", requesterParticipantId: "p1", requesterHandle: "taylor", status: "completed",
      items: [{ targetParticipantId: "p2", targetHandle: "sam", prompt: "Check", status: "answered", replyMessageId: "m9" }] } } as never })
  ])]);
  const read = async (before: string, detail: "text" | "turn" | "full" = "text", messageId?: string) =>
    valueOf(await readProjectChat({ storage }, A, { chatId: "there", before, detail, ...(messageId ? { messageId } : {}) }));
  const byId = (value: ChatReadValue) => Object.fromEntries(value.messages.map((item) => [String(item.id), item as Record<string, any>]));
  for (const detail of ["text", "turn", "full"] as const) {
    assert.deepEqual(ids(await read(ms(4, -1), detail)), ["q"], detail);
    assert.deepEqual(ids(await read(ms(4, -1), detail, "reply")), [], detail);
    assert.deepEqual(ids(await read(ms(4, 1), detail)), ["q", "reply"], detail);
  }
  // The card: open at 10:06 and before it, answered a millisecond after; in full too.
  const open = byId(await read(at(6))).card!.choice;
  assert.deepEqual([open.status, open.selectedOptionId, open.customAnswer], ["pending", undefined, undefined]);
  const openFull = byId(await read(at(6), "full")).card!.metadata.pendingChoice;
  assert.deepEqual([openFull.status, openFull.selectedOptionId, openFull.selectedAt, openFull.responseMessageId], ["pending", undefined, undefined, undefined]);
  assert.deepEqual([byId(await read(ms(6, 1))).card!.choice.selectedOptionId, byId(await read(ms(6, 1), "full")).card!.metadata.pendingChoice.responseMessageId], ["b", undefined]);
  // Reactions: none at 10:07, there a millisecond after.
  assert.deepEqual([byId(await read(at(7))).card!.reactions, byId(await read(at(7), "full")).card!.metadata.reactions], [undefined, undefined]);
  assert.deepEqual(byId(await read(ms(7, 1))).card!.reactions, { "👍": [reactor] });
  // A request: who was asked, never how it went or which message answered.
  assert.deepEqual(JSON.parse(JSON.stringify(byId(await read(ms(7, 1))).ask!.participantRequest)), { id: "q1", requester: "@taylor", items: [{ target: "@sam" }] });
  // Without before, as it is now.
  const now = valueOf(await readProjectChat({ storage }, A, { chatId: "there" }));
  assert.deepEqual([byId(now).card!.choice.selectedOptionId, byId(now).ask!.participantRequest.status], ["b", "completed"]);
});

test("a read says what is wrong with its numbers and a quote in a name changes nothing", async (t) => {
  const storage = await storageWith(t, [chat("here", "Here", "/work/a", [message("h0", 0, "hello")])]);
  const deps = { storage };
  for (const bad of [{ limit: 0 }, { limit: 201 }, { messagesBefore: 101 }, { messagesAfter: -1 }, { beforeSequence: 1.5 }, { messagesBefore: "2" as unknown as number }]) {
    const answer = await readProjectChat(deps, A, { chatId: "here", ...bad });
    assert.ok(!answer.ok && answer.error.code === "invalid_request", JSON.stringify(bad));
  }
  assert.ok(!(await readProjectChat(deps, A, {})).ok);
  assert.deepEqual(valueOf(await readProjectChat(deps, A, { chatId: "here", messageId: "x' or '1'='1", messagesAfter: 3 })).messages, []);
  assert.ok(!(await readProjectChat(deps, A, { chatId: "here' or '1'='1" })).ok);
});

test("a long chat is read within bounds: an answer holds at most the budget around the message asked for, and says what it left out", async (t) => {
  // 40 replies of 40 KB: 1.6 MB, far over what one answer may carry.
  const big = "word ".repeat(8_000);
  const messages = Array.from({ length: 40 }, (_, n) => message(`b${n}`, n, `${n}: ${big}`));
  // And a reply whose steps are most of its bytes: they are not read unless asked for.
  messages.push(message("steps", 40, "short", { metadata: { activityEvents: Array.from({ length: 2_000 }, (_, i) => ({ id: `e${i}`, sequence: i, kind: "command", label: "Running command", detail: "x".repeat(400), createdAt: at(1) })) } as never }));
  const storage = await storageWith(t, [chat("here", "Here", "/work/a", [message("h0", 0, "hello")]), chat("long", "Long", "/work/a", messages)]);
  const deps = { storage };

  const newest = valueOf(await readProjectChat(deps, A, { chatId: "long", limit: 200 }));
  const size = JSON.stringify(newest.messages).length;
  assert.ok(size <= CHAT_READ_BYTES_MAX, `bounded (${size})`);
  assert.ok(newest.messages.length < 41 && newest.messages.length >= 5, `a part: ${newest.messages.length}`);
  assert.equal(newest.messages.at(-1)?.id, "steps", "the newest are kept");
  assert.equal(newest.page.hasMoreBefore, true, "the rest is read by paging back");
  assert.equal(newest.page.leftOutForSize === undefined || newest.page.leftOutForSize > 0, true);
  assert.equal(JSON.stringify(newest.messages.at(-1)).includes("Running command"), false, "no steps in what a member reads");
  // The neighbours of a message in the middle: the message itself first, then the nearest on both sides.
  const middle = valueOf(await readProjectChat(deps, A, { chatId: "long", messageId: "b20", messagesBefore: 100, messagesAfter: 100 }));
  assert.ok(JSON.stringify(middle.messages).length <= CHAT_READ_BYTES_MAX);
  const middleIds = ids(middle);
  assert.ok(middleIds.includes("b20"));
  assert.ok(middleIds.includes("b19") && middleIds.includes("b21"), "the nearest on both sides");
  assert.ok((middle.page.leftOutForSize ?? 0) > 0);
  assert.deepEqual(middleIds, [...middleIds].sort((left, right) => Number(left.slice(1)) - Number(right.slice(1))), "in the order of the chat");
  // One message over the budget by itself is still given whole.
  const huge = message("huge", 0, "y".repeat(CHAT_READ_BYTES_MAX + 10_000));
  const storage2 = await storageWith(t, [chat("here", "Here", "/work/a", [message("h0", 0, "hello")]), chat("one", "One", "/work/a", [huge])]);
  assert.deepEqual(ids(valueOf(await readProjectChat({ storage: storage2 }, A, { chatId: "one", messageId: "huge" }))), ["huge"]);
});

test("a turn-finished note after the last readable message is not 'more', and another chat's attachments carry the hint that reads them from that chat", async (t) => {
  const note = { id: "end-note", role: "system", content: "", createdAt: at(5), status: "done",
    metadata: { appMessageSource: TURN_FINISHED_NOTE_SOURCE, turnFinishedNote: { messageId: "a1", participantId: "p1", participantLabel: "@taylor" } } } as ChatMessage;
  const withPicture = message("a1", 2, "see the picture", { metadata: { imageAttachments: [{ id: "img-1", filename: "shot.png", mimeType: "image/png", sizeBytes: 10, width: 1, height: 1, storageKey: "k", createdAt: at(2) }] } } as Partial<ChatMessage>);
  const storage = await storageWith(t, [chat("here", "Here", "/work/a", [message("h0", 0, "hello")]),
    chat("there", "Releases", "/work/a", [message("a0", 1, "question"), withPicture, note])]);
  const newest = valueOf(await readProjectChat({ storage }, A, { chatId: "there", limit: 10 }));
  assert.deepEqual(ids(newest), ["a0", "a1"]);
  assert.equal(newest.page.hasMoreAfter, false, "only the note lies after it, and it is not the member's to read");
  const hit = valueOf(await readProjectChat({ storage }, A, { chatId: "there", messageId: "a1", messagesAfter: 3 }));
  assert.equal(hit.page.hasMoreAfter, false);
  const text = JSON.stringify(hit.messages);
  assert.ok(text.includes("shot.png"), "the picture is named");
  const picture = (hit.messages[0] as { imageAttachments: { readTool: string; readArguments: Record<string, string> }[] }).imageAttachments[0]!;
  assert.equal(picture.readTool, "app_chat_read_attachment");
  assert.deepEqual(picture.readArguments, { attachmentId: "img-1", conversationId: "there" }, "the hint names the chat the picture is in");
  // Another project's chat: the picture is named, with no hint to read it (attachments are not read across projects).
  const elsewhere = await storageWith(t, [chat("far", "Far", "/work/b", [withPicture])]);
  const far = valueOf(await readProjectChat({ storage: elsewhere }, A, { chatId: "far", messageId: "a1" }));
  const farPicture = (far.messages[0] as { imageAttachments: Record<string, unknown>[] }).imageAttachments[0]!;
  assert.deepEqual([farPicture.filename ?? farPicture.name, "readTool" in farPicture, "readArguments" in farPicture], ["shot.png", false, false]);
  // A chat with no project is another project for a chat of one, and its own for a chat with none.
  const loose = await storageWith(t, [chat("loose", "Loose", undefined, [withPicture])]);
  const fromProject = valueOf(await readProjectChat({ storage: loose }, A, { chatId: "loose", messageId: "a1" }));
  assert.equal("readTool" in (fromProject.messages[0] as { imageAttachments: Record<string, unknown>[] }).imageAttachments[0]!, false);
  const fromLoose = valueOf(await readProjectChat({ storage: loose }, {}, { chatId: "loose", messageId: "a1" }));
  assert.deepEqual((fromLoose.messages[0] as { imageAttachments: { readArguments: Record<string, string> }[] }).imageAttachments[0]!.readArguments, { attachmentId: "img-1", conversationId: "loose" });
});
