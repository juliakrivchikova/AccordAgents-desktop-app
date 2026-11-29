import assert from "node:assert/strict";
import test from "node:test";
import { applyConversationUpdate } from "../../shared/conversationUpdates";
import { buildChatParticipantStatusMap } from "../../shared/chatRosterStatus";
import { readActiveRunIds } from "../../shared/chatRunState";
import { sessionsMembersWaitingOnOwnRequests, sessionsOwnRequestWaitLabel } from "../../shared/mainSessionView";
import type { ChatMessage, Conversation } from "../../shared/types";
import { chatParts } from "./chat/test/chatParts";
import { mainActor, member, waitFor } from "./chat/test/mainSessionFixtures";
import { itemOf, scenario, settle } from "./chat/test/ownRequestFixtures";

// A member whose turn ended while its own question to @y runs reads
// "Waiting for @y", not "Running" (the User's QA, 2026-11-29): @y's turn holds
// its copy of the chat from its start, when the member's run was still live,
// and saves it when its CLI reports a session id. That save must not bring
// the ended run back (ActiveRuns.liveRunStateOfMerge).

test("a run that ended stays ended when a turn that began before its end saves its own older copy of the chat", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let window: Conversation | undefined;
  let workerRunId: string | undefined;
  const { service, storage } = scenario({
    others: [member("y-id", "y", { kind: "claude-code", model: "sonnet" })],
    othersRun: async (_participant, runOptions) => {
      // Its CLI reports its session once the member that asked it has ended its turn.
      await waitFor(() => Boolean(workerRunId) && !readActiveRunIds(storage.current.metadata).includes(workerRunId!), 4000);
      runOptions.onSessionId("y-session-1");
      await held;
      return "LEMON";
    },
    worker: async (turn, _prompt, ask) => {
      if (turn === 1) {
        await ask("y", "Which fruit?");
        workerRunId = storage.current.messages.filter((message: ChatMessage) => message.participantId === "worker-id" && message.status === "pending").at(-1)?.metadata?.runId;
        return { ok: true, content: "I asked @y; I go on once it answers." };
      }
      return { ok: true, content: "FINAL: LEMON" };
    },
    onSnapshot: (_conversation, update) => { window = applyConversationUpdate(window, update).conversation; }
  });
  assert.equal((await service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "turn-main", runId: "run-main" }), { requests: [{ target: "worker", prompt: "Pick a fruit: ask @y first." }] })).ok, true);

  await waitFor(() => storage.current.metadata.participantSessions instanceof Array &&
    (storage.current.metadata.participantSessions as Array<{ participantId: string; sessionId?: string }>).some((session) => session.participantId === "y-id" && session.sessionId === "y-session-1"), 4000);
  await settle();
  assert.ok(workerRunId, "the worker's turn had a run");
  assert.ok(!readActiveRunIds(storage.current.metadata).includes(workerRunId!), "saved: the worker's ended run is not back");
  assert.equal(buildChatParticipantStatusMap(storage.current).get("worker-id"), undefined, "saved: the worker runs nothing");
  assert.equal(buildChatParticipantStatusMap(window).get("worker-id"), undefined, "the open chat: the worker runs nothing");
  assert.equal(buildChatParticipantStatusMap(window).get("y-id"), "running", "the open chat: @y still runs");
  const wait = sessionsMembersWaitingOnOwnRequests(window!.messages).get("worker-id");
  assert.ok(wait, "the open chat: the worker waits on its own question");
  assert.equal(sessionsOwnRequestWaitLabel(wait), "Waiting for @y");

  release();
  await waitFor(() => itemOf(storage.current, "main-id")?.status === "answered", 4000);
  await settle();
});

test("merging a flow's copy with the saved chat: a run ended here is dropped, a run live here is kept, other owners' runs stay as merged", () => {
  const { service } = scenario({ worker: async () => ({ ok: true, content: "unused" }) });
  const parts = chatParts(service);
  const now = new Date().toISOString();
  const mine = parts.runOwners.currentRunOwner(undefined, now);
  const other = { processId: 1, instanceId: "other-instance", startedAt: now, updatedAt: now };
  parts.activeRuns.rememberActiveChatRun("conversation-1", "live-run");
  try {
    const stored = { activeRunIds: ["live-run", "other-run"], runId: "live-run", running: true,
      activeRunOwnersByRunId: { "live-run": mine, "other-run": other }, activeRunParticipantIdsByRunId: { "live-run": "y-id", "other-run": "w-id" } };
    // The copy was taken before "live-run" began, while "ended-run" still ran.
    const merged = { title: "kept", activeRunIds: ["ended-run", "other-run", "legacy-run"], runId: "ended-run", running: true,
      activeRunOwnersByRunId: { "ended-run": mine, "other-run": other }, activeRunParticipantIdsByRunId: { "ended-run": "z-id", "other-run": "w-id" } };
    const next = parts.activeRuns.liveRunStateOfMerge("conversation-1", stored, merged);
    assert.deepEqual(next.activeRunIds, ["other-run", "legacy-run", "live-run"]);
    assert.equal(next.runId, "other-run");
    assert.equal(next.running, true);
    assert.equal(next.title, "kept");
    assert.deepEqual(Object.keys(next.activeRunOwnersByRunId as object).sort(), ["live-run", "other-run"]);
    assert.deepEqual(next.activeRunParticipantIdsByRunId, { "other-run": "w-id", "live-run": "y-id" });
    // Nothing of this process's to correct: the merge stands as it is.
    const untouched = { activeRunIds: ["live-run"], runId: "live-run", activeRunOwnersByRunId: { "live-run": mine } };
    assert.equal(parts.activeRuns.liveRunStateOfMerge("conversation-1", untouched, untouched), untouched);
    // Only an ended run of its own: the copy says nothing runs.
    const ended = parts.activeRuns.liveRunStateOfMerge("conversation-1", {}, { activeRunIds: ["ended-run"], runId: "ended-run", running: true, activeRunOwnersByRunId: { "ended-run": mine } });
    assert.equal(ended.running, false);
    assert.equal(ended.activeRunIds, undefined);
    assert.equal(ended.runId, undefined);
  } finally {
    parts.activeRuns.forgetActiveChatRun("conversation-1", "live-run");
  }
});
