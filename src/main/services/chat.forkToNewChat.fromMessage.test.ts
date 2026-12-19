import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { StorageService } from "./storage";
import { FORK_FROM_HERE_COMPACTED, FORK_FROM_HERE_OUTDATED_MACHINE, forkFromMessagePoint, forkToNewChatSupportFromHello, lastMemberTurnEnd } from "../../shared/forkToNewChat";
import { sessionsViewNamesOf, sessionsViewText } from "../../shared/sessionsViewText";
import type { ChatMessage, Conversation } from "../../shared/types";
import { ASSISTANT, assertLineOnce, forkAndSend, oldChat, participantsOf, REVIEWER, testService, waitFor } from "./chat/test/forkFixtures";

// Fork from here (src/shared/forkToNewChat.ts forkFromMessagePoint): Fork to
// new chat cut at one message of the chat instead of the member's newest turn.

/** Her message to @reviewer, its reply, her next, its reply, a compaction of
 *  its session, her message to two members, a post written during a turn. */
function chatWithTurns(compacted = true, reviewer = REVIEWER): Conversation {
  const chat = oldChat([ASSISTANT, reviewer]);
  const at = (minute: number) => `2026-11-21T12:0${minute}:00.000Z`;
  const user = (id: string, minute: number, to: string[]) => ({ id, role: "user", content: `Ask ${id}.`, createdAt: at(minute), status: "done", metadata: { deliveryTargets: to } });
  const reply = (id: string, minute: number, metadata?: object) => ({ id, role: "participant", participantId: REVIEWER.id, content: id, createdAt: at(minute), status: "done", ...(metadata ? { metadata } : {}) });
  chat.messages = [
    user("u1", 0, [REVIEWER.id]), reply("r1", 1, { workedMs: 1_000, sessionCut: { sessionId: "src-cli-session", at: "a1" } }),
    user("u2", 2, [REVIEWER.id]), reply("r2", 3, { workedMs: 1_000, sessionCut: { sessionId: "src-cli-session", at: "a2" } }),
    ...(compacted ? [{ id: "c1", role: "system", content: "", createdAt: at(4), status: "done", metadata: { compaction: { participantId: REVIEWER.id, outcome: "completed" } } }] : []),
    user("u3", 5, [REVIEWER.id, ASSISTANT.id]), reply("p1", 6)
  ] as ChatMessage[];
  return chat;
}

test("Fork from here: what a message forks and where its copy ends, the same from the messages shown and from the whole chat saved", async () => {
  const chat = chatWithTurns();
  const r1 = { messageId: "r1", sessionCut: { sessionId: "src-cli-session", at: "a1" }, finishedAt: "2026-11-21T12:01:01.000Z" };
  assert.deepEqual(forkFromMessagePoint(chat.messages, "u1"), { participantId: REVIEWER.id, kind: "user", latest: true, compactedAfter: false }, "before its first turn");
  assert.deepEqual(forkFromMessagePoint(chat.messages, "r1"), { participantId: REVIEWER.id, kind: "reply", seen: r1, latest: false, compactedAfter: true });
  assert.deepEqual(forkFromMessagePoint(chat.messages, "u2"), { participantId: REVIEWER.id, kind: "user", seen: r1, latest: false, compactedAfter: true });
  assert.equal(forkFromMessagePoint(chat.messages, "r2")?.latest, true);
  for (const id of ["u3", "p1", "c1", "gone"]) assert.equal(forkFromMessagePoint(chat.messages, id), undefined, `${id}: not offered`);
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-fork-point-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  try {
    await storage.saveConversation(chat);
    for (const id of ["u1", "r1", "u2", "r2", "c1", "u3", "p1", "gone"]) {
      assert.deepEqual(await storage.conversationForkPoint(chat.id, id), forkFromMessagePoint(chat.messages, id), id);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const forkOf = (messageId?: string) => ({ participants: [], forkOf: { conversationId: "old-chat", participantId: REVIEWER.id, ...(messageId ? { messageId } : {}) } });

/** Its second turn went on in her next message's reply (turnContinues, as
 *  the part recorded where it stopped, mid-turn): that reply still running,
 *  or ended. */
function chatWithContinuedTurn(ended: boolean): Conversation {
  const chat = chatWithTurns(false);
  const [u1, r1, u2, r2] = chat.messages as [ChatMessage, ChatMessage, ChatMessage, ChatMessage];
  chat.messages = [u1, r1, u2, { ...r2, metadata: { turnContinues: true, sessionCut: { sessionId: "src-cli-session", at: "a2-mid" } } }, { ...u2, id: "u4" },
    { ...r2, id: "r4", ...(ended ? { metadata: { workedMs: 1_000, sessionCut: { sessionId: "src-cli-session", at: "a4" } } } : { status: "pending", metadata: undefined }) }];
  return chat;
}

test("a reply whose turn went on in the next message's ends no turn: Fork from here and Fork to new chat cut at the turn end before it, on the computer and her server", async () => {
  const r1 = { messageId: "r1", sessionCut: { sessionId: "src-cli-session", at: "a1" }, finishedAt: "2026-11-21T12:01:01.000Z" };
  const [running, ended] = [chatWithContinuedTurn(false), { ...chatWithContinuedTurn(true), id: "ended-chat" }];
  assert.equal(forkFromMessagePoint(ended.messages, "r2"), undefined, "not offered under the part that went on");
  assert.deepEqual(forkFromMessagePoint(ended.messages, "r4")?.seen?.sessionCut?.at, "a4", "offered under the reply that ended that turn");
  assert.deepEqual(forkFromMessagePoint(ended.messages, "u4"), { participantId: REVIEWER.id, kind: "user", seen: r1, latest: false, compactedAfter: false }, "her message that joined it: that turn left out");
  assert.deepEqual(lastMemberTurnEnd(running.messages, REVIEWER.id), r1, "Fork to new chat while its last reply still runs");
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-fork-continued-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  try {
    for (const chat of [running, ended]) {
      await storage.saveConversation(chat);
      assert.deepEqual(await storage.conversationLastTurnEnd(chat.id, REVIEWER.id), lastMemberTurnEnd(chat.messages, REVIEWER.id), chat.id);
      for (const id of ["r2", "u4", "r4"]) assert.deepEqual(await storage.conversationForkPoint(chat.id, id), forkFromMessagePoint(chat.messages, id), `${chat.id}: ${id}`);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  const copy = testService({ conversations: [running] });
  await forkAndSend(copy.service, copy.storage);
  assert.deepEqual(copy.runs[0]!.options.forkCut, { at: "a1" }, "the service's Fork to new chat");
  const { service } = testService({ conversations: [chatWithContinuedTurn(true)] });
  await assert.rejects(service.createConversation(forkOf("r2")), /can no longer be forked from/);
  assert.deepEqual(participantsOf((await service.createConversation(forkOf("u4"))).conversation)[0]!.forkOrigin?.seen, r1);
});

test("Fork from here of a member on a machine whose program would copy past the message is refused, its own hello flag; its Fork to new chat is not", async () => {
  assert.deepEqual([undefined, {}, { forkToNewChatSupported: true }, { exactForkCutSupported: true }].map((hello) => forkToNewChatSupportFromHello(hello, "codex-cli", "exactCut")),
    ["unknown", "outdated", "outdated", "supported"]);
  const { service } = testService({ conversations: [chatWithTurns(false, { ...REVIEWER, homeMachineId: "m-1" })] });
  service.setMachineForkToNewChatSupport((_machineId, _kind, feature) => feature === "exactCut" ? "outdated" : "supported");
  for (const id of ["u1", "r1"]) await assert.rejects(service.createConversation(forkOf(id)), (error: Error) => error.message.endsWith(FORK_FROM_HERE_OUTDATED_MACHINE), id);
  assert.equal(participantsOf((await service.createConversation(forkOf())).conversation)[0]!.forkOrigin?.handle, REVIEWER.handle);
});

test("Fork from here: refused at a turn Claude Code compacted after; before the member's first turn a clean session; earlier, a copy that ends there or none", async () => {
  const compacted = testService({ conversations: [chatWithTurns()] });
  await assert.rejects(compacted.service.createConversation(forkOf("r1")), (error: Error) => error.message.endsWith(FORK_FROM_HERE_COMPACTED));
  const clean = (await compacted.service.createConversation(forkOf("u1"))).conversation;
  assert.deepEqual(participantsOf(clean).map((member) => [member.kind, member.forkOrigin]), [["claude-code", undefined]], "the same member, a clean session");
  const { service, storage, runs } = testService({
    conversations: [chatWithTurns(false)],
    // The CLI cannot end the copy at that turn: no copy, then a clean start.
    run: async (participant, _prompt, options) => options.forkFromSessionId
      ? { participant, ok: false, content: "", error: "No message found", forkCopyFailed: true, forkCutMissed: "that reply is not in its session" }
      : { participant, ok: true, content: "Started clean.", durationMs: 1, sessionId: "clean-session" }
  });
  const fork = (await service.createConversation(forkOf("u2"))).conversation;
  assert.equal(participantsOf(fork)[0]!.forkOrigin?.exactCut, true);
  const mainId = String(fork.metadata.mainSessionParticipantId);
  await service.sendMessage({ conversationId: fork.id, runId: "run-1", content: "Go on.", targetParticipantIds: [mainId] });
  await waitFor(() => (storage.store.get(fork.id)?.messages ?? []).some((message) => message.participantId === mainId && message.status === "done"));
  assert.deepEqual(runs.map((run) => run.options.forkCut ?? null), [{ at: "a1", exact: true }, null], "never once more, whole");
  const line = "@main could not copy @reviewer's session up to the message you forked from (that reply is not in its session), so it starts a clean session.";
  await assertLineOnce(storage, fork.id, line, line, [service]);
  assert.equal(sessionsViewText(line, sessionsViewNamesOf(storage.store.get(fork.id))),
    "Could not copy the session up to the message you forked from (that reply is not in its session), so it starts a clean session.");
});
