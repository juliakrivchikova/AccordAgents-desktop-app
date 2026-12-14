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

test("the User's message to a Claude Code member busy with another member's request goes into its live CLI at once, beside the running turn, as one typed there mid-turn; nothing is cut (the User, 2026-12-13)", async () => {
  const worker = busyWorker("claude-code");
  const { chat, state } = worker;
  // The member works on another member's request (a turn of its own).
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "ask-run", content: "@asker ask worker" });
  await waitFor(() => worker.workerPrompts().length === 1, 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "second-run", content: "@worker also add tests" });
  await waitFor(() => worker.workerPrompts().length === 2, 5_000);
  assert.equal(state.most, 2, "written into the live CLI while the turn runs, without Send now");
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

test("after Send now steers a running Antigravity turn and it hands over, an earlier queued turn stays queued until the steered turn finishes and does not deadlock a later Send now", async () => {
  const state: {
    prompts: string[];
    activeNonSteer: number;
    steerHold?: () => void;
    secondSteerHold?: () => void;
    finishFirst?: () => void;
    finishSteer?: () => void;
  } = { prompts: [], activeNonSteer: 0 };
  // Mimic AcpRuns live.queue: a non-steered turn waits behind the steered
  // turn on the warm process before writing its prompt (so it holds its
  // writeGate open if TurnQueue leaks it out early).
  let warmQueue = Promise.resolve();
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "gemini-cli" },
    turn: async ({ prompt, options }) => {
      const steer = options.steerIntoRunningTurn as ((outcome: "steered" | "not-steered") => void) | undefined;
      const onPromptSent = options.onPromptSent as (() => void) | undefined;
      if (/first task/.test(prompt)) {
        state.prompts.push("first");
        onPromptSent?.();
        let releaseWarm!: () => void;
        warmQueue = new Promise<void>((resolve) => { releaseWarm = resolve; });
        try {
          await new Promise<void>((resolve) => { state.finishFirst = resolve; });
          return { content: "First half.", turnContinues: true };
        } finally {
          releaseWarm();
        }
      }
      if (/steer one/.test(prompt)) {
        state.prompts.push("steer-1");
        onPromptSent?.();
        let releaseSteer!: () => void;
        const done = new Promise<void>((resolve) => { releaseSteer = resolve; });
        warmQueue = warmQueue.then(() => done);
        steer?.("steered");
        state.finishFirst?.();
        try {
          await new Promise<void>((resolve) => { state.finishSteer = resolve; });
          return { content: "Steer one half.", turnContinues: true };
        } finally {
          releaseSteer();
        }
      }
      if (/steer two/.test(prompt)) {
        state.prompts.push("steer-2");
        onPromptSent?.();
        steer?.("steered");
        state.finishSteer?.();
        return "Steer two done.";
      }
      // Queued turn 2: if TurnQueue leaks it out while steer-1 runs, it blocks
      // on warmQueue before calling onPromptSent (holding its placedGate open).
      state.activeNonSteer += 1;
      await warmQueue;
      state.prompts.push("queued-2");
      onPromptSent?.();
      return "Queued two done.";
    }
  });
  const pendingOf = (): any[] => chat.storage.current.messages.filter((message: any) => message.role === "participant" && message.participantId === "worker" && message.status === "pending");
  const runningRun = (): string => pendingOf().find((message) => !message.metadata?.turnQueued)?.metadata?.runId;
  const waitingRuns = (): string[] => pendingOf().filter((message) => message.metadata?.turnQueued).map((message) => message.metadata.runId);

  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "r-first", content: "@worker first task" });
  await waitFor(() => state.prompts.includes("first"), 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "r-queued", content: "@worker queued earlier" });
  await waitFor(() => waitingRuns().length === 1, 5_000);
  const queuedRunId = waitingRuns()[0];
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "r-steer-1", content: "@worker steer one" });
  await waitFor(() => waitingRuns().length === 2, 5_000);
  const steerOneRunId = waitingRuns().find((id) => id !== queuedRunId)!;

  await chat.service.sendNow(runningRun(), steerOneRunId);
  await waitFor(() => state.prompts.includes("steer-1"), 5_000);
  // Give the queue a moment after turn 1 finishes and releases its chained slot.
  await new Promise((resolve) => setTimeout(resolve, 150));

  assert.equal(state.activeNonSteer, 0, "earlier queued turn must not leak out while the steered turn is still running");
  assert.deepEqual(waitingRuns(), [queuedRunId], "earlier queued turn stays marked queued while the steered turn runs");
  assert.equal(chatParts(chat.service).activeRuns.messageWaits(queuedRunId), true);

  // A second Send now while steer-1 runs must not deadlock on a leaked turn's placedGate.
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "r-steer-2", content: "@worker steer two" });
  await waitFor(() => waitingRuns().length === 2, 5_000);
  const steerTwoRunId = waitingRuns().find((id) => id !== queuedRunId)!;
  await chat.service.sendNow(steerOneRunId, steerTwoRunId);
  await waitFor(() => state.prompts.includes("steer-2"), 3_000);
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);

  assert.deepEqual(state.prompts, ["first", "steer-1", "steer-2", "queued-2"]);
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Queued two done." && message.status === "done"), true);
});

/** A scheduled task's post to the worker: authored by the script, waking
 *  only the worker. */
function postFromScript(worker: ReturnType<typeof busyWorker>, content = "Watcher: 2 new review comments") {
  return worker.chat.service.postScriptMessage({
    conversationId: worker.chat.conversation.id, scriptId: "script-watch-0001", scriptName: "PR watcher", content, participantIds: ["worker"]
  });
}

const POST_JOINS = { ...JOINS, "claude-code": "Claude Code (its live CLI)" } as const;

for (const [kind, name] of Object.entries(POST_JOINS) as Array<[keyof typeof POST_JOINS, string]>) {
  test(`a scheduled task's post to ${name} at work goes into its running turn at once, as Send now takes it; nothing is cut (the User, 2026-12-14)`, async () => {
    const worker = busyWorker(kind);
    const { chat, state } = worker;
    // Claude Code's long turn is another member's request: this harness's CLI
    // never reports a message written into it, which her own would wait for.
    const longTask = kind === "claude-code" ? "@asker ask worker" : "@worker build the old variant";
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: longTask });
    await waitFor(() => worker.workerPrompts().length === 1, 5_000);
    const posted = await postFromScript(worker);
    await waitFor(() => worker.workerPrompts().length === 2, 5_000);
    assert.equal(state.most, 2, "the post ran while the long turn did, joining it, without Send now");
    if (kind === "claude-code") {
      assert.equal(state.joinedOptions[0]?.steerIntoRunningTurn, undefined, "the CLI's own queue takes it, at the next tool result");
      worker.releaseLong();
    } else {
      assert.equal(typeof state.joinedOptions[0]?.steerIntoRunningTurn, "function", "handed to the CLI as a message into its running turn");
    }
    await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
    assert.equal(state.longAborted, undefined, "the running turn is never cut");
    assert.equal(chat.debugEvents.some(({ event }) => event === "chat.send-now.requested"), false, "nobody pressed Send now");
    assert.equal(chat.debugEvents.some(({ event }) => event === "chat.cancel.requested"), false, "nothing is stopped");
    const reply = chat.storage.current.messages.find((message: any) => message.role === "participant" && message.metadata?.runId === posted.runIds[0]);
    assert.equal(reply?.status, "done");
    if (kind !== "claude-code") {
      const before = chat.storage.current.messages.find((message: any) => message.content === "Half of the old variant.");
      assert.equal(before.metadata.turnContinues, true, "the reply so far goes on in the post's reply");
    }
  });
}

test("a scheduled task's post its CLI does not take into the running turn waits for that turn: nothing is cut for it", async () => {
  const worker = busyWorker("codex-cli");
  const { chat, state } = worker;
  state.refuseSteer = true;
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@worker build the old variant" });
  await waitFor(() => worker.workerPrompts().length === 1, 5_000);
  await postFromScript(worker);
  await waitFor(() => state.joinedOptions.length === 1, 5_000);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(state.longAborted, undefined, "not taken, it cuts nothing");
  worker.releaseLong();
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.equal(state.longAborted, undefined);
  assert.equal(chat.debugEvents.some(({ event }) => event === "chat.cancel.requested"), false);
  assert.deepEqual(chat.debugEvents.filter(({ event }) => event === "chat.deliver-now").map(({ payload }) => payload.way), [], "no cut asked");
});

test("Send now on a scheduled task's post its CLI did not take cuts the running turn for it, as for any message", async () => {
  const worker = busyWorker("codex-cli");
  const { chat, state } = worker;
  state.refuseSteer = true;
  let finish!: () => void;
  // Not taken into the turn, its CLI runs it once that turn ends.
  state.holdReply = new Promise<void>((resolve) => { finish = resolve; });
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@worker build the old variant" });
  await waitFor(() => worker.workerPrompts().length === 1, 5_000);
  const long = worker.runningRun();
  const posted = await postFromScript(worker);
  await waitFor(() => state.joinedOptions.length === 1, 5_000);
  assert.equal(state.longAborted, undefined);
  await chat.service.sendNow(long, posted.runIds[0]);
  await waitFor(() => state.longAborted === true, 5_000);
  finish();
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.deepEqual(chat.debugEvents.filter(({ event }) => event === "chat.deliver-now").map(({ payload }) => payload.way), ["interrupt-and-restart"]);
  const cut = chat.storage.current.messages.find((message: any) => message.content === "Half of the old variant.");
  assert.notEqual(cut.metadata.terminalReason, "user-stopped");
});

test("a scheduled task's post to Antigravity on a Gemini API key at work waits for the end of its turn: nothing is cut for it, Send now stays under it", async () => {
  const worker = busyWorker("gemini-key");
  const { chat, state } = worker;
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@worker build the old variant" });
  await waitFor(() => worker.workerPrompts().length === 1, 5_000);
  const posted = await postFromScript(worker);
  await waitFor(() => worker.waitingRuns().length === 1, 5_000);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(worker.workerPrompts().length, 1, "the post waits for the end of the turn");
  assert.deepEqual(worker.waitingRuns(), posted.runIds);
  assert.equal(chatParts(chat.service).activeRuns.messageWaits(posted.runIds[0]!), true, "it waits as a message the User can send now or take back");
  worker.releaseLong();
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.equal(state.longAborted, undefined, "the running turn is never cut for it");
  assert.equal(state.most, 1, "the post ran after the turn");
  assert.equal(chat.debugEvents.some(({ event }) => event === "chat.cancel.requested"), false);
});

test("a scheduled task's post to an idle member starts an ordinary turn: nothing to join", async () => {
  const worker = busyWorker("codex-cli");
  const { chat, state } = worker;
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@worker build the old variant" });
  await waitFor(() => worker.workerPrompts().length === 1, 5_000);
  worker.releaseLong();
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  await postFromScript(worker);
  await waitFor(() => state.joinedOptions.length === 1, 5_000);
  assert.equal(state.joinedOptions[0]?.steerIntoRunningTurn, undefined, "a turn of its own, not a steer");
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.equal(chat.debugEvents.some(({ event }) => event === "chat.deliver-now"), false);
});
