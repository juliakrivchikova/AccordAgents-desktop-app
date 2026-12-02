import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { chatDependencies, chatParts } from "./chat/test/chatParts";
import { PARTICIPANT_REQUEST_CUT_BY_SEND_NOW } from "./chat/constants";
import { delegationGroupResumeText } from "./chat/requests/delegationGroups";
import { chatParticipant, selfCompactingChat, waitFor } from "./chat/test/compactionFixtures";

const ASKS = { permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestParticipants: "allow" }) };

/** A worker busy with a long turn (Antigravity on a Gemini API key unless
 *  said: a process per turn, which cannot take a message mid-turn), a request
 *  that waits for it, and a correction delivered now. */
function busyWorkerChat(kind: "grok-cli" | "gemini-cli" | "codex-cli" | "gemini-key" = "gemini-key") {
  const queued = chatParticipant({ id: "asker-queued", handle: "queued", ...ASKS });
  const urgent = chatParticipant({ id: "asker-urgent", handle: "urgent", ...ASKS });
  const boss = chatParticipant({ id: "asker-boss", handle: "boss", ...ASKS });
  let releaseLong!: () => void;
  const results: Record<string, any> = {};
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", ...(kind === "gemini-key" ? { kind: "gemini-cli", hostId: "gemini-key" } : { kind }) },
    others: [queued, urgent, boss],
    turn: async ({ participantId, prompt, actor, service, call, signal, options }) => {
      if (participantId === "asker-boss") {
        if (call === 1) results.boss = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Build the old variant" }] });
        return call === 1 ? "Asked." : "Noted.";
      }
      if (participantId === "asker-queued") {
        if (call === 1) results.queued = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Queued question" }] });
        return "Asked.";
      }
      if (participantId === "asker-urgent") {
        if (call === 1) results.urgent = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Urgent correction" }], deliver: "now" });
        return "Asked now.";
      }
      if (call === 1) {
        // The long turn: it ends only when it is cut, or steered (Codex
        // ends the reply so far there), or the test lets it.
        const steered = await new Promise<boolean>((resolve) => {
          releaseLong = () => resolve(false);
          results.steer = () => resolve(true);
          signal?.addEventListener("abort", () => { results.longAborted = true; resolve(false); }, { once: true });
        });
        return steered ? { content: "Half of the old variant.", turnContinues: true } : "Half of the old variant.";
      }
      // A Codex member is steered (or told it could not be) by its runner.
      const steer = options.steerIntoRunningTurn as ((outcome: "steered" | "not-steered") => void) | undefined;
      if (steer) {
        steer(results.refuseSteer ? "not-steered" : "steered");
        if (!results.refuseSteer) results.steer?.();
      }
      return /Urgent correction/.test(prompt) ? "Took the correction." : /Queued question/.test(prompt) ? "Answered the queued question." : "Other.";
    }
  });
  // Only the chat's main session delivers now.
  chat.storage.current.metadata.mainSessionParticipantId = "asker-urgent";
  return { chat, results, releaseLong: () => releaseLong?.() };
}

test("deliver now cuts a busy member's running turn and runs the request next, before the request that waited; what the cut turn wrote stays", async () => {
  const { chat, results } = busyWorkerChat();
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@boss have worker build the old variant" });
  await waitFor(() => chat.prompts.filter((item) => item.participantId === "worker").length === 1, 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "queued-run", content: "@queued ask worker" });
  await waitFor(() => results.queued?.status === "running", 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
  await waitFor(() => chat.prompts.filter((item) => item.participantId === "worker").length === 3, 8_000);

  assert.deepEqual(results.urgent.delivery, [{
    target: "@worker",
    way: "interrupted-and-restarted",
    note: "@worker is working, and Antigravity on an API key cannot take a message in the middle of a turn: its running turn is interrupted (what it wrote stays, as after a Stop) and it goes on at once in the same session with this request. Work that was waiting for it runs after."
  }]);
  const workerPrompts = chat.prompts.filter((item) => item.participantId === "worker").map((item) => item.prompt);
  assert.match(workerPrompts[1], /Urgent correction/, "the request delivered now runs right after the cut turn");
  assert.match(workerPrompts[2], /Queued question/, "the request that waited is not lost: it runs after");

  const cut = chat.storage.current.messages.find((message: any) => message.content === "Half of the old variant.");
  assert.equal(cut.status, "done");
  assert.equal(cut.metadata.turnContinues, true, "cut for the message, never stopped by user");
  assert.notEqual(cut.metadata.terminalReason, "user-stopped");
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  const batches = chat.storage.current.messages.map((message: any) => message.metadata?.participantRequest).filter(Boolean);
  const itemOf = (prompt: string): any => batches.flatMap((batch: any) => batch.items).find((item: any) => item.prompt === prompt);
  assert.equal(itemOf("Urgent correction").status, "answered");
  assert.equal(itemOf("Queued question").status, "answered");
  assert.equal(itemOf("Build the old variant").status, "interrupted");
  // Its requester is told why the reply it gets back ended early.
  const resume = chat.storage.current.messages.find((message: any) => message.role === "system" && message.content.startsWith("Auto-resumed @boss after member request."));
  assert.match(resume.content, /\n@worker: Interrupted before it finished: the member was sent a message to take now/);
  assert.equal(chat.debugEvents.some(({ event, payload }) => event === "chat.deliver-now" && (payload.cutRunIds as string[] | undefined)?.length === 1), true);
});

test("a cut for a request delivered now that lands before the running turn's prompt reached the member's CLI waits for it there: the member is never cut out of a prompt it was not given", async () => {
  const { chat, results } = busyWorkerChat();
  const parts = chatParts(chat.service);
  // The worker's turn is running and still preparing (the chat's history
  // files) when the request is delivered now.
  let releaseSetup!: () => void;
  const setup = new Promise<void>((resolve) => { releaseSetup = resolve; });
  let holding = false;
  const historyFiles = parts.chatHistory.ensureHistoryFiles;
  parts.chatHistory.ensureHistoryFiles = async (conversation: any) => {
    if (!holding && parts.turnQueue.runningTurnRunIds(chat.conversation.id, "worker").length > 0 && !chat.prompts.some((item) => item.participantId === "worker")) {
      holding = true;
      await setup;
    }
    return historyFiles(conversation);
  };
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@boss have worker build the old variant" });
  await waitFor(() => holding, 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
  await waitFor(() => results.urgent?.status === "running", 5_000);
  await waitFor(() => chat.debugEvents.some(({ event }) => event === "chat.deliver-now"), 5_000);
  const said = chat.debugEvents.find(({ event }) => event === "chat.deliver-now")!.payload;
  assert.deepEqual(said.cutRunIds, [], "nothing is cut before its prompt reached the CLI");
  assert.equal((said.cutWhenSentRunIds as string[]).length, 1);
  releaseSetup();
  await waitFor(() => chat.prompts.filter((item) => item.participantId === "worker").length === 2, 8_000);
  const workerPrompts = chat.prompts.filter((item) => item.participantId === "worker").map((item) => item.prompt);
  assert.match(workerPrompts[0], /Build the old variant/, "the member was given the prompt of the turn cut for the request");
  assert.match(workerPrompts[1], /Urgent correction/, "the request runs right after it");
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  const cut = chat.storage.current.messages.find((message: any) => message.content === "Half of the old variant.");
  assert.equal(cut?.metadata?.turnContinues, true, "cut once the CLI had it, for the request, never stopped by user");
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Took the correction."), true);
});

test("a running turn whose prompt never reaches the member's CLI (a start that hangs) is cut after a time limit: a request delivered now is not held behind it", async () => {
  const { chat, results } = busyWorkerChat();
  chatParts(chat.service).runCancel.promptSentWaitMs = 300;
  // The worker's long turn never says its prompt went to its CLI.
  const runner = chatDependencies(chat.service).cliRunner as any;
  const run = runner.run;
  runner.run = (...args: any[]) => run.apply(runner, args[0]?.id === "worker" && !/Urgent correction/.test(args[1])
    ? [...args.slice(0, 6), { ...args[6], onPromptSent: undefined }]
    : args);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@boss have worker build the old variant" });
  await waitFor(() => chat.prompts.filter((item) => item.participantId === "worker").length === 1, 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
  await waitFor(() => chat.debugEvents.some(({ event }) => event === "chat.deliver-now"), 5_000);
  assert.equal((chat.debugEvents.find(({ event }) => event === "chat.deliver-now")!.payload.cutWhenSentRunIds as string[]).length, 1);
  await waitFor(() => chat.prompts.some((item) => item.participantId === "worker" && /Urgent correction/.test(item.prompt)), 5_000);
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  const cut = chat.storage.current.messages.find((message: any) => message.content === "Half of the old variant.");
  assert.equal(cut?.metadata?.turnContinues, true, "cut for the request, never stopped by user");
  assert.equal(chat.storage.current.messages.some((message: any) => message.content === "Took the correction."), true);
});

test("a run that calls its CLI again has to send its prompt again before a cut for a message taken now is made", () => {
  const { chat } = busyWorkerChat();
  const runs = chatParts(chat.service).activeRuns;
  runs.chatRunControllers.set("retried-run", new Set([new AbortController()]));
  runs.promptSent("retried-run");
  runs.cliRunsAgain("retried-run");
  assert.equal(runs.promptSentRunIds.has("retried-run"), false);
  let cuts = 0;
  runs.cutWhenSent("retried-run", () => { cuts += 1; }, 60_000);
  runs.cutWhenSent("retried-run", () => { cuts += 1; }, 60_000);
  assert.equal(cuts, 0, "not before the retry's prompt went");
  runs.promptSent("retried-run");
  assert.equal(cuts, 2, "each message that asked gets its cut once it went");
  runs.chatRunControllers.delete("retried-run");
});

const TAKES_MID_TURN = {
  "codex-cli": { name: "Codex", said: /as a message typed into Codex mid-turn \(Codex steers the turn with it\)/ },
  "gemini-cli": { name: "Antigravity", said: /as Antigravity's own send-now does \(the message joins the current turn and the agent reads it after its current step\)/ },
  "grok-cli": { name: "Grok", said: /as Grok's own Send now does \(it reads the message at its next tool call, or once the reply it is writing is done, in the same turn\)/ }
} as const;
for (const [kind, cli] of Object.entries(TAKES_MID_TURN) as Array<[keyof typeof TAKES_MID_TURN, (typeof TAKES_MID_TURN)[keyof typeof TAKES_MID_TURN]]>) for (const refuseSteer of [false, true]) {
  test(refuseSteer
    ? `a ${cli.name} member that cannot take it in its running turn takes the request right after that turn, which is never cut for it`
    : `deliver now goes into a busy ${cli.name} member's running turn: the reply so far goes on in the request's reply, nothing is cut`, async () => {
    const { chat, results, releaseLong } = busyWorkerChat(kind);
    results.refuseSteer = refuseSteer;
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@boss have worker build the old variant" });
    await waitFor(() => chat.prompts.filter((item) => item.participantId === "worker").length === 1, 5_000);
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
    await waitFor(() => results.urgent !== undefined, 5_000);
    assert.equal(results.urgent.delivery?.[0]?.way, "into-running-turn");
    assert.match(results.urgent.delivery?.[0]?.note, cli.said);
    assert.doesNotMatch(results.urgent.delivery?.[0]?.note, /interrupted/);
    await waitFor(() => chat.debugEvents.some(({ event }) => event === "chat.deliver-now"), 5_000);
    // Not taken in: the running turn goes on to its own end.
    if (refuseSteer) releaseLong();
    await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
    assert.equal(results.longAborted, undefined, "the running turn is never cut");
    const before = chat.storage.current.messages.find((message: any) => message.content === "Half of the old variant.");
    assert.equal(before.metadata.turnContinues, refuseSteer ? undefined : true);
    assert.notEqual(before.metadata.terminalReason, "user-stopped");
    const items = chat.storage.current.messages.map((message: any) => message.metadata?.participantRequest).filter(Boolean).flatMap((batch: any) => batch.items);
    assert.equal(items.find((item: any) => item.prompt === "Build the old variant").status, refuseSteer ? "answered" : "interrupted");
    assert.equal(items.find((item: any) => item.prompt === "Urgent correction").status, "answered");
    const said = chat.debugEvents.filter(({ event }) => event === "chat.deliver-now").map(({ payload }) => payload.way);
    assert.deepEqual(said, refuseSteer ? ["not-steered"] : ["steered"]);
  });
}

test("deliver now to a member that is not working just starts it, and says so", async () => {
  const urgent = chatParticipant({ id: "asker-urgent", handle: "urgent", ...ASKS });
  let result: any;
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker" },
    others: [urgent],
    turn: async ({ participantId, actor, service, call }) => {
      if (participantId === "asker-urgent" && call === 1) {
        result = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Urgent correction" }], deliver: "now" });
      }
      return "Done.";
    }
  });
  chat.storage.current.metadata.mainSessionParticipantId = "asker-urgent";
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
  await waitFor(() => chat.prompts.some((item) => item.participantId === "worker"), 5_000);
  assert.deepEqual(result.delivery, [{ target: "@worker", way: "started", note: "@worker was not working: it starts on the request now." }]);
  await waitFor(() => chat.storage.current.metadata.running === false, 5_000);
});

test("deliver set on one request (as members write it) applies to that target", async () => {
  const urgent = chatParticipant({ id: "asker-urgent", handle: "urgent", ...ASKS });
  let result: any;
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker" },
    others: [urgent],
    turn: async ({ participantId, actor, service, call }) => {
      if (participantId === "asker-urgent" && call === 1) {
        result = await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Urgent correction", deliver: "now" }] });
      }
      return "Done.";
    }
  });
  chat.storage.current.metadata.mainSessionParticipantId = "asker-urgent";
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
  await waitFor(() => result !== undefined, 5_000);
  assert.equal(result.delivery?.[0]?.way, "started");
  const batch = chat.storage.current.messages.find((message: any) => message.metadata?.participantRequest)!.metadata.participantRequest;
  assert.equal(batch.items[0].deliver, "now");
  await waitFor(() => chat.storage.current.metadata.running === false, 5_000);
});

test("only the main session delivers now: another member's request waits its turn, and the tool says so", async () => {
  const { chat, results } = busyWorkerChat();
  chat.storage.current.metadata.mainSessionParticipantId = undefined;
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@boss have worker build the old variant" });
  await waitFor(() => chat.prompts.filter((item) => item.participantId === "worker").length === 1, 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
  await waitFor(() => results.urgent !== undefined, 5_000);
  assert.equal(results.urgent.delivery, undefined);
  assert.equal(results.urgent.deliverRefused, "Only the chat's main session delivers a request now: this one waits its turn, as without deliver.");
  assert.equal(chat.debugEvents.some(({ event }) => event === "chat.deliver-now"), false);
  const batch = chat.storage.current.messages.find((message: any) => message.metadata?.participantRequest?.items[0]?.prompt === "Urgent correction")!.metadata.participantRequest;
  assert.equal(batch.items[0].deliver, undefined);
  assert.equal(chat.prompts.filter((item) => item.participantId === "worker").length, 1, "the running turn is not cut");
});

test("deliver takes queue or now only", async () => {
  const urgent = chatParticipant({ id: "asker-urgent", handle: "urgent", ...ASKS });
  let error: unknown;
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker" },
    others: [urgent],
    turn: async ({ participantId, actor, service, call }) => {
      if (participantId === "asker-urgent" && call === 1) {
        error = (await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "x" }], deliver: "soon" })).error;
      }
      return "Done.";
    }
  });
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent ask" });
  await waitFor(() => error !== undefined, 5_000);
  assert.equal(error, "deliver is \"queue\" or \"now\".");
});

test("a Claude Code member takes a request delivered now in its live CLI, which hands it to the running step at its next tool result: nothing is cut", async () => {
  const { chat } = busyWorkerChat();
  const parts = chatParts(chat.service);
  const controller = new AbortController();
  parts.activeRuns.chatRunControllers.set("forced-run", new Set([controller]));
  await parts.runCancel.deliverNow("chat-compact", "worker", "forced-run", "into-running-turn", "request-message");
  parts.activeRuns.chatRunControllers.delete("forced-run");
  const said = chat.debugEvents.filter(({ event }) => event === "chat.deliver-now").map(({ payload }) => payload);
  assert.deepEqual(said.map((payload) => payload.way), ["into-running-turn"]);
  assert.equal(said[0].cutRunIds, undefined, "no step is cut for it");
  assert.equal(chat.debugEvents.some(({ event }) => event === "chat.cancel.requested"), false);

  const claude = chatParticipant({ id: "claude-worker", handle: "cw", kind: "claude-code" });
  const forced = (deliver?: "now") => ({ id: "m", role: "participant", content: "", createdAt: "", metadata: { participantRequest: { items: [
    { targetParticipantId: "claude-worker", deliver }, { targetParticipantId: "codex-admin", deliver }
  ] } } }) as never;
  assert.equal(parts.turnQueue.deliveryPriority(claude, forced("now")), "live");
  // Antigravity over ACP and Grok take it into their running turn; only agy
  // in print mode (a member on a Gemini API key) has its turn cut.
  assert.equal(parts.turnQueue.deliveryPriority(chatParticipant({ kind: "gemini-cli" }), forced("now")), "live");
  assert.equal(parts.turnQueue.deliveryPriority(chatParticipant({ kind: "grok-cli" }), forced("now")), "live");
  assert.equal(parts.turnQueue.deliveryPriority(chatParticipant({ kind: "gemini-cli", hostId: "gemini-key" }), forced("now")), "next");
  assert.equal(parts.turnQueue.deliveryPriority(claude, forced()), undefined);
  // Only the request's first turn: one it starts later (an approval's resume)
  // waits its turn.
  const answered = { id: "m", role: "participant", content: "", createdAt: "", metadata: { participantRequest: { items: [
    { targetParticipantId: "claude-worker", deliver: "now", replyMessageId: "earlier-reply" }
  ] } } } as never;
  assert.equal(parts.turnQueue.deliveryPriority(claude, answered), undefined);
});

test("the main session's task cut for a message to take now says so when it resumes the main session", () => {
  const item = { targetParticipantId: "worker", targetHandle: "worker", prompt: "Build it", status: "interrupted", error: PARTICIPANT_REQUEST_CUT_BY_SEND_NOW, replyMessageId: "reply", createdAt: "", updatedAt: "" };
  const text = delegationGroupResumeText({ messages: [] } as never, chatParticipant({ handle: "main" }), [{ message: {} as never, batch: { items: [item] } as never }]);
  assert.match(text, /- @worker \(task "Build it"\): interrupted \(message reply\): Interrupted before it finished: the member was sent a message to take now/);
});
