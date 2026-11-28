import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { chatMessageTurnText } from "../../shared/interimPosts";
import type { ChatMessage } from "../../shared/types";
import { cappedTaskReplyRecords, REQUEST_REPLY_TEXT_MAX_CHARS, requesterReplyText } from "./chat/requests/delegationGroups";
import { participantRequestReplyIdsFor } from "./chat/requests/requestRecords";
import { promptContextBlock, promptContextRecordsAfterPointer } from "./chat/turns/promptContextRecords";
import { chatParticipant, selfCompactingChat, waitFor } from "./chat/test/compactionFixtures";

const ASKS = { permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestParticipants: "allow" }) };

const STATUS = "Status: reading the request path.\n\n";
const REPORT = "Report: the cause is the reply giving only its final text.\n- Fixed in requestRecords.\n- Tests pass.";
const FINAL = "The fix is pushed; the full report is above.";

/** A member that writes its report between its steps and ends on a line
 *  pointing back at it, as members did on 2026-11-29; its requester asks
 *  it once and reads the reply when it is resumed. */
function reportChat() {
  const asker = chatParticipant({ id: "asker", handle: "asker", kind: "codex-cli", ...ASKS });
  const bystander = chatParticipant({ id: "bystander", handle: "bystander", kind: "codex-cli" });
  const results: Record<string, any> = {};
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "claude-code" },
    others: [asker, bystander],
    turn: async ({ participantId, actor, service, call, options }) => {
      if (participantId === "bystander") return "Hi.";
      if (participantId === "asker") {
        if (call === 1) results.asked = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Find the cause" }] });
        return call === 1 ? "Asked." : "Noted.";
      }
      const output = options.onOutput as ((event: Record<string, unknown>) => void) | undefined;
      output?.({ kind: "text", text: STATUS, cumulative: STATUS });
      output?.({ kind: "tool", text: `Using Bash\n${"x".repeat(5_000)}\n`, activityKind: "command", activityStatus: "started" });
      output?.({ kind: "text", text: REPORT, cumulative: `${STATUS}${REPORT}` });
      output?.({ kind: "tool", text: "Using app_chat_request_compaction\n", activityKind: "command", activityStatus: "started" });
      output?.({ kind: "text", text: `\n\n${FINAL}`, cumulative: `${STATUS}${REPORT}\n\n${FINAL}` });
      return FINAL;
    }
  });
  return { chat, results };
}

test("a member's report written between its steps reaches its requester whole, as text without the steps", async () => {
  const { chat, results } = reportChat();
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "ask-run", content: "@asker ask worker" });
  await waitFor(() => chat.prompts.filter((item) => item.participantId === "asker").length === 2, 8_000);

  const reply = chat.storage.current.messages.find((message: ChatMessage) => message.participantId === "worker" && message.status === "done") as ChatMessage;
  assert.equal(reply.content, FINAL, "the reply's final text is the pointer alone");
  assert.ok((reply.metadata?.activityEvents?.length ?? 0) > 0, "its steps are kept with it");

  // The requester's resumed turn reads the report, not only the pointer, and no step.
  const resumed = chat.prompts.filter((item) => item.participantId === "asker")[1]!.prompt;
  assert.ok(resumed.includes("Report: the cause is the reply giving only its final text."), resumed);
  assert.ok(resumed.includes("Status: reading the request path."));
  assert.ok(resumed.includes(FINAL));
  assert.ok(!resumed.includes("x".repeat(100)), "the steps' output is not in it");
  assert.equal(resumed.split(FINAL).length - 1, 1, "the final text once");

  // The request's status for that request gives the reply whole; the list of
  // recent requests its final text and how long the whole one is.
  const requestId = String(results.asked.requestId);
  const one = await chat.service.participantRequestStatusForTool(askerActor(chat), { requestId }) as any;
  assert.equal(one.requests[0].items[0].reply, `${STATUS}${REPORT}\n\n${FINAL}`);
  assert.equal(one.requests[0].items[0].replyTurnChars, undefined);
  const recent = await chat.service.participantRequestStatusForTool(askerActor(chat), {}) as any;
  assert.equal(recent.requests[0].items[0].reply, FINAL);
  assert.equal(recent.requests[0].items[0].replyTurnChars, `${STATUS}${REPORT}\n\n${FINAL}`.length);
  assert.match(recent.note, /Pass requestId/);

  // Reading the reply costs about what its words weigh: no steps, no stored metadata.
  const read = await chat.service.readChatMessagesForTool(askerActor(chat), { messageId: reply.id }) as any;
  const message = read.messages[0];
  assert.equal(message.content, FINAL);
  assert.equal(message.turnTextChars, `${STATUS}${REPORT}\n\n${FINAL}`.length);
  assert.equal(message.metadata, undefined);
  assert.equal(message.turnText, undefined);
  assert.equal(message.threadId, reply.metadata?.threadId);
  assert.ok(JSON.stringify(message).length < 1_000, `small: ${JSON.stringify(message).length}`);
  const turn = (await chat.service.readChatMessagesForTool(askerActor(chat), { messageId: reply.id, detail: "turn" }) as any).messages[0];
  assert.equal(turn.turnText, `${STATUS}${REPORT}\n\n${FINAL}`);
  assert.equal(turn.metadata, undefined);
  const full = (await chat.service.readChatMessagesForTool(askerActor(chat), { messageId: reply.id, detail: "full" }) as any).messages[0];
  assert.ok(full.metadata.activityEvents.length > 0, "every stored detail when asked for");
  assert.equal(full.metadata.processingTranscript.content, `${STATUS}${REPORT}\n\n${FINAL}`);
  await assert.rejects(chat.service.readChatMessagesForTool(askerActor(chat), { detail: "everything" }), /detail must be/);
});

function askerActor(chat: ReturnType<typeof reportChat>["chat"]): any {
  return {
    conversationId: chat.conversation.id,
    participantId: "asker",
    roleConfigId: chat.storage.current.metadata.participants.find((member: any) => member.id === "asker").roleConfigId,
    roleConfigVersion: 1,
    capabilities: ["participants.request"]
  };
}

test("another member reading the chat gets a reply's final text, not the whole turn of a request it did not make", async () => {
  const { chat } = reportChat();
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "ask-run", content: "@asker ask worker" });
  await waitFor(() => chat.prompts.filter((item) => item.participantId === "asker").length === 2, 8_000);
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  const messages = chat.storage.current.messages as ChatMessage[];
  const reply = messages.find((message) => message.participantId === "worker" && message.status === "done")!;
  const records = [{ message: reply, sequence: messages.indexOf(reply) }];
  const scope = { type: "timeline" } as const;
  const policy = { mode: "all_unseen" } as const;
  assert.deepEqual([...participantRequestReplyIdsFor(messages, "asker")], [reply.id], "the asker's request's reply");
  assert.deepEqual([...participantRequestReplyIdsFor(messages, "bystander")], [], "none for a member that asked nothing");
  const asker = promptContextBlock(scope, policy, records, 0, undefined, "n1", participantRequestReplyIdsFor(messages, "asker"));
  const bystander = promptContextBlock(scope, policy, records, 0, undefined, "n1", participantRequestReplyIdsFor(messages, "bystander"));
  assert.ok(asker.includes(REPORT) && asker.includes(FINAL));
  assert.ok(bystander.includes(FINAL), "it reads the reply");
  assert.ok(!bystander.includes(REPORT), "as its final text, not the request's whole turn");
});

test("a reply's turn text puts its posts where they were made and ends with its final text once", () => {
  const message = {
    content: "Done.",
    metadata: {
      processingTranscript: { content: "Looking.\n\nFound it.\n\nDone.", capturedAt: "t", originalLength: 26 },
      interimPosts: [{ id: "p1", content: "Posted after looking.", createdAt: "t", afterContentLength: "Looking.".length }]
    }
  } as Pick<ChatMessage, "content" | "metadata">;
  assert.equal(chatMessageTurnText(message), "Looking.\n\nPosted after looking.\n\nFound it.\n\nDone.");
  // A final text the streamed text does not end with is added after it.
  assert.equal(chatMessageTurnText({ content: "Other end.", metadata: { processingTranscript: { content: "Looking.", capturedAt: "t", originalLength: 8 } } }), "Looking.\n\nOther end.");
  // No streamed text: the reply's words (posts, then its final text).
  assert.equal(chatMessageTurnText({ content: "Only this.", metadata: { interimPosts: [{ id: "p", content: "Post.", createdAt: "t" }] } }), "Post.\n\nOnly this.");
  // A kept end of a very long turn: offsets count from the whole text.
  assert.equal(chatMessageTurnText({
    content: "End.",
    metadata: {
      processingTranscript: { content: "tail text.\n\nEnd.", capturedAt: "t", originalLength: 1_000, retainedStart: 984, truncated: true },
      interimPosts: [{ id: "p", content: "Post.", createdAt: "t", afterContentLength: 994 }]
    }
  }), "tail text.\n\nPost.\n\nEnd.");
});

test("a combined resume cuts a long turn's text from its start, keeping its result at the end", () => {
  const head = "h".repeat(20_000);
  const records = cappedTaskReplyRecords([{
    sequence: 1,
    message: {
      id: "reply-long", role: "participant", participantId: "worker", content: FINAL, createdAt: "t", status: "done",
      metadata: { processingTranscript: { content: `${head}\n\n${REPORT}\n\n${FINAL}`, capturedAt: "t", originalLength: 1 } }
    } as ChatMessage
  }]);
  const content = records[0]!.message.content;
  assert.ok(content.includes(REPORT) && content.endsWith(FINAL), "the result is kept");
  assert.match(content, /^\(Its first \d+ characters are cut; read them with app_chat_read_messages, messageId reply-long, detail "turn"\.\)/);
  assert.ok(content.length <= 12_200, `cut to the reply cap: ${content.length}`);
  assert.equal(chatMessageTurnText(records[0]!.message), content.trim(), "read as it was cut, once");
});

test("a reply its requester reads on its own is cut from its start past 32,000 characters, keeping its result and saying where the rest is", () => {
  const head = "h".repeat(2_000_000 - 200);
  const message = {
    id: "reply-huge", content: FINAL,
    metadata: { processingTranscript: { content: `${head}\n\n${REPORT}\n\n${FINAL}`, capturedAt: "t", originalLength: 2_000_000 } }
  } as Pick<ChatMessage, "id" | "content" | "metadata">;
  const text = requesterReplyText(message);
  assert.ok(text.length <= REQUEST_REPLY_TEXT_MAX_CHARS + 200, `capped: ${text.length}`);
  assert.ok(text.endsWith(`${REPORT}\n\n${FINAL}`), "its result kept");
  assert.match(text, /^\(Its first \d+ characters are cut; read them with app_chat_read_messages, messageId reply-huge, detail "turn"\.\)/);
  const cut = Number(/first (\d+) characters/.exec(text)![1]);
  assert.equal(cut + text.slice(text.indexOf("…") + 1).length, `${head}\n\n${REPORT}\n\n${FINAL}`.length, "the count says exactly what is left out");
  // A short one is whole.
  assert.equal(requesterReplyText({ id: "r", content: "Done.", metadata: { processingTranscript: { content: "Looked.\n\nDone.", capturedAt: "t", originalLength: 14 } } }), "Looked.\n\nDone.");
  // A final text with Windows line ends is still the end of the turn's text, not added again.
  assert.equal(chatMessageTurnText({ content: "Line 1\r\nLine 2", metadata: { processingTranscript: { content: "Look.\r\n\r\nLine 1\r\nLine 2", capturedAt: "t", originalLength: 1 } } }), "Look.\n\nLine 1\nLine 2");
});

test("a requester whose target still runs reads only the target's posts so far, never its unfinished text", () => {
  const reply = {
    id: "reply-running", role: "participant", participantId: "worker", participantLabel: "@worker", content: "", createdAt: "2026-01-01T00:00:00.000Z", status: "pending",
    metadata: {
      processingTranscript: { content: "Half-written thought", capturedAt: "t", originalLength: 20 },
      interimPosts: [{ id: "p", content: "Found the cause.", createdAt: "2026-01-01T00:00:01.000Z" }]
    }
  } as ChatMessage;
  const records = promptContextRecordsAfterPointer([reply], { type: "timeline" }, undefined, "other-trigger");
  assert.equal(records.length, 1);
  const block = promptContextBlock({ type: "timeline" }, { mode: "all_unseen" }, records, 0, undefined, "n1", new Set(["reply-running"]));
  assert.ok(block.includes("Found the cause."));
  assert.ok(!block.includes("Half-written thought"), block);
});
