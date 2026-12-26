import assert from "node:assert/strict";
import test from "node:test";
import type { CliAgentRunner } from "./cliAgents";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { chatDependencies, chatParts } from "./chat/test/chatParts";
import { orderTimelineBottom } from "../../shared/timelineBottom";
import { requestsLeftQueue, waitingRequests } from "../../shared/waitingMessages";
import { PARTICIPANT_REQUEST_CUT_BY_SEND_NOW, PARTICIPANT_REQUEST_TAKEN_BACK } from "./chat/constants";
import { delegationGroupResumeText } from "./chat/requests/delegationGroups";
import { chatParticipant, selfCompactingChat, waitFor } from "./chat/test/compactionFixtures";
import { mergeStoredChatMessages } from "./chat/store/mergeStoredChat";
import { turnContinuationOf } from "./chat/requests/joinedTurns";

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
  // Nothing was stopped: the member's turn went on in the reply to the
  // request delivered now, and that answer is the earlier request's too, as
  // in the CLI, where a message typed mid-turn stops nothing.
  const took = chat.storage.current.messages.find((message: any) => message.content === "Took the correction.");
  assert.deepEqual(took.metadata.continuesRunIds?.length, 1, "it names the turn it goes on from");
  const built = itemOf("Build the old variant");
  assert.equal(built.status, "answered");
  assert.equal(built.replyMessageId, took.id);
  assert.deepEqual(built.earlierReplyMessageIds, [cut.id]);
  const resume = chat.storage.current.messages.find((message: any) => message.role === "system" && message.content.startsWith("Auto-resumed @boss after member request."));
  assert.doesNotMatch(resume.content, /Interrupted before it finished/);
  assert.equal(chat.debugEvents.some(({ event, payload }) => event === "chat.deliver-now" && (payload.cutRunIds as string[] | undefined)?.length === 1), true);
});

test("a request delivered into the turn on an earlier one of the same main session comes back with it, in one wake", async () => {
  let steer!: () => void;
  const steered = new Promise<void>((resolve) => { steer = resolve; });
  const boss = chatParticipant({ id: "asker-boss", handle: "boss", ...ASKS });
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "codex-cli" },
    others: [boss],
    turn: async ({ participantId, actor, service, call, options }) => {
      if (participantId === "asker-boss") {
        if (call === 1) await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Build it" }] });
        if (call === 2) await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Correction" }], deliver: "now" });
        return `Boss turn ${call}.`;
      }
      if (call === 1) {
        await steered;
        return { content: "Half.", turnContinues: true };
      }
      (options.steerIntoRunningTurn as ((outcome: "steered") => void) | undefined)?.("steered");
      steer();
      return "Built with the correction.";
    }
  });
  chat.storage.current.metadata.mainSessionParticipantId = "asker-boss";
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "first", content: "@boss have worker build it" });
  await waitFor(() => chat.prompts.some((item) => item.participantId === "worker"), 5_000);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "second", content: "@boss correct worker" });
  await waitFor(() => chat.replies().some((message) => message.content === "Boss turn 3."), 10_000);
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  const prompts = chat.prompts.filter((item) => item.participantId === "asker-boss").map((item) => item.prompt);
  assert.equal(prompts.length, 3, "woken once");
  assert.match(prompts[2]!, /2 requests of yours have ended, all with the same reply/);
  assert.match(prompts[2]!, /Half\./, "what it wrote before the correction too");
});

/** When a message was sent, as its member reads it. */
const SENT = "\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d [+-]\\d\\d:\\d\\d";

test("a request delivered now takes along what the main session asked before it and still waits, in order; other members' requests keep their place", async () => {
  const boss = chatParticipant({ id: "asker-boss", handle: "boss", ...ASKS });
  const other = chatParticipant({ id: "asker-other", handle: "other", ...ASKS });
  let release!: () => void;
  const busy = new Promise<void>((resolve) => { release = resolve; });
  const raw: string[] = [];
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "grok-cli" },
    others: [boss, other],
    turn: async ({ participantId, prompt, actor, service, call, options }) => {
      if (participantId !== "worker") {
        const asks = participantId === "asker-other" ? ["Other question"] : ["First part", "Second part", "Stop: use plan B"];
        if (call <= asks.length) await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: asks[call - 1]! }], ...(call === 3 ? { deliver: "now" } : {}) });
        return `${participantId} ${call}.`;
      }
      raw.push(prompt);
      if (call === 1) await busy;
      (options.steerIntoRunningTurn as ((outcome: "steered") => void) | undefined)?.("steered");
      if (call === 2) release();
      return `Worker ${call}.`;
    }
  });
  chat.storage.current.metadata.mainSessionParticipantId = "asker-boss";
  const say = async (content: string, reply: string) => {
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: reply, content });
    await waitFor(() => chat.replies().some((message) => message.content === reply), 5_000);
  };
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long", content: "@worker do the long task" });
  await waitFor(() => raw.length === 1, 5_000);
  await say("@boss one", "asker-boss 1.");
  await say("@other ask", "asker-other 1.");
  await say("@boss two", "asker-boss 2.");
  await say("@boss now", "asker-boss 3.");
  await waitFor(() => raw.length === 3 && chat.storage.current.metadata.running === false, 10_000);
  assert.match(raw[0]!, new RegExp(`(^|\\n)@worker do the long task\\n\\n<<<APP ([0-9a-f]{8})>>>\\nSent ${SENT}\\.`), "her words first, then when she sent them");
  assert.deepEqual([...raw[1]!.matchAll(new RegExp(`<<<REQUEST [0-9a-f]{8} from @boss, ${SENT}>>>\\n(.*)`, "g"))].map((match) => match[1]), ["First part", "Second part", "Stop: use plan B"]);
  assert.match(raw[1]!, /The last of these 3 requests is to be taken now\. The 2 before it were sent to you earlier/);
  assert.match(raw[2]!, /Other question/, "what another member asked waited as before");
  const items = chat.storage.current.messages.flatMap((message: any) => message.metadata?.participantRequest?.requesterParticipantId === "asker-boss" ? message.metadata.participantRequest.items : []);
  assert.deepEqual(items.map((item: any) => item.status), ["answered", "answered", "answered"]);
  assert.equal(new Set(items.map((item: any) => item.replyMessageId)).size, 1);
  assert.equal(chat.prompts.filter((item) => item.participantId === "asker-boss").length, 4, "woken once with the reply to all three");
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

test("User Send now steers a Codex turn started by a deliver-now request and its final reply answers the original requester", async () => {
  const { chat, results, releaseLong } = busyWorkerChat("codex-cli");
  const conversationId = chat.conversation.id;
  await chat.service.sendMessage({ conversationId, runId: "ask", content: "@urgent tell worker now" });
  await waitFor(() => Boolean(results.steer), 5_000);
  const queue = chatParts(chat.service).turnQueue;
  const [running] = queue.runningTurnRunIds(conversationId, "worker");
  await chat.service.sendMessage({ conversationId, runId: "follow-up", content: "@worker Urgent correction two" });
  await waitFor(() => queue.memberActivity(conversationId, "worker").waiting === 1, 5_000);
  const sent = chat.service.sendNow(running!);
  try {
    await waitFor(() => chat.debugEvents.some(({ event, payload }) => event === "chat.deliver-now" && payload.way === "steered"), 5_000);
  } finally {
    releaseLong();
    await sent;
  }
  await waitFor(() => chat.storage.current.metadata.running === false, 5_000);
  const messages = chat.storage.current.messages;
  const finalReply = messages.find((message: any) => message.content === "Took the correction.");
  const request = messages.find((message: any) => message.metadata?.participantRequest)?.metadata.participantRequest.items[0];
  assert.deepEqual(finalReply?.metadata?.continuesRunIds, [running]);
  assert.equal(request.status, "answered");
  assert.equal(request.replyMessageId, finalReply.id);
});

test("an unnamed Send now delivers all waiting Codex messages in order once the first prompt reaches its CLI", async () => {
  const received: string[] = [];
  const grants: string[] = [];
  let endSegment = () => {};
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "codex-cli" },
    turn: async ({ prompt, options, call, actor }) => {
      received.push(prompt.match(/TASK_[ABC]/g)!.at(-1)!);
      grants.push(actor.runId);
      if (call > 1) {
        (options.steerIntoRunningTurn as (outcome: "steered") => void)("steered");
        endSegment();
      }
      if (call === 3) return "All three done.";
      await new Promise<void>((resolve) => { endSegment = resolve; });
      return { content: "Progress.", turnContinues: true };
    }
  });
  const runner = chatDependencies(chat.service).cliRunner;
  const run = runner.run.bind(runner);
  let acceptFirst!: () => void;
  runner.run = (...args: Parameters<CliAgentRunner["run"]>) => {
    if (!acceptFirst) {
      acceptFirst = args[6]?.onPromptSent ?? (() => {});
      args[6] = { ...args[6], onPromptSent: undefined };
    }
    return run(...args);
  };
  const id = chat.conversation.id;
  const send = (task: string) => chat.service.sendMessage({ conversationId: id, runId: task, content: `@worker ${task}` });
  await send("TASK_A");
  await waitFor(() => received.length === 1, 5_000);
  const queue = chatParts(chat.service).turnQueue;
  const [original] = queue.runningTurnRunIds(id, "worker");
  await send("TASK_B");
  await send("TASK_C");
  await waitFor(() => queue.memberActivity(id, "worker").waiting === 2, 5_000);
  const sent = chat.service.sendNow(original!);
  try {
    await waitFor(() => queue.memberActivity(id, "worker").waiting === 0, 5_000);
    assert.deepEqual(received, ["TASK_A"]);
    acceptFirst();
    await waitFor(() => received.length === 3, 5_000);
    assert.deepEqual(received, ["TASK_A", "TASK_B", "TASK_C"]);
    assert.equal(grants[1], original, "before Codex accepts the second message the original run owns app tools");
    assert.notEqual(grants[2], original, "the second message owns app tools after acceptance");
  } finally {
    acceptFirst();
    endSegment();
    await sent;
  }
  await waitFor(() => chat.storage.current.metadata.running === false, 5_000);
});

for (const stalledStart of [false, true]) {
  test(stalledStart
    ? "Send now recovers a Codex start that never acknowledges the original prompt"
    : "Send now acts on the first refused Codex steer while another input waits for its fallback", async () => {
    const { chat } = busyWorkerChat("codex-cli");
    const { turnQueue, runCancel } = chatParts(chat.service);
    runCancel.promptSentWaitMs = 100;
    const calls: string[] = [];
    let releaseOriginal!: () => void;
    const originalEnded = new Promise<void>((resolve) => { releaseOriginal = resolve; });
    chatDependencies(chat.service).cliRunner.run = async (...args: Parameters<CliAgentRunner["run"]>) => {
      const [participant, prompt, , , , signal, options] = args;
      const task = prompt.match(/TASK_[ABC]/g)!.at(-1)!;
      calls.push(task);
      if (task === "TASK_A") {
        if (!stalledStart) options?.onPromptSent?.();
        signal!.addEventListener("abort", releaseOriginal, { once: true });
        await originalEnded;
      } else {
        options?.steerIntoRunningTurn?.("not-steered");
        await originalEnded;
        options?.onPromptSent?.();
      }
      return { participant, ok: true, content: task, durationMs: 1 };
    };
    const conversationId = chat.conversation.id;
    const send = (task: string) => chat.service.sendMessage({ conversationId, runId: task, content: `@worker ${task}` });
    await send("TASK_A");
    await waitFor(() => calls.length === 1, 5_000);
    const [original] = turnQueue.runningTurnRunIds(conversationId, "worker");
    await send("TASK_B");
    await send("TASK_C");
    await waitFor(() => turnQueue.memberActivity(conversationId, "worker").waiting === 2, 5_000);
    const sent = chat.service.sendNow(original!);
    try {
      await waitFor(() => calls.length === 3, 5_000);
      assert.deepEqual(calls, ["TASK_A", "TASK_B", "TASK_C"]);
      assert.ok(chat.debugEvents.some(({ event, payload }) => event === "chat.cancel.requested" && payload.runId === original));
    } finally {
      releaseOriginal();
      await sent;
    }
  });
}

const TAKES_MID_TURN = {
  "codex-cli": { name: "Codex", said: /as a message typed into Codex mid-turn \(Codex steers the turn with it\)/ },
  "gemini-cli": { name: "Antigravity", said: /as Antigravity's own send-now does \(the message joins the current turn and the agent reads it after its current step\)/ },
  "grok-cli": { name: "Grok", said: /as Grok's own Send now does \(it reads the message at its next tool call, or once the reply it is writing is done, in the same turn\)/ }
} as const;
for (const [kind, cli] of Object.entries(TAKES_MID_TURN) as Array<[keyof typeof TAKES_MID_TURN, (typeof TAKES_MID_TURN)[keyof typeof TAKES_MID_TURN]]>) for (const refuseSteer of [false, true]) {
  test(refuseSteer
    ? `a ${cli.name} member that cannot take it in its running turn has that turn cut for it and takes the request at once (Send now always takes effect)`
    : `deliver now goes into a busy ${cli.name} member's running turn: the reply so far goes on in the request's reply, nothing is cut`, async () => {
    const { chat, results } = busyWorkerChat(kind);
    results.refuseSteer = refuseSteer;
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "long-run", content: "@boss have worker build the old variant" });
    await waitFor(() => chat.prompts.filter((item) => item.participantId === "worker").length === 1, 5_000);
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "urgent-run", content: "@urgent tell worker now" });
    await waitFor(() => results.urgent !== undefined, 5_000);
    assert.equal(results.urgent.delivery?.[0]?.way, "into-running-turn");
    assert.match(results.urgent.delivery?.[0]?.note, cli.said);
    assert.match(results.urgent.delivery?.[0]?.note, new RegExp(`If ${cli.name} cannot take it there, its running turn is interrupted`));
    await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
    assert.equal(results.longAborted, refuseSteer ? true : undefined, refuseSteer ? "cut for the request" : "the running turn is never cut");
    const before = chat.storage.current.messages.find((message: any) => message.content === "Half of the old variant.");
    assert.equal(before.metadata.turnContinues, true, "the reply so far goes on in the request's reply");
    assert.notEqual(before.metadata.terminalReason, "user-stopped");
    const items = chat.storage.current.messages.map((message: any) => message.metadata?.participantRequest).filter(Boolean).flatMap((batch: any) => batch.items);
    const took = chat.storage.current.messages.find((message: any) => message.content === "Took the correction.");
    const built = items.find((item: any) => item.prompt === "Build the old variant");
    assert.equal(built.status, "answered", "the turn went on, nothing was stopped: the earlier request gets the answer it ended with");
    assert.equal(built.replyMessageId, took.id);
    assert.equal(took.metadata.turnBeganAt, before.metadata.turnStartedAt ?? before.createdAt, "the member's row counts the whole turn");
    assert.equal(items.find((item: any) => item.prompt === "Urgent correction").status, "answered");
    const said = chat.debugEvents.filter(({ event }) => event === "chat.deliver-now").map(({ payload }) => payload.way);
    assert.deepEqual(said, refuseSteer ? ["interrupt-and-restart"] : ["steered"]);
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

test("the member's Stop while a request delivered now waits in its live CLI ends that request as stopped: no reply of it is left waiting", async () => {
  const urgent = chatParticipant({ id: "asker-urgent", handle: "urgent", ...ASKS });
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "claude-code" },
    others: [urgent],
    turn: async ({ participantId, actor, service, call, signal, options }) => {
      if (participantId === "asker-urgent") {
        if (call === 1) await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: "Urgent correction" }], deliver: "now" });
        return "Asked now.";
      }
      (options.warm as { onMessageWritten?: () => void } | undefined)?.onMessageWritten?.();
      await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
      return "";
    }
  });
  chat.storage.current.metadata.mainSessionParticipantId = "asker-urgent";
  const messages = (): any[] => chat.storage.current.messages;
  const conversationId = chat.conversation.id;
  await chat.service.sendMessage({ conversationId, runId: "long", content: "@worker build it" });
  await waitFor(() => chat.prompts.length === 1, 5_000);
  await chat.service.sendMessage({ conversationId, runId: "urgent-run", content: "@urgent tell worker now" });
  await waitFor(() => messages().filter((message) => message.participantId === "worker" && message.status === "pending").length === 2, 5_000);
  await waitFor(() => chat.prompts.length === 3, 5_000);
  for (const runId of chatParts(chat.service).turnQueue.runningTurnRunIds(conversationId, "worker")) void chat.service.cancelRun(runId, { memberStop: true });
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.deepEqual(messages().filter((message) => message.status === "pending" || message.metadata?.turnQueued), []);
  const [item] = messages().flatMap((message) => message.metadata?.participantRequest?.items ?? []);
  assert.equal(item.status, "interrupted");
});

test("an urgent request the User takes back while it waits in the member's live CLI leaves alone: the earlier one that went along waits again and gets a turn of its own", async () => {
  const boss = chatParticipant({ id: "asker-boss", handle: "boss", ...ASKS });
  let release!: () => void;
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "claude-code" },
    others: [boss],
    turn: async ({ participantId, prompt, actor, service, call, signal, options }) => {
      if (participantId === "asker-boss") {
        if (call <= 2) await service.requestParticipantsFromTool(actor, { requests: [{ target: "worker", prompt: call === 1 ? "First part" : "Use plan B" }], ...(call === 2 ? { deliver: "now" } : {}) });
        return `Boss ${call}.`;
      }
      (options.warm as { onMessageWritten?: () => void } | undefined)?.onMessageWritten?.();
      if (call === 1) await new Promise<void>((resolve) => { release = resolve; });
      // Held in the CLI's queue behind the running step until it is taken back.
      if (/Use plan B/.test(prompt)) await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
      return signal?.aborted ? "" : `Worker ${call}.`;
    }
  });
  chat.storage.current.metadata.mainSessionParticipantId = "asker-boss";
  const conversationId = chat.conversation.id;
  const messages = (): any[] => chat.storage.current.messages;
  const requests = () => messages().filter((message) => message.metadata?.participantRequest);
  const waiting = () => [...waitingRequests(messages(), "worker").keys()];
  const workerPrompts = () => chat.prompts.filter((item) => item.participantId === "worker").map((item) => item.prompt);
  await chat.service.sendMessage({ conversationId, runId: "long", content: "@worker build it" });
  await waitFor(() => workerPrompts().length === 1, 5_000);
  await chat.service.sendMessage({ conversationId, runId: "ask-1", content: "@boss one" });
  await waitFor(() => waiting().length === 1, 5_000);
  await chat.service.sendMessage({ conversationId, runId: "ask-2", content: "@boss now" });
  await waitFor(() => workerPrompts().length === 2, 5_000);
  const [first, urgent] = requests();
  assert.match(workerPrompts()[1]!, /First part[^]*Use plan B/);
  assert.deepEqual(waiting(), [urgent.id], "the one that went along has no Send now or × of its own");
  assert.deepEqual(orderTimelineBottom(messages(), (row) => row, (row) => row.createdAt, messages(), "worker").slice(-3).map((row) => row.metadata.participantRequest ? row.id : "reply"), [first.id, urgent.id, "reply"], "both wait at the bottom, in the order they were made");
  assert.equal(chat.service.cancelRun(waitingRequests(messages(), "worker").get(urgent.id)!.runId), true);
  await waitFor(() => waiting()[0] === first.id, 5_000);
  release();
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.equal(workerPrompts().length, 3);
  assert.match(workerPrompts()[2]!, /First part/);
  assert.doesNotMatch(workerPrompts()[2]!, /Use plan B/);
  assert.deepEqual(requests().map((message) => [message.metadata.participantRequest.items[0].status, message.metadata.participantRequest.items[0].error]), [["answered", undefined], ["interrupted", PARTICIPANT_REQUEST_TAKEN_BACK]]);
  assert.deepEqual([...requestsLeftQueue(messages(), "worker")], [urgent.id]);
});

test("the main session's task cut for a message to take now says so when it resumes the main session", () => {
  const item = { targetParticipantId: "worker", targetHandle: "worker", prompt: "Build it", status: "interrupted", error: PARTICIPANT_REQUEST_CUT_BY_SEND_NOW, replyMessageId: "reply", createdAt: "", updatedAt: "" };
  const text = delegationGroupResumeText({ messages: [] } as never, chatParticipant({ handle: "main" }), [{ message: {} as never, batch: { items: [item] } as never }]);
  assert.match(text, /- @worker \(task "Build it"\): interrupted \(message reply\): Interrupted before it finished: the member was sent a message to take now/);
});

test("a comment under its task waits for a busy Codex member's turn to end, as her plain send does; her Send now on it steers it into that turn, nothing cut", async () => {
  let releaseLong!: () => void;
  let steerLong!: () => void;
  const steered: string[] = [];
  const chat = selfCompactingChat({
    participant: { id: "worker", handle: "worker", kind: "codex-cli" },
    turn: async ({ call, signal, options }) => {
      if (call === 1) {
        const joined = await new Promise<boolean>((resolve) => {
          releaseLong = () => resolve(false);
          steerLong = () => resolve(true);
          signal?.addEventListener("abort", () => resolve(false), { once: true });
        });
        return joined ? { content: "Half of the build.", turnContinues: true } : "The build.";
      }
      const steer = options.steerIntoRunningTurn as ((outcome: "steered") => void) | undefined;
      if (steer) {
        steered.push("steered");
        steer("steered");
        steerLong();
      }
      return "Answered under the task.";
    }
  });
  const conversationId = chat.conversation.id;
  await chat.service.sendMessage({ conversationId, runId: "long", content: "@worker build it" });
  await waitFor(() => chat.prompts.length === 1, 5_000);
  const queue = chatParts(chat.service).turnQueue;
  const [running] = queue.runningTurnRunIds(conversationId, "worker");
  const notice = {
    id: "notice-1", role: "system", content: "User commented on task \"Ship\"", createdAt: new Date().toISOString(), status: "done",
    metadata: { serverWriter: "server", taskNotice: { kind: "comment", taskId: "t1", project: "/p", taskTitle: "Ship", column: "In progress", participantId: "worker", reason: "assignee", by: "User", commentId: "c1", body: "Hold the release." } }
  } as any;
  chat.storage.current.messages.push(notice);
  const conversation = chat.storage.current;
  const worker = conversation.metadata.participants.find((item: any) => item.id === "worker");
  const told = chatParts(chat.service).turnQueue.runParticipantTurnSerialized(conversation, worker, notice, "notice-run", undefined, undefined, {});
  await waitFor(() => queue.memberActivity(conversationId, "worker").waiting === 1, 5_000);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(chat.prompts.length, 1, "it is not typed into Codex's running turn: it waits, as her plain send");
  const sent = chat.service.sendNow(running!, "notice-run");
  try {
    await waitFor(() => steered.length === 1, 5_000);
  } finally {
    releaseLong();
    await sent;
  }
  await told;
  assert.deepEqual(steered, ["steered"], "Send now steers it into the running turn");
  assert.match(chat.prompts[1]!.prompt, /Hold the release\./);
  const half = chat.storage.current.messages.find((message: any) => message.content === "Half of the build.");
  assert.equal(half?.metadata?.terminalReason === "user-stopped", false, "nothing was cut");
  const answer = chat.storage.current.messages.find((message: any) => message.content === "Answered under the task.");
  assert.deepEqual(answer?.metadata?.continuesRunIds, [running], "the turn goes on in the comment's reply");
});


test("a pending reply keeps the turns it goes on from when an older copy of it is merged in", () => {
  // Its run stamped them as it started, while another run of the member still
  // held the copy from before: saving that copy must not drop them, or the
  // request its turn went on from ends interrupted.
  const pending = (metadata: Record<string, unknown>) => ({ id: "r2", role: "participant", participantId: "worker", content: "", status: "pending", createdAt: "2026-12-02T10:00:00.000Z", metadata }) as any;
  const stored = [pending({ runId: "run-2", continuesRunIds: ["run-1"] })];
  const current = [pending({ runId: "run-2" })];
  assert.deepEqual(mergeStoredChatMessages(stored, current)[0]!.metadata?.continuesRunIds, ["run-1"]);
});


test("the reply a turn goes on in is one whose message reached the CLI: one that failed before it is passed over", () => {
  // Two messages were delivered while run-1's turn ran; the first failed
  // while it was prepared, the second joined the turn.
  const reply = (id: string, status: string) => ({ id, role: "participant", participantId: "worker", content: "", status, createdAt: "2026-12-02T10:00:00.000Z", metadata: { continuesRunIds: ["run-1"] } }) as any;
  const chat = { messages: [reply("failed", "error"), reply("joined", "done")] } as any;
  assert.equal(turnContinuationOf(chat, "worker", "run-1")?.id, "joined");
  assert.equal(turnContinuationOf({ messages: [reply("failed", "error")] } as any, "worker", "run-1")?.id, "failed", "every one failed: the turn ended with that failure");
});
