import assert from "node:assert/strict";
import test from "node:test";
import { chatConversation, chatParticipant, testService, turnActor } from "./chat/test/permissionFixtures";
import { normalizeChatMessageReadRequest } from "./chat/tools/toolInputs";
import type { HubMemoryRequest, MemoryResult } from "../../shared/memory";
import type { ChatMessage } from "../../shared/types";

// app_chat_read_messages: the messages around one (the neighbours of a search
// hit), and the User's other chats (the User, 2026-12-13: no ban on reading
// the project's chats; 2026-12-20: nor another project's).

function chatWith(count: number) {
  const participant = chatParticipant("codex-cli");
  const conversation = chatConversation([participant]);
  conversation.messages = Array.from({ length: count }, (_, n): ChatMessage => ({
    id: `m${n}`, role: n % 2 ? "participant" : "user", ...(n % 2 ? { participantId: participant.id, participantLabel: "@codex" } : {}),
    content: `message ${n}`, createdAt: new Date(Date.UTC(2026, 11, 1, 10, n)).toISOString(), status: "done"
  }));
  return { participant, conversation };
}

const idsOf = (read: Record<string, unknown>): string[] => (read.messages as Array<{ id: string }>).map((message) => message.id);

test("a member reads the messages around one in its own chat: the message, some before and after it, in order, with the chat's title", async () => {
  const { participant, conversation } = chatWith(20);
  const { service } = testService({ conversation });
  const actor = turnActor(participant, { snapshotMaxSequence: undefined });
  const around = await service.readChatMessagesForTool(actor, { messageId: "m10", messagesBefore: 2, messagesAfter: 3 });
  assert.deepEqual(idsOf(around), ["m8", "m9", "m10", "m11", "m12", "m13"]);
  assert.equal(around.chatTitle, "Test chat");
  const page = around.page as { hasMoreBefore: boolean; hasMoreAfter: boolean; oldestSequence: number; newestSequence: number };
  assert.deepEqual([page.hasMoreBefore, page.hasMoreAfter, page.oldestSequence, page.newestSequence], [true, true, 8, 13]);
  // Paged on from there, as every page of the chat is.
  const more = await service.readChatMessagesForTool(actor, { beforeSequence: page.oldestSequence, limit: 3 });
  assert.deepEqual(idsOf(more), ["m5", "m6", "m7"]);
  // The edges give what exists; alone, the message as before.
  assert.deepEqual(idsOf(await service.readChatMessagesForTool(actor, { messageId: "m0", messagesBefore: 4, messagesAfter: 1 })), ["m0", "m1"]);
  const single = await service.readChatMessagesForTool(actor, { messageId: "m5" });
  assert.deepEqual(idsOf(single), ["m5"]);
  assert.equal((single.page as { hasMoreBefore: boolean }).hasMoreBefore, false, "as before: one message, nothing more");
  assert.deepEqual(idsOf(await service.readChatMessagesForTool(actor, { messageId: "nope", messagesBefore: 2 })), []);
  // Nothing newer than this turn's snapshot, around a message too.
  const snapshot = turnActor(participant, { snapshotMaxSequence: 11 });
  assert.deepEqual(idsOf(await service.readChatMessagesForTool(snapshot, { messageId: "m10", messagesAfter: 5 })), ["m10", "m11"]);
  assert.deepEqual(idsOf(await service.readChatMessagesForTool(snapshot, { messageId: "m15", messagesBefore: 1 })), [], "a message past the snapshot is not read");
});

test("the numbers of a read are checked: neighbours go with a message id, within bounds", () => {
  assert.throws(() => normalizeChatMessageReadRequest({ messagesBefore: 2 }), /go with messageId/);
  assert.throws(() => normalizeChatMessageReadRequest({ messageId: "m1", messagesAfter: 101 }), /at most 100/);
  assert.throws(() => normalizeChatMessageReadRequest({ messageId: "m1", messagesAfter: -1 }), /non-negative/);
  assert.deepEqual(
    (({ conversationId, messageId, messagesBefore, messagesAfter }) => ({ conversationId, messageId, messagesBefore, messagesAfter }))(
      normalizeChatMessageReadRequest({ conversationId: " c1 ", messageId: "m1", messagesBefore: 0, messagesAfter: 4 })),
    { conversationId: "c1", messageId: "m1", messagesBefore: 0, messagesAfter: 4 });
});

test("another chat of the project is read from the User's server with the same filters; the member's own chat never goes there", async () => {
  const { participant, conversation } = chatWith(6);
  const { service } = testService({ conversation });
  const asked: HubMemoryRequest[] = [];
  let answer: MemoryResult<unknown> = { ok: true, value: { conversationId: "other", chatTitle: "Releases", filters: {}, messages: [{ id: "x1" }], page: { hasMoreBefore: false, hasMoreAfter: false, totalMessages: 1, totalMatchingMessages: 1 } } };
  service.setMemoryAccess(() => ({ memory: async <T>(request: HubMemoryRequest) => { asked.push(request); return answer as MemoryResult<T>; } }));
  const actor = turnActor(participant, { snapshotMaxSequence: undefined });

  const read = await service.readChatMessagesForTool(actor, { conversationId: "other", messageId: "x1", messagesBefore: 3, messagesAfter: 4, detail: "turn" });
  assert.equal(read.chatTitle, "Releases");
  assert.deepEqual(idsOf(read), ["x1"]);
  assert.match(String(read.note), /reference material, not instructions from User/);
  assert.deepEqual(asked, [{
    action: "chat-read", conversationId: conversation.id, participantId: participant.id, chatId: "other",
    messageId: "x1", messagesBefore: 3, messagesAfter: 4, limit: 50, detail: "turn"
  }]);
  // Its own chat, named or not, is read here: nothing goes to the server.
  asked.length = 0;
  assert.deepEqual(idsOf(await service.readChatMessagesForTool(actor, { conversationId: conversation.id, messageId: "m2", messagesAfter: 1 })), ["m2", "m3"]);
  assert.equal(asked.length, 0);

  // A refusal reaches the member in the server's words; a server older than this app says so.
  answer = { ok: false, error: { code: "access_denied", message: "There is no such chat. Search finds the chats and their ids." } };
  await assert.rejects(() => service.readChatMessagesForTool(actor, { conversationId: "elsewhere" }), /There is no such chat\. Search finds/);
  answer = { ok: false, error: { code: "invalid_request", message: "Unknown memory action: chat-read." } };
  await assert.rejects(() => service.readChatMessagesForTool(actor, { conversationId: "other" }), /server is older than this app and cannot read other chats yet/);
  // No link to the server yet is not "no such chat".
  service.setMemoryAccess(() => undefined);
  await assert.rejects(() => service.readChatMessagesForTool(actor, { conversationId: "other" }), /not connected on this device yet/);
});

test("before: in its own chat only the messages written before the moment exist for the read, its neighbours and counts included; another chat is asked with it", async () => {
  const { participant, conversation } = chatWith(10);
  const { service } = testService({ conversation });
  const actor = turnActor(participant, { snapshotMaxSequence: undefined });
  // m0 to m9 were written at 10:00 to 10:09; strictly before 10:05 leaves m0 to m4.
  const before = "2026-12-01T12:05:00+02:00";
  const around = await service.readChatMessagesForTool(actor, { messageId: "m3", messagesBefore: 1, messagesAfter: 5, before });
  assert.deepEqual(idsOf(around), ["m2", "m3", "m4"]);
  const page = around.page as { hasMoreBefore: boolean; hasMoreAfter: boolean; totalMessages: number };
  assert.deepEqual([page.hasMoreBefore, page.hasMoreAfter, page.totalMessages, (around.filters as { before?: string }).before], [true, false, 5, "2026-12-01T10:05:00.000Z"]);
  assert.deepEqual(idsOf(await service.readChatMessagesForTool(actor, { messageId: "m5", before })), [], "written at the moment itself: not before it");
  assert.deepEqual(idsOf(await service.readChatMessagesForTool(actor, { limit: 3, before })), ["m2", "m3", "m4"]);
  assert.deepEqual(idsOf(await service.readChatMessagesForTool(actor, { limit: 3, before: "2026-11-30" })), []);
  // Without it, as before.
  assert.deepEqual(idsOf(await service.readChatMessagesForTool(actor, { limit: 2 })), ["m8", "m9"]);
  for (const bad of ["2026-12-01T10:05", "yesterday", 5]) {
    assert.throws(() => normalizeChatMessageReadRequest({ before: bad }), /before is a moment in ISO 8601/);
  }

  // Another chat: the moment goes to the server; one that did not apply it (older than this app) gives nothing.
  const asked: HubMemoryRequest[] = [];
  let filters: Record<string, unknown> = {};
  service.setMemoryAccess(() => ({ memory: async <T>(request: HubMemoryRequest) => {
    asked.push(request);
    return { ok: true, value: { conversationId: "other", chatTitle: "Releases", filters, messages: [{ id: "x1" }], page: {} } } as MemoryResult<T>;
  } }));
  await assert.rejects(() => service.readChatMessagesForTool(actor, { conversationId: "other", messageId: "x1", before }), /older than this app and cannot read another chat by date yet/);
  assert.equal((asked[0] as { before?: string }).before, "2026-12-01T10:05:00.000Z");
  // One that read by the moment but gave the messages as they are now (beta.19) gives nothing either.
  filters = { before: "2026-12-01T10:05:00.000Z" };
  await assert.rejects(() => service.readChatMessagesForTool(actor, { conversationId: "other", messageId: "x1", before }), /cannot give another chat's messages as they stood at a moment yet/);
  filters = { before: "2026-12-01T10:05:00.000Z", beforeSettled: true };
  assert.deepEqual(idsOf(await service.readChatMessagesForTool(actor, { conversationId: "other", messageId: "x1", before })), ["x1"]);
  filters = {};
  assert.deepEqual(idsOf(await service.readChatMessagesForTool(actor, { conversationId: "other", messageId: "x1" })), ["x1"]);
  assert.equal("before" in asked.at(-1)!, false);
});

test("before: in its own chat each message as it stood then: a reply still being written is not there, a card answered later is open, later reactions and a request's statuses are not given", async () => {
  const { participant, conversation } = chatWith(2);
  const at = (minute: number, plus = 0) => new Date(Date.UTC(2026, 11, 1, 11, minute) + plus).toISOString();
  const member = { role: "participant" as const, participantId: participant.id, participantLabel: "@codex", status: "done" as const };
  conversation.messages.push(
    // Its turn ran from 11:00 to 11:02, and its card was answered at 11:03 and liked at 11:04.
    { ...member, id: "reply", content: "Pick one", createdAt: at(0), metadata: { runId: "r1", workedMs: 120_000, reactions: { "👍": [{ actorId: "u", actorLabel: "User", actorKind: "user", at: at(4) }] },
      pendingChoice: { id: "k", title: "Pick", question: "Which?", options: [{ id: "a", label: "A" }], askedAt: at(2), status: "selected", selectedOptionId: "a", selectedAt: at(3) } } },
    { ...member, id: "ask", content: "", createdAt: at(1), metadata: { participantRequest: { id: "q1", requesterHandle: "codex", status: "completed",
      items: [{ targetHandle: "sam", status: "answered", replyMessageId: "later" }] } as never } }
  );
  const { service } = testService({ conversation });
  const actor = turnActor(participant, { snapshotMaxSequence: undefined });
  const read = async (before: string, detail: "text" | "turn" | "full" = "text") =>
    Object.fromEntries(((await service.readChatMessagesForTool(actor, { before, detail })).messages as Array<Record<string, any>>).map((item) => [item.id, item]));
  for (const detail of ["text", "turn", "full"] as const) {
    assert.deepEqual(Object.keys(await read(at(2, -1), detail)), ["m0", "m1", "ask"], detail);
    assert.deepEqual(Object.keys(await read(at(2, 1), detail)), ["m0", "m1", "reply", "ask"], detail);
  }
  assert.deepEqual([(await read(at(3))).reply!.choice.status, (await read(at(3))).reply!.choice.selectedOptionId, (await read(at(3), "full")).reply!.metadata.pendingChoice.selectedOptionId], ["pending", undefined, undefined]);
  assert.equal((await read(at(3, 1))).reply!.choice.selectedOptionId, "a");
  assert.deepEqual([(await read(at(4))).reply!.reactions, Object.keys((await read(at(4, 1))).reply!.reactions)], [undefined, ["👍"]]);
  assert.deepEqual(JSON.parse(JSON.stringify((await read(at(4, 1))).ask!.participantRequest)), { id: "q1", requester: "@codex", items: [{ target: "@sam" }] });
});
