import assert from "node:assert/strict";
import test from "node:test";
import { chatNewsAtOf } from "../../shared/chatLastMessage";
import { NOTHING_NEW, withoutNothingNew, withoutNothingNewYet } from "../../shared/nothingNew";
import type { ChatMessage, ChatParticipant, Conversation } from "../../shared/types";
import { chatParts } from "./chat/test/chatParts";
import { mainActor, waitFor } from "./chat/test/mainSessionFixtures";
import { requestBy, scenario, settle, type Reply } from "./chat/test/ownRequestFixtures";
import { followUpAnswerFor } from "./chat/requests/requestAnswers";
import { NOTHING_NEW_NOTE, owesAnswer } from "./chat/turns/nothingNewTurns";

// The main session ends a turn that has nothing new for the User without a
// message (the User, 2026-12-26): the reply keeps only "Worked for …" and
// whose message it handled, and the chat has no news.

const newsOf = (conversation: Conversation) => chatNewsAtOf(conversation.metadata, conversation.messages, (message) => message);

/** A task answered by the worker and told by the main session, then a follow-up the main session answers with `answer`. */
async function followedUp(answer: Reply) {
  const { service, storage, runs } = scenario({ worker: async () => ({ ok: true, content: "First answer." }), answer: async () => answer });
  await service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "turn-main", runId: "run-main" }), { requests: [{ target: "worker", prompt: "Build it." }] });
  await waitFor(() => Boolean(requestBy(storage.current, "main-id")?.batch.autoResumeMessageId));
  await settle();
  const told = storage.current.messages.find((message: ChatMessage) => message.content === "Noted.")!;
  const newsBefore = newsOf(storage.current);
  const first = storage.current.messages.find((message: ChatMessage) => message.content === "First answer.")!;
  const followUp = { id: "follow-up", role: "participant", participantId: "worker-id", content: "Also done.", createdAt: new Date().toISOString(), status: "done",
    metadata: { sourceMessageId: first.id, requestAnswer: followUpAnswerFor(storage.current, first, { status: "done", metadata: {} } as ChatMessage) } } as ChatMessage;
  const parts = chatParts(service);
  const live = await parts.store.requireChat(storage.current.id);
  await parts.store.saveChatChange(live, () => { live.messages.push(followUp); });
  const replyOf = () => storage.current.messages.find((message: ChatMessage) => message.participantId === "main-id" && message.status !== "pending" &&
    storage.current.messages.some((line: ChatMessage) => line.metadata?.followUpWake && line.id === message.metadata?.sourceMessageId));
  await waitFor(() => Boolean(replyOf()));
  await settle();
  return { told, reply: replyOf()!, newsBefore, conversation: storage.current as Conversation, run: runs.filter((run) => run.prompt.includes("added to its answer")).at(-1)! };
}

test("a follow-up with nothing new for the User ends without a message and leaves the chat with no news", async () => {
  const { told, reply, newsBefore, conversation, run } = await followedUp({ ok: true, content: `\`${NOTHING_NEW}\`` });
  assert.ok(run.prompt.includes(NOTHING_NEW_NOTE), "it is told that it may");
  assert.deepEqual([told.metadata?.handledMemberIds, told.metadata?.nothingNew], [["worker-id"], undefined], "the first answer was told");
  assert.deepEqual([reply.status, reply.content, reply.metadata?.nothingNew, reply.metadata?.handledMemberIds], ["done", "", true, ["worker-id"]]);
  assert.equal(JSON.stringify(conversation.messages).includes(NOTHING_NEW), false, "the words are kept nowhere");
  assert.equal(newsOf(conversation), newsBefore);
  const requests = conversation.messages.filter((message) => message.metadata?.participantRequest);
  assert.deepEqual([requests.length, newsOf({ ...conversation, messages: requests })], [1, undefined], "the task it gave was none either");
});

test("one with something to say is told, and is news", async () => {
  const { reply, newsBefore, conversation } = await followedUp({ ok: true, content: "The build failed." });
  assert.deepEqual([reply.content, reply.metadata?.nothingNew, reply.metadata?.handledMemberIds], ["The build failed.", undefined, ["worker-id"]]);
  assert.ok(newsOf(conversation)! > newsBefore!);
});

test("a member's question and the User's message always get an answer: the main session is not told it may stay silent", async () => {
  const { service, storage, runs } = scenario({
    worker: async (turn, _prompt, ask) => {
      if (turn === 1) await ask("main", "Red or blue?");
      return { ok: true, content: "Waiting." };
    }
  });
  await service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "turn-main", runId: "run-main" }), { requests: [{ target: "worker", prompt: "Pick a color." }] });
  await waitFor(() => runs.some((run) => run.prompt.includes("Red or blue?") && run.participant.id === "main-id"));
  await service.sendMessage({ conversationId: storage.current.id, content: "How is it going?" });
  await waitFor(() => runs.some((run) => run.prompt.includes("How is it going?") && run.participant.id === "main-id"));
  await settle();
  const asked = runs.filter((run) => run.participant.id === "main-id" && /Red or blue\?|How is it going\?/.test(run.prompt) && !run.prompt.includes("Auto-resumed"));
  assert.equal(asked.length >= 2, true);
  assert.deepEqual(asked.filter((run) => run.prompt.includes(NOTHING_NEW)), []);
});

test("the User's words are owed an answer, also in a turn a scheduled task's post joins; a reply the CLI starts itself is not", async () => {
  const { service, storage } = scenario({ worker: async () => ({ ok: true, content: "Done." }), answer: async () => ({ ok: true, content: NOTHING_NEW }) });
  await service.sendMessage({ conversationId: storage.current.id, content: "How is it going?" });
  const last = () => storage.current.messages.filter((message: ChatMessage) => message.participantId === "main-id").at(-1) as ChatMessage;
  await waitFor(() => last()?.status === "error");
  assert.match(last().content, /ended without an answer/);
  assert.equal(last().metadata?.nothingNew, undefined);

  const main = (storage.current.metadata.participants as ChatParticipant[]).find((item) => item.id === "main-id")!;
  const post = { id: "post", role: "script", content: "All green.", createdAt: "", status: "done", metadata: {} } as ChatMessage;
  assert.deepEqual([[], [last().metadata!.runId!]].map((runIds) => owesAnswer(storage.current, main, [post], runIds)), [false, true]);

  chatParts(service).selfResumedTurns.handleSelfResumedTurn(storage.current.id, "main-id", { attach: async () => ({ participant: main, ok: true, content: NOTHING_NEW }) } as never);
  await waitFor(() => last().status === "done");
  assert.deepEqual([last().content, last().metadata?.nothingNew], ["", true]);
});

test("the words are taken out wherever they end a text, and never flash while they are written", () => {
  for (const [written, shown] of [[NOTHING_NEW, ""], [`Checked.\n\n${NOTHING_NEW}`, "Checked."], [`All quiet. "${NOTHING_NEW}".`, "All quiet."], ["See [[file.md]]", "See [[file.md]]"]]) {
    assert.equal(withoutNothingNew(written!), shown);
  }
  for (let length = 1; length <= NOTHING_NEW.length; length += 1) {
    assert.equal(withoutNothingNewYet(`Checked.\n\n${NOTHING_NEW.slice(0, length)}`), "Checked.");
  }
  assert.equal(withoutNothingNewYet("- [ ] a task"), "- [ ] a task");
});
