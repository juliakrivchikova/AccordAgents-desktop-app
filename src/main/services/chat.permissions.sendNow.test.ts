import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { chatParts } from "./chat/test/chatParts";
import { chatParticipant, selfCompactingChat, waitFor } from "./chat/test/compactionFixtures";

const ASKS = { permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestParticipants: "allow" }) };

type WorkerKind = "codex-cli" | "gemini-cli" | "grok-cli" | "claude-code" | "gemini-key";

/** A worker busy with a long turn the User asked for, and what she sends it
 *  while it works. The long turn ends when it is cut, steered (the reply so
 *  far ends there and the turn goes on in the joined message's reply) or let
 *  go; a joined message is steered by its runner unless `refuseSteer`. */
function busyWorker(kind: WorkerKind) {
  const asker = chatParticipant({ id: "asker", handle: "asker", ...ASKS });
  const state: Record<string, any> = { joinedOptions: [] as Array<Record<string, unknown>>, running: 0, most: 0 };
  let releaseLong!: () => void;
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", ...(kind === "gemini-key" ? { kind: "gemini-cli", hostId: "gemini-key" } : { kind }) },
    others: [asker],
    turn: async ({ participantId, prompt, actor, service, call, signal, options }) => {
      if (participantId === "asker") {
        if (call === 1) state.asked = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Check the logs" }] });
        return "Asked.";
      }
      state.running += 1;
      state.most = Math.max(state.most, state.running);
      try {
        if (call === 1) {
          const steered = await new Promise<boolean>((resolve) => {
            releaseLong = () => resolve(false);
            state.steer = () => resolve(true);
            signal?.addEventListener("abort", () => { state.longAborted = true; resolve(false); }, { once: true });
          });
          return steered ? { content: "Half of the old variant.", turnContinues: true } : "Half of the old variant.";
        }
        state.joinedOptions.push(options);
        const steer = options.steerIntoRunningTurn as ((outcome: "steered" | "not-steered") => void) | undefined;
        if (steer) {
          steer(state.refuseSteer ? "not-steered" : "steered");
          if (!state.refuseSteer) state.steer?.();
        }
        await state.holdReply;
        return /also add tests/.test(prompt) ? "Added the tests." : /Check the logs/.test(prompt) ? "Checked the logs." : "Other.";
      } finally {
        state.running -= 1;
      }
    }
  });
  const pendingOf = (): any[] => chat.storage.current.messages.filter((message: any) => message.role === "participant" && message.participantId === "worker" && message.status === "pending");
  const runningRun = (): string => pendingOf().find((message) => !message.metadata?.turnQueued)?.metadata?.runId;
  const waitingRuns = (): string[] => pendingOf().filter((message) => message.metadata?.turnQueued).map((message) => message.metadata.runId);
  const workerPrompts = (): string[] => chat.prompts.filter((item) => item.participantId === "worker").map((item) => item.prompt);
  return { chat, state, releaseLong: () => releaseLong?.(), runningRun, waitingRuns, workerPrompts };
}

/** The worker busy with the User's long task, and her second message waiting
 *  for it. */
async function secondMessageWaits(kind: Exclude<WorkerKind, "claude-code">) {
  const worker = busyWorker(kind);
  const { chat } = worker;
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@worker build the old variant" });
  await waitFor(() => worker.workerPrompts().length === 1, 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "second-run", content: "@worker also add tests" });
  await waitFor(() => worker.waitingRuns().length === 1, 5_000);
  // Plain send does not hurry it: it waits for the end of the turn.
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(worker.workerPrompts().length, 1, "a plain message waits for the end of the turn");
  return worker;
}

const JOINS = {
  "codex-cli": "Codex (its steer)",
  "gemini-cli": "Antigravity over ACP (a second prompt)",
  "grok-cli": "Grok (its interject)"
} as const;

for (const [kind, name] of Object.entries(JOINS) as Array<[keyof typeof JOINS, string]>) {
  test(`Send now takes a message waiting for ${name} into its running turn: the reply so far goes on in that message's reply, nothing is cut`, async () => {
    const worker = await secondMessageWaits(kind);
    const { chat, state } = worker;
    const waiting = worker.waitingRuns()[0];
    let finish!: () => void;
    state.holdReply = new Promise<void>((resolve) => { finish = resolve; });
    try {
      await chat.service.sendNow(worker.runningRun(), waiting);
      // The accepted reply is the running one before its CLI finishes.
      await waitFor(() => worker.runningRun() === waiting, 3_000);
      assert.deepEqual(worker.waitingRuns(), []);
      assert.equal(chatParts(chat.service).activeRuns.messageWaits(waiting), false, "in its CLI's turn: a Stop of it now stops the member");
    } finally {
      finish();
    }
    await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
    assert.equal(state.longAborted, undefined, "the running turn is never cut");
    assert.equal(state.most, 2, "the message ran while the long turn did, joining it");
    assert.equal(typeof state.joinedOptions[0]?.steerIntoRunningTurn, "function", "handed to the CLI as a message into its running turn");
    const before = chat.storage.current.messages.find((message: any) => message.content === "Half of the old variant.");
    assert.equal(before.metadata.turnContinues, true, "the reply so far goes on in the message's reply");
    assert.notEqual(before.metadata.terminalReason, "user-stopped");
    assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Added the tests." && message.status === "done"), true);
    const asked = chat.debugEvents.find(({ event }) => event === "chat.send-now.requested")!.payload;
    assert.equal(asked.way, "into-running-turn");
    assert.deepEqual(asked.joinedRunIds, [waiting]);
    const said = chat.debugEvents.filter(({ event }) => event === "chat.deliver-now").map(({ payload }) => payload);
    assert.deepEqual(said.map((payload) => [payload.way, payload.sentNow]), [["steered", true]]);
    assert.equal(chat.debugEvents.some(({ event }) => event === "chat.cancel.requested"), false, "nothing is stopped");
  });
}

test("Send now on a message a CLI cannot take into its running turn cuts that turn (what it wrote stays) and runs the message at once: Send now always takes effect", async () => {
  const worker = await secondMessageWaits("codex-cli");
  const { chat, state } = worker;
  state.refuseSteer = true;
  await chat.service.sendNow(worker.runningRun(), worker.waitingRuns()[0]);
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.equal(state.longAborted, true, "cut for the message");
  const before = chat.storage.current.messages.find((message: any) => message.content === "Half of the old variant.");
  assert.equal(before.metadata.turnContinues, true, "it goes on in the message's reply");
  assert.notEqual(before.metadata.terminalReason, "user-stopped");
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Added the tests." && message.status === "done"), true);
  assert.deepEqual(chat.debugEvents.filter(({ event }) => event === "chat.deliver-now").map(({ payload }) => payload.way), ["interrupt-and-restart"]);
});

test("the composer's send-now (no message named) takes every message of the User's waiting for the member into its running turn", async () => {
  const worker = await secondMessageWaits("grok-cli");
  const { chat, state } = worker;
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "third-run", content: "@worker and the docs" });
  await waitFor(() => worker.waitingRuns().length === 2, 5_000);
  const waiting = worker.waitingRuns();
  await chat.service.sendNow(worker.runningRun());
  await waitFor(() => state.joinedOptions.length === 2, 5_000);
  const asked = chat.debugEvents.find(({ event }) => event === "chat.send-now.requested")!.payload;
  assert.deepEqual([...(asked.joinedRunIds as string[])].sort(), [...waiting].sort());
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.equal(state.longAborted, undefined);
});

test("a message sent with send-now as it is written (Cmd+Enter) joins once it takes its place", async () => {
  const worker = busyWorker("codex-cli");
  const { chat, state } = worker;
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@worker build the old variant" });
  await waitFor(() => worker.workerPrompts().length === 1, 5_000);
  const running = worker.runningRun();
  // Pressed before the message is even sent.
  const pressed = chat.service.sendNow(running);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "second-run", content: "@worker also add tests" });
  await pressed;
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.equal(state.longAborted, undefined);
  assert.equal(state.most, 2, "it joined the running turn");
});

test("Send now on the User's message waiting for a busy Claude Code member puts it into the member's live CLI now, beside the running turn; nothing is cut", async () => {
  const worker = busyWorker("claude-code");
  const { chat, state } = worker;
  // The member works on another member's request (a turn of its own, which
  // the User's message waits for before it goes into the CLI).
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "ask-run", content: "@asker ask worker" });
  await waitFor(() => worker.workerPrompts().length === 1, 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "second-run", content: "@worker also add tests" });
  await waitFor(() => worker.waitingRuns().length === 1, 5_000);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(worker.workerPrompts().length, 1, "the message waits for the running turn");
  await chat.service.sendNow(worker.runningRun(), worker.waitingRuns()[0]);
  await waitFor(() => worker.workerPrompts().length === 2, 5_000);
  assert.equal(state.most, 2, "written into the live CLI while the turn runs");
  assert.equal(state.joinedOptions[0]?.steerIntoRunningTurn, undefined, "the CLI's own queue takes it, at the next tool result");
  worker.releaseLong();
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.equal(state.longAborted, undefined, "the running turn is never cut");
  assert.equal(chat.debugEvents.some(({ event }) => event === "chat.cancel.requested"), false);
});

test("Send now to Antigravity on a Gemini API key (a process per turn) cuts the running turn: what it wrote stays, never stopped by user", async () => {
  const worker = await secondMessageWaits("gemini-key");
  const { chat, state } = worker;
  await chat.service.sendNow(worker.runningRun(), worker.waitingRuns()[0]);
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.equal(state.longAborted, true, "the only CLI that cannot take a message mid-turn is cut");
  assert.equal(state.most, 1, "the message runs after the cut turn");
  const cut = chat.storage.current.messages.find((message: any) => message.content === "Half of the old variant.");
  assert.equal(cut.metadata.turnContinues, true);
  assert.notEqual(cut.metadata.terminalReason, "user-stopped");
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Added the tests." && message.status === "done"), true);
  assert.equal(chat.debugEvents.find(({ event }) => event === "chat.send-now.requested")!.payload.way, "interrupt-and-restart");
});

test("Send now on a message already taken back does nothing", async () => {
  const worker = await secondMessageWaits("codex-cli");
  const { chat, state } = worker;
  const waiting = worker.waitingRuns()[0];
  chatParts(chat.service).runCancel.cancelRun(waiting);
  await waitFor(() => worker.waitingRuns().length === 0, 5_000);
  await chat.service.sendNow(worker.runningRun(), waiting);
  assert.deepEqual(chat.debugEvents.find(({ event }) => event === "chat.send-now.requested")!.payload.joinedRunIds, []);
  worker.releaseLong();
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.equal(state.longAborted, undefined);
  assert.equal(state.joinedOptions.length, 0);
});
