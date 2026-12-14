import assert from "node:assert/strict";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import { chatViewFor } from "../../shared/mainSession";
import type { ChatMessage, ChatParticipant, Conversation, ParticipantConfig } from "../../shared/types";
import { NOW, chatConversation, chatParticipant, clone, installedChatAgents, testService, waitFor } from "./chat/test/permissionFixtures";

// A chat made before the main session has none (no mainSessionParticipantId)
// and keeps the classic view with all its controls (the User, 2026-11-29 and
// 2026-12-14). What it asks of its members is pinned here on the members it
// actually starts.

const CODEX = chatParticipant("codex-cli");
const DREW = chatParticipant("claude-code");

function classicChat(participants: ChatParticipant[], metadata: Record<string, unknown> = {}): Conversation {
  const conversation = chatConversation(participants, metadata);
  assert.equal(chatViewFor(conversation.metadata), "classic", "a chat without a main session");
  return conversation;
}

function classicService(conversation: Conversation) {
  const started: string[] = [];
  const fixture = testService({
    conversation,
    agents: installedChatAgents(),
    run: async (participant: ParticipantConfig) => {
      started.push(participant.id);
      return { participant, ok: true, content: `Reply from ${participant.id}.`, durationMs: 1 };
    }
  });
  chatParts(fixture.service).chatHistory.ensureHistoryFiles = async () => fixture.tempRoot;
  const repliesOf = (participantId: string): ChatMessage[] => (fixture.storage.current as Conversation).messages
    .filter((message) => message.role === "participant" && message.participantId === participantId && message.status === "done");

  /** Sends as the classic composer does (no fixed target) and waits until
   *  every member it started has replied and the chat is idle. */
  async function send(content: string, startedCount: number): Promise<{ started: string[]; asked: string[] | undefined }> {
    const before = started.length;
    const repliesBefore = new Map([CODEX.id, DREW.id].map((id) => [id, repliesOf(id).length]));
    await fixture.service.sendMessage({ conversationId: conversation.id, content });
    await waitFor(() => started.length >= before + startedCount, 5_000);
    const now = started.slice(before);
    await waitFor(() => now.every((id) => repliesOf(id).length > (repliesBefore.get(id) ?? 0)), 5_000);
    await waitFor(() => fixture.service.liveRunIds().length === 0, 5_000);
    const sent = (fixture.storage.current as Conversation).messages.find((message) => message.role === "user" && message.content === content);
    assert.ok(sent, `"${content}" is posted`);
    return { started: started.slice(before), asked: sent.metadata?.askedParticipantIds };
  }

  return { ...fixture, started, send };
}

test("in a classic chat @handle asks only that member, not the first one, and two @handles ask both", async () => {
  const chat = classicService(classicChat([CODEX, DREW]));

  const toDrew = await chat.send("@drew please look at the logs", 1);
  assert.deepEqual(toDrew.started, [DREW.id], "the second member, named by its handle");
  assert.deepEqual(toDrew.asked, [DREW.id]);

  const toBoth = await chat.send("@codex @drew compare your answers", 2);
  assert.deepEqual([...toBoth.started].sort(), [CODEX.id, DREW.id].sort());
  assert.deepEqual(toBoth.asked, [CODEX.id, DREW.id]);
});

test("in a classic chat a message without @handle goes to the member that spoke last on the timeline", async () => {
  // shared/chatDeliveryPolicy.ts: without a main session, the newest member
  // that spoke on the timeline, then the Chat Assistant.
  const chat = classicService(classicChat([CODEX, DREW]));
  await chat.send("@drew please look at the logs", 1);

  const afterDrew = await chat.send("continue", 1);
  assert.deepEqual(afterDrew.started, [DREW.id], "drew replied last");
  assert.deepEqual(afterDrew.asked, [DREW.id]);

  await chat.send("@codex take it from here", 1);
  const afterCodex = await chat.send("continue", 1);
  assert.deepEqual(afterCodex.started, [CODEX.id], "codex replied last now");
});

test("a classic chat without members takes a message and starts nobody", async () => {
  const empty = classicChat([]);
  const chat = classicService(empty);

  const result = await chat.service.sendMessage({ conversationId: empty.id, content: "hello" });
  assert.deepEqual(result.warnings, []);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(chat.started, []);
  const sent = (chat.storage.current as Conversation).messages.find((message) => message.content === "hello");
  assert.equal(sent?.role, "user", "the message is in the chat");
  assert.equal(sent?.metadata?.askedParticipantIds, undefined, "asking nobody");
  assert.equal(chat.service.liveRunIds().length, 0);
});

test("in a classic chat a member whose Auto-watch the User turned off is not started after a restart", async () => {
  const watcher = { ...CODEX, autoWatch: true };
  const watching = classicChat([watcher, DREW], {
    participantWatchers: { [watcher.id]: { lastSeenMessageId: "user-message", wakeChainDepth: 0, updatedAt: NOW } }
  });
  const beforeQuit = classicService(watching);
  await beforeQuit.service.updateParticipantRuntime({ conversationId: watching.id, participantId: watcher.id, autoWatch: false });
  const savedOff = clone(beforeQuit.storage.current as Conversation);
  const savedWatcher = (savedOff.metadata.participants as ChatParticipant[]).find((participant) => participant.id === watcher.id);
  assert.equal(savedWatcher?.autoWatch, false, "the setting is saved with the chat");

  // After a restart: a new ChatService over what was saved. Another member's
  // reply, and any later evaluation, would wake a watcher.
  async function afterRestart(saved: Conversation): Promise<string[]> {
    const restarted = classicService(saved);
    const settled = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await waitFor(() => restarted.service.liveRunIds().length === 0, 5_000);
    };
    await restarted.send("@drew check the build", 1);
    await settled();
    await chatParts(restarted.service).autoWatch.runAutoWatchEvaluation(saved.id, "restart");
    await settled();
    return restarted.started;
  }

  assert.deepEqual(await afterRestart(watching), [DREW.id, watcher.id], "left on, it wakes for drew's reply");
  assert.deepEqual(await afterRestart(savedOff), [DREW.id], "turned off, nothing starts it");
});
