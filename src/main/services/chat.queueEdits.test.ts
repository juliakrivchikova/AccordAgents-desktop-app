import assert from "node:assert/strict";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import type { ChatMessage } from "../../shared/types";
import { chatConversation, chatParticipant, testService, waitFor } from "./chat/test/permissionFixtures";

test("her queued message held for an edit waits with what was sent after it; saved, it goes with the new text, in order", async () => {
  const participant = chatParticipant("codex-cli");
  const conversation = chatConversation([participant]);
  const prompts: string[] = [];
  let releaseFirst!: () => void;
  const firstCanFinish = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant, prompt) => {
      prompts.push(prompt);
      if (prompts.length === 1) await firstCanFinish;
      return { participant: runParticipant, ok: true, content: `reply ${prompts.length}`, durationMs: 1, sessionId: `session-${prompts.length}` };
    }
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  const queued = (): ChatMessage[] => storage.current.messages.filter((message: ChatMessage) => message.role === "participant" && message.metadata?.turnQueued);
  await service.sendMessage({ conversationId: conversation.id, runId: "first-send", content: "@codex first" });
  await waitFor(() => prompts.length === 1);
  await service.sendMessage({ conversationId: conversation.id, runId: "second-send", content: "@codex second" });
  await waitFor(() => queued().length === 1);
  const second = queued()[0]!.metadata!.sourceMessageId!;
  const held = await service.editQueuedMessage({ conversationId: conversation.id, messageId: second, action: "hold" });
  assert.deepEqual(held, { ok: true, content: "@codex second" });
  await service.sendMessage({ conversationId: conversation.id, runId: "third-send", content: "@codex third" });
  await waitFor(() => queued().length === 2);
  releaseFirst();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(prompts.length, 1, "held: neither it nor what came after it goes");
  assert.deepEqual(await service.editQueuedMessage({ conversationId: conversation.id, messageId: second, action: "save", content: "@codex second, edited" }), { ok: true });
  await waitFor(() => prompts.length === 3);
  assert.match(prompts[1]!, /second, edited/);
  assert.match(prompts[2]!, /third/, "what was sent after it goes after it");
  assert.equal(storage.current.messages.find((message: ChatMessage) => message.id === second)?.content, "@codex second, edited");
  const taken = await service.editQueuedMessage({ conversationId: conversation.id, messageId: second, action: "hold" });
  assert.equal(taken.ok, false, "one a member took is not edited");
});
