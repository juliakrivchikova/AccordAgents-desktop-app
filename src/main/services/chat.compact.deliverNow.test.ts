import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { readParticipantCompactions } from "../../shared/chatRunState";
import { chatParts } from "./chat/test/chatParts";
import { chatParticipant, selfCompactingChat, waitFor } from "./chat/test/compactionFixtures";

const ALLOWED = { permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestCompaction: "allow" }) };
const ASKS = { permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestParticipants: "allow" }) };
const GO_ON = /goes on after the compaction it asked for/;

/** A worker that compacts its own context and goes on, and a main session
 *  that delivers a request to it now. `goOnUntilCut`: the turn it goes on in
 *  runs until it is cut. */
/** `gemini-key`: Antigravity on a Gemini API key, a process per turn (it
 *  cannot take a message mid-turn). */
const WORKER_KIND = { "gemini-key": { kind: "gemini-cli", hostId: "gemini-key" }, "claude-code": { kind: "claude-code" } } as const;

function compactingWorkerChat(kind: "gemini-key" | "claude-code", goOnUntilCut: boolean) {
  const urgent = chatParticipant({ id: "asker-urgent", handle: "urgent", ...ASKS });
  let releaseCompaction!: () => void;
  const compactionGate = new Promise<void>((resolve) => { releaseCompaction = resolve; });
  const results: Record<string, any> = {};
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", ...WORKER_KIND[kind], ...ALLOWED },
    others: [urgent],
    compactSession: async () => {
      await compactionGate;
      return { ok: true, sessionId: "session-worker" };
    },
    turn: async ({ participantId, prompt, actor, service, call, signal }) => {
      if (participantId === "asker-urgent") {
        if (call === 1) results.urgent = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Urgent correction" }], deliver: "now" });
        return call === 1 ? "Asked now." : "Noted.";
      }
      if (call === 1) {
        results.compaction = await service.requestSelfCompactionFromTool(actor, { instructions: "Stage two." });
        return "Stage one is done.";
      }
      if (GO_ON.test(prompt)) {
        if (!goOnUntilCut) return "Stage two is done.";
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return "Half of stage two.";
      }
      return /Urgent correction/.test(prompt) ? "Took the correction." : "Other.";
    }
  });
  // Only the chat's main session delivers now.
  chat.storage.current.metadata.mainSessionParticipantId = "asker-urgent";
  const workerPrompts = () => chat.prompts.filter((item) => item.participantId === "worker").map((item) => item.prompt);
  const settled = () => waitFor(() => chat.storage.current.metadata.running === false && !(chat.storage.current.metadata.activeRunIds?.length), 8_000);
  return { chat, results, releaseCompaction, workerPrompts, settled };
}

for (const kind of ["gemini-key", "claude-code"] as const) {
  test(`a request delivered now while a member compacts its own context runs right after the compaction, before the turn it goes on in, which follows it (${kind})`, async () => {
    const { chat, results, releaseCompaction, workerPrompts, settled } = compactingWorkerChat(kind, false);
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@worker do both stages" });
    await waitFor(() => chat.order.includes("compact worker"), 5_000);
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
    await waitFor(() => results.urgent?.status === "running", 5_000);
    assert.deepEqual(results.urgent.delivery, [{
      target: "@worker",
      way: "after-operation",
      note: "@worker is compacting its context: it takes the request as soon as that is done, before anything else waiting for it."
    }]);
    releaseCompaction();
    await waitFor(() => workerPrompts().length === 3, 8_000);
    assert.match(workerPrompts()[1], /Urgent correction/, "the request runs right after the compaction");
    assert.match(workerPrompts()[2], GO_ON, "the member goes on after it");
    await settled();
    const done = (content: string) => chat.storage.current.messages.find((message: any) => message.content === content);
    assert.equal(done("Took the correction.")?.status, "done");
    assert.equal(done("Stage two is done.")?.status, "done", "nothing was cut");
    assert.equal(chat.debugEvents.some(({ event, payload }) => event === "chat.deliver-now" && ((payload.cutRunIds as string[] | undefined)?.length ?? 0) > 0), false);
    assert.equal(chatParts(chat.service).turnQueue.memberActivity(chat.conversation.id, "worker").compacting, false);
  });
}

test("a request delivered now while the member goes on after its own compaction cuts that turn at once (a CLI that cannot take it mid-turn)", async () => {
  const { chat, results, releaseCompaction, workerPrompts, settled } = compactingWorkerChat("gemini-key", true);
  releaseCompaction();
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@worker do both stages" });
  await waitFor(() => workerPrompts().length === 2, 8_000);
  const parts = chatParts(chat.service);
  assert.deepEqual(parts.turnQueue.memberActivity(chat.conversation.id, "worker"), { running: "turn", waiting: 0, compacting: false });
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
  await waitFor(() => results.urgent?.status === "running", 5_000);
  assert.equal(results.urgent.delivery[0].way, "interrupted-and-restarted");
  await waitFor(() => workerPrompts().length === 3, 8_000);
  assert.match(workerPrompts()[2], /Urgent correction/);
  await settled();
  const cut = chat.storage.current.messages.find((message: any) => message.content === "Half of stage two.");
  assert.equal(cut?.metadata?.turnContinues, true, "cut for the request, never stopped by user");
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Took the correction."), true);
});

test("a Stop of a member's own compaction while it waits for its place ends it at once: not left compacting, nothing held, the reply that asked says so", async () => {
  let releaseAsking!: () => void;
  const asking = new Promise<void>((resolve) => { releaseAsking = resolve; });
  const results: Record<string, any> = {};
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "claude-code", ...ALLOWED },
    turn: async ({ actor, service, call }) => {
      if (call === 1) {
        results.compaction = await service.requestSelfCompactionFromTool(actor, { instructions: "Stage two." });
        // Its reply goes on (the CLI has not ended it yet): the compaction
        // waits for its place behind it.
        await asking;
        return "Stage one is done.";
      }
      return "Went on.";
    }
  });
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@worker do both stages" });
  await waitFor(() => results.compaction?.status === "queued", 5_000);
  const parts = chatParts(chat.service);
  const runId = results.compaction.runId as string;
  await waitFor(() => readParticipantCompactions(chat.storage.current.metadata).worker?.runId === runId, 5_000);
  assert.equal(parts.turnQueue.memberActivity(chat.conversation.id, "worker").compacting, true);

  parts.runCancel.cancelRun(runId);
  await waitFor(() => !readParticipantCompactions(chat.storage.current.metadata).worker && !chat.storage.current.metadata.activeRunIds?.includes(runId), 3_000);
  assert.equal(parts.turnQueue.memberActivity(chat.conversation.id, "worker").compacting, false, "nothing of its own compaction holds the member");
  assert.equal(chat.order.includes("compact worker"), false, "it never ran");
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Could not compact @worker context: Compaction was cancelled before native execution started."), true,
    "the line a compaction stopped before it started writes");

  releaseAsking();
  await waitFor(() => chat.storage.current.metadata.running === false, 5_000);
  assert.equal(chat.prompts.length, 1, "a stopped compaction does not call the member again to go on");
  const asked = () => chat.storage.current.messages.find((message: any) => message.content === "Stage one is done.");
  await waitFor(() => asked()?.metadata?.selfCompaction !== undefined, 3_000);
  assert.deepEqual(asked()?.metadata?.selfCompaction, { state: "ended", reason: "stopped" }, "the reply that asked ends with the mark of a stopped compaction");
});

test("a request delivered now while a member's own compaction waits behind the turn that asked for it cuts that turn: the compaction runs, then the request, then the turn it goes on in (a CLI that cannot take it mid-turn)", async () => {
  const urgent = chatParticipant({ id: "asker-urgent", handle: "urgent", ...ASKS });
  const results: Record<string, any> = {};
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", ...WORKER_KIND["gemini-key"], ...ALLOWED },
    others: [urgent],
    turn: async ({ participantId, prompt, actor, service, call, signal }) => {
      if (participantId === "asker-urgent") {
        if (call === 1) results.urgent = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Urgent correction" }], deliver: "now" });
        return call === 1 ? "Asked now." : "Noted.";
      }
      if (call === 1) {
        results.compaction = await service.requestSelfCompactionFromTool(actor, { instructions: "Stage two." });
        // It does not end its reply as it was told: it works on until cut.
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return "Stage one, and more.";
      }
      return GO_ON.test(prompt) ? "Stage two is done." : /Urgent correction/.test(prompt) ? "Took the correction." : "Other.";
    }
  });
  chat.storage.current.metadata.mainSessionParticipantId = "asker-urgent";
  const workerPrompts = () => chat.prompts.filter((item) => item.participantId === "worker").map((item) => item.prompt);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@worker do both stages" });
  await waitFor(() => results.compaction?.status === "queued", 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
  await waitFor(() => results.urgent?.status === "running", 5_000);
  assert.equal(results.urgent.delivery[0].way, "after-operation");
  await waitFor(() => workerPrompts().length === 3, 8_000);
  assert.equal(chat.order.indexOf("compact worker") < chat.order.lastIndexOf("turn worker"), true);
  assert.match(workerPrompts()[1], /Urgent correction/, "the request runs right after the compaction");
  assert.match(workerPrompts()[2], GO_ON);
  await waitFor(() => chat.storage.current.metadata.running === false && !(chat.storage.current.metadata.activeRunIds?.length), 8_000);
  const asked = chat.storage.current.messages.find((message: any) => message.content === "Stage one, and more.");
  assert.equal(asked?.metadata?.turnContinues, true, "cut for the request, never stopped by user");
  assert.equal(asked?.metadata?.selfCompaction?.state, "resumed", "the member went on after its compaction");
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Stage two is done."), true);
});

test("a member on a machine compacting there is said to be compacting, as one here is", async () => {
  const urgent = chatParticipant({ id: "asker-urgent", handle: "urgent", ...ASKS });
  const results: Record<string, any> = {};
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "claude-code", homeMachineId: "machine-1" },
    others: [urgent],
    turn: async ({ participantId, actor, service, call }) => {
      if (participantId === "asker-urgent" && call === 1) {
        results.urgent = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Urgent correction" }], deliver: "now" });
      }
      return "Asked now.";
    }
  });
  chat.storage.current.metadata.mainSessionParticipantId = "asker-urgent";
  chatParts(chat.service).serverTurns.serverTurnStates.set("turn-compaction-1", {
    runId: "turn-compaction-1", conversationId: chat.conversation.id, participantId: "worker", state: "claimed", request: { kind: "compaction" }
  } as any);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
  await waitFor(() => results.urgent !== undefined, 5_000);
  assert.deepEqual(results.urgent.delivery, [{
    target: "@worker",
    way: "after-operation",
    note: "@worker is compacting its context: it takes the request as soon as that is done, before anything else waiting for it."
  }]);
});

/** A worker whose turn asked to compact its own context and works on (it does
 *  not end its reply as it was told) until the test lets it end. */
function askingTurnWorksOnChat(kind: "claude-code" | "codex-cli" | "gemini-cli") {
  const urgent = chatParticipant({ id: "asker-urgent", handle: "urgent", ...ASKS });
  let releaseAsking!: () => void;
  const asking = new Promise<void>((resolve) => { releaseAsking = resolve; });
  const results: Record<string, any> = {};
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind, ...ALLOWED },
    others: [urgent],
    turn: async ({ participantId, prompt, actor, service, call, options }) => {
      if (participantId === "asker-urgent") {
        if (call === 1) results.urgent = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Urgent correction" }], deliver: "now" });
        return call === 1 ? "Asked now." : "Noted.";
      }
      // Its message is in the CLI's queue, as a Claude Code process writes it.
      ((options.warm as { onMessageWritten?: () => void } | undefined)?.onMessageWritten)?.();
      if (call === 1) {
        results.compaction = await service.requestSelfCompactionFromTool(actor, { instructions: "Stage two." });
        await asking;
        return "Stage one, and more.";
      }
      // Codex's runner steers the running turn with a request delivered now.
      (options.steerIntoRunningTurn as ((outcome: "steered") => void) | undefined)?.("steered");
      return GO_ON.test(prompt) ? "Stage two is done." : /Urgent correction/.test(prompt) ? "Took the correction." : /Also this/.test(prompt) ? "Took her note." : "Other.";
    }
  });
  chat.storage.current.metadata.mainSessionParticipantId = "asker-urgent";
  const workerPrompts = () => chat.prompts.filter((item) => item.participantId === "worker").map((item) => item.prompt);
  return { chat, results, releaseAsking, workerPrompts };
}

for (const kind of ["claude-code", "codex-cli", "gemini-cli"] as const) {
  test(`a request delivered now while the turn that asked for the member's own compaction works on goes into that turn, as into any running turn; the compaction comes after (${kind})`, async () => {
    const { chat, results, releaseAsking, workerPrompts } = askingTurnWorksOnChat(kind);
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@worker do both stages" });
    await waitFor(() => results.compaction?.status === "queued", 5_000);
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
    await waitFor(() => results.urgent?.status === "running", 5_000);
    assert.equal(results.urgent.delivery[0].way, "into-running-turn", "not held as compacting while the member works");
    // In the member's CLI now, while the turn that asked still runs and before
    // the compaction.
    await waitFor(() => workerPrompts().length === 2, 5_000);
    assert.match(workerPrompts()[1], /Urgent correction/);
    assert.equal(chat.order.includes("compact worker"), false, "the compaction waits for the turn the request went into");
    await waitFor(() => chat.storage.current.messages.some((message: any) => message.content === "Took the correction."), 5_000);

    releaseAsking();
    await waitFor(() => workerPrompts().length === 3, 8_000);
    assert.match(workerPrompts()[2], GO_ON, "the member goes on after its compaction");
    assert.equal(chat.order.indexOf("compact worker") > chat.order.indexOf("turn worker"), true);
    await waitFor(() => chat.storage.current.metadata.running === false && !(chat.storage.current.metadata.activeRunIds?.length), 8_000);
    assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Stage two is done."), true);
    assert.equal(chatParts(chat.service).turnQueue.memberActivity(chat.conversation.id, "worker").compacting, false);
    assert.equal(readParticipantCompactions(chat.storage.current.metadata).worker, undefined, "not left compacting");
  });
}

test("the User's message to a Claude Code member whose turn asked for its own compaction and works on goes into that turn; the compaction comes after", async () => {
  const { chat, results, releaseAsking, workerPrompts } = askingTurnWorksOnChat("claude-code");
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@worker do both stages" });
  await waitFor(() => results.compaction?.status === "queued", 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run-2", content: "@worker Also this" });
  await waitFor(() => workerPrompts().length === 2, 5_000);
  assert.match(workerPrompts()[1], /Also this/, "her message is in the member's CLI while its turn runs");
  assert.equal(chat.order.includes("compact worker"), false);
  releaseAsking();
  await waitFor(() => workerPrompts().length === 3, 8_000);
  assert.match(workerPrompts()[2], GO_ON);
  assert.equal(chat.order.indexOf("compact worker") > 1, true);
  await waitFor(() => chat.storage.current.metadata.running === false && !(chat.storage.current.metadata.activeRunIds?.length), 8_000);
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Took her note."), true);
});

test("the turn a Claude Code member goes on in after its own compaction, answering another member's request, is not held by the User's message that waits for it", async () => {
  const boss = chatParticipant({ id: "asker-boss", handle: "boss", ...ASKS });
  let releaseCompaction!: () => void;
  const compactionGate = new Promise<void>((resolve) => { releaseCompaction = resolve; });
  const results: Record<string, any> = {};
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "claude-code", ...ALLOWED },
    others: [boss],
    compactSession: async () => {
      await compactionGate;
      return { ok: true, sessionId: "session-worker" };
    },
    turn: async ({ participantId, prompt, actor, service, call }) => {
      if (participantId === "asker-boss") {
        if (call === 1) results.boss = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Build both stages" }] });
        return call === 1 ? "Asked." : "Noted.";
      }
      if (call === 1) {
        results.compaction = await service.requestSelfCompactionFromTool(actor, { instructions: "Stage two." });
        return "Stage one is done.";
      }
      return GO_ON.test(prompt) ? "Stage two is done." : /Also this/.test(prompt) ? "Took her note." : "Other.";
    }
  });
  const parts = chatParts(chat.service);
  // Her message's send opens its place in the CLI's write order at once,
  // then prepares (the chat's history files) before it takes its turn.
  let holdHistory: Promise<void> | undefined;
  let releaseHistory!: () => void;
  const historyFiles = parts.chatHistory.ensureHistoryFiles;
  parts.chatHistory.ensureHistoryFiles = async (conversation: any) => {
    const hold = holdHistory;
    holdHistory = undefined;
    if (hold) await hold;
    return historyFiles(conversation);
  };
  const workerPrompts = () => chat.prompts.filter((item) => item.participantId === "worker").map((item) => item.prompt);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "boss-run", content: "@boss have worker build both stages" });
  await waitFor(() => chat.order.includes("compact worker"), 5_000);
  holdHistory = new Promise<void>((resolve) => { releaseHistory = resolve; });
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run-2", content: "@worker Also this" });
  await waitFor(() => holdHistory === undefined, 5_000);
  // The compaction ends: the member goes on (in the request's turn) before
  // her message has taken its turn.
  releaseCompaction();
  await waitFor(() => workerPrompts().length === 2, 5_000);
  assert.match(workerPrompts()[1], GO_ON, "the member goes on: its turn is not held by her message's place in the write order");
  releaseHistory();
  await waitFor(() => workerPrompts().length === 3, 8_000);
  assert.match(workerPrompts()[2], /Also this/, "her message runs after it");
  await waitFor(() => chat.storage.current.metadata.running === false && !(chat.storage.current.metadata.activeRunIds?.length), 8_000);
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Stage two is done."), true);
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Took her note."), true);
});
