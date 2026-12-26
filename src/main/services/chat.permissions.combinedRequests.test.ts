import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { participantRequestVisibleRootId } from "../../shared/chatParticipantRequestThreads";
import { waitingRequests } from "../../shared/waitingMessages";
import { chatParts } from "./chat/test/chatParts";
import { chatParticipant, selfCompactingChat, waitFor } from "./chat/test/compactionFixtures";
import * as fixtures from "./chat/test/permissionFixtures";
import { TurnQueue } from "./chat/turns/turnQueue";
import type { HubOp } from "../../shared/hubOps";
import type { ChatMessage } from "../../shared/types";

// Requests from other members that piled up for a busy member go out in one
// turn when it frees up, as each dedicated CLI sends what was queued while it
// worked (the User, 2026-11-27).

const ASKS = { permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestParticipants: "allow" }) };

/** A member busy with the User's task while askers each ask it something. */
function busyMemberWithAskers(count: number, holdCombined?: Promise<void>, member: Partial<import("../../shared/types").ChatParticipant> = {}) {
  const askers = Array.from({ length: count }, (_, index) => chatParticipant({ id: `asker${index + 1}`, handle: `asker${index + 1}`, ...ASKS }));
  let releaseBusy!: () => void;
  const busy = new Promise<void>((resolve) => { releaseBusy = resolve; });
  const asked: Record<string, any> = {};
  const actors: any[] = [];
  const chat = selfCompactingChat({
    participant: member,
    others: askers,
    turn: async ({ participantId, prompt, actor, service, call }) => {
      if (participantId === "codex-admin") actors.push(actor);
      if (participantId.startsWith("asker")) {
        if (call === 1) asked[participantId] = await service.requestParticipantsFromTool(actor, { requests: [{ target: "admin", prompt: `Question from ${participantId}` }] });
        return call === 1 ? "Asked admin." : `Thanks (${participantId}).`;
      }
      if (call === 1) {
        await busy;
        return "Busy work done.";
      }
      if (holdCombined) await holdCombined;
      const questions = [...prompt.matchAll(/Question from (asker\d)/g)].map((match) => match[1]);
      return `Answered ${questions.join(", ")}.`;
    }
  });
  return { chat, asked, releaseBusy, askers, actors };
}

async function ask(chat: ReturnType<typeof selfCompactingChat>, asked: Record<string, any>, asker: string): Promise<void> {
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: `run-${asker}`, content: `@${asker} ask admin` });
  await waitFor(() => asked[asker]?.status === "running", 5_000);
}

const adminPrompts = (chat: ReturnType<typeof selfCompactingChat>) => chat.prompts.filter((item) => item.participantId === "codex-admin").map((item) => item.prompt);
const itemFor = (chat: ReturnType<typeof selfCompactingChat>, asker: string) => chat.storage.current.messages
  .find((message: any) => message.metadata?.participantRequest?.requesterParticipantId === asker)!.metadata.participantRequest.items[0];

test("three requests queued for a busy member go out in one turn when it frees up, and each requester gets that reply", async () => {
  const { chat, asked, releaseBusy } = busyMemberWithAskers(3);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
  await waitFor(() => adminPrompts(chat).length === 1, 5_000);
  for (const asker of ["asker1", "asker2", "asker3"]) await ask(chat, asked, asker);
  await waitFor(() => waitingRequests(chat.storage.current.messages, "codex-admin").size === 3, 5_000);
  releaseBusy();
  await waitFor(() => ["asker1", "asker2", "asker3"].every((asker) => chat.prompts.filter((item) => item.participantId === asker).length === 2), 8_000);
  const prompts = adminPrompts(chat);
  assert.equal(prompts.length, 2, "one turn for all three");
  assert.deepEqual([...prompts[1].matchAll(/Question from (asker\d)/g)].map((match) => match[1]), ["asker1", "asker2", "asker3"], "in the order they were asked");
  assert.match(prompts[1], /These 3 requests waited for you while you were busy/);
  const reply = chat.replies().find((message) => message.content === "Answered asker1, asker2, asker3.");
  assert.ok(reply);
  for (const asker of ["asker1", "asker2", "asker3"]) {
    const item = itemFor(chat, asker);
    assert.equal(item.status, "answered", asker);
    assert.equal(item.replyMessageId, reply.id, asker);
    const resumed = chat.prompts.filter((entry) => entry.participantId === asker)[1].prompt;
    assert.match(resumed, /Answered asker1, asker2, asker3\./, `${asker} is resumed with the answer`);
  }
  const combined = chat.debugEvents.find(({ event }) => event === "chat.requests.combined");
  assert.equal((combined?.payload.combinedRequestMessageIds as string[]).length, 2);
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
});

test("one reply to several requests of one member wakes it once, whether they went out together or one was delivered into the turn on another", async () => {
  let release!: () => void;
  const busy = new Promise<void>((resolve) => { release = resolve; });
  const asker = chatParticipant({ id: "asker1", handle: "asker1", ...ASKS });
  const chat = selfCompactingChat({
    others: [asker],
    turn: async ({ participantId, prompt, actor, service, call }) => {
      if (participantId === "asker1") {
        if (call <= 3) await service.requestParticipantsFromTool(actor, { requests: [{ target: "admin", prompt: `Question ${call}` }] });
        return `Turn ${call}.`;
      }
      if (call === 1) await busy;
      return `Answered ${[...prompt.matchAll(/Question (\d)/g)].map((match) => match[1]).join(", ")}.`;
    }
  });
  const askerPrompts = () => chat.prompts.filter((item) => item.participantId === "asker1").map((item) => item.prompt);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
  await waitFor(() => adminPrompts(chat).length === 1, 5_000);
  for (const turn of [1, 2, 3]) {
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: `ask-${turn}`, content: "@asker1 ask admin" });
    await waitFor(() => chat.replies().some((message) => message.content === `Turn ${turn}.`), 5_000);
  }
  release();
  await waitFor(() => chat.replies().some((message) => message.content === "Turn 4."), 8_000);
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  assert.equal(askerPrompts().length, 4, "woken once");
  assert.match(askerPrompts()[3]!, /3 requests of yours have ended, all with the same reply:\n- @admin \(request "Question 1"\): answered/);
  assert.equal(askerPrompts()[3]!.match(/Answered 1, 2, 3\./g)?.length, 1, "and given the reply once");
  const batches = chat.storage.current.messages.flatMap((message: any) => message.metadata?.participantRequest ?? []);
  assert.equal(new Set(batches.map((batch: any) => batch.autoResumeMessageId)).size, 1);
  assert.deepEqual(batches.map((batch: any) => batch.status), ["completed", "completed", "completed"]);
});

test("the User's message waiting between requests keeps its place: the requests behind it go out in the turn after it", async () => {
  const { chat, asked, releaseBusy } = busyMemberWithAskers(3);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
  await waitFor(() => adminPrompts(chat).length === 1, 5_000);
  await ask(chat, asked, "asker1");
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run-2", content: "@admin and one more thing from me" });
  await ask(chat, asked, "asker2");
  await ask(chat, asked, "asker3");
  releaseBusy();
  await waitFor(() => adminPrompts(chat).length === 4, 8_000);
  const prompts = adminPrompts(chat);
  assert.deepEqual([...prompts[1].matchAll(/Question from (asker\d)/g)].map((match) => match[1]), ["asker1"]);
  assert.match(prompts[2], /one more thing from me/);
  assert.deepEqual([...prompts[3].matchAll(/Question from (asker\d)/g)].map((match) => match[1]), ["asker2", "asker3"]);
  await waitFor(() => ["asker1", "asker2", "asker3"].every((asker) => itemFor(chat, asker).status === "answered"), 8_000);
  assert.notEqual(itemFor(chat, "asker1").replyMessageId, itemFor(chat, "asker2").replyMessageId);
  assert.equal(itemFor(chat, "asker2").replyMessageId, itemFor(chat, "asker3").replyMessageId);
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
});

test("a request stopped after it went out with another ends stopped; the one whose turn it went out in is answered", async () => {
  let releaseAnswer!: () => void;
  const answering = new Promise<void>((resolve) => { releaseAnswer = resolve; });
  const { chat, asked, releaseBusy } = busyMemberWithAskers(2, answering);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
  await waitFor(() => adminPrompts(chat).length === 1, 5_000);
  await ask(chat, asked, "asker1");
  await ask(chat, asked, "asker2");
  releaseBusy();
  await waitFor(() => adminPrompts(chat).length === 2, 5_000);
  // The run of asker2's request, which went out in asker1's turn and has no bubble of its own.
  const runs = chatParts(chat.service).activeRuns.chatRunMeta;
  const absorbed = [...runs.entries()].find(([, meta]) => meta.participantId === "codex-admin" && !meta.pendingMessageId)?.[0];
  assert.ok(absorbed);
  chat.service.cancelRun(absorbed);
  await waitFor(() => itemFor(chat, "asker2").status === "interrupted", 5_000);
  releaseAnswer();
  await waitFor(() => itemFor(chat, "asker1").status === "answered", 5_000);
  assert.equal(itemFor(chat, "asker2").status, "interrupted");
  assert.equal(adminPrompts(chat).length, 2, "it did not run again on its own");
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
});

test("only requests right behind the one that begins go out with it, at most within the size of one request", () => {
  const queue = new TurnQueue({ host: { runsHere: () => true } } as never);
  const message = (id: string) => ({ id, role: "participant", content: id, createdAt: "", status: "done" }) as never;
  const reserve = () => queue.reserveParticipantTurn("chat", "member");
  const lead = reserve();
  queue.markCombinable(lead, message("r1"), 10, "run-r1");
  const r2 = reserve();
  queue.markCombinable(r2, message("r2"), 10, "run-r2");
  const r3 = reserve();
  queue.markCombinable(r3, message("r3"), 30, "run-r3");
  const r4 = reserve();
  queue.markCombinable(r4, message("r4"), 5, "run-r4");
  void lead.wait();
  const reply = Promise.resolve([]);
  const taken = queue.takeCombinableTurns(lead, "chat", "member", reply, 40);
  assert.deepEqual(taken.map((item: any) => item.id), ["r2"], "r3 would pass the size; r4 behind it keeps its place");
  assert.equal(queue.combinedInto(r2), reply);
  assert.equal(queue.combinedInto(r3), undefined);

  const queue2 = new TurnQueue({ host: { runsHere: () => true } } as never);
  const lead2 = queue2.reserveParticipantTurn("chat", "member");
  queue2.markCombinable(lead2, message("a"), 1, "run-a");
  queue2.reserveParticipantTurn("chat", "member", "exclusive", { byUser: true });
  const after = queue2.reserveParticipantTurn("chat", "member");
  queue2.markCombinable(after, message("b"), 1, "run-b");
  void lead2.wait();
  assert.deepEqual(queue2.takeCombinableTurns(lead2, "chat", "member", reply, 100), [], "the User's message keeps its place");
});

/** Three members on this computer ask a member that runs on a machine,
 *  busy with the first request; the test plays the machine. */
async function machineMemberAskedThrice(options: { refuseSecondTurn?: boolean } = {}) {
  const askers = ["one", "two", "three"].map((handle) => ({ ...fixtures.chatParticipant("codex-cli", { requestParticipants: "allow" }), id: handle, handle }));
  const target = { ...fixtures.chatParticipant("codex-cli"), id: "far", handle: "far", homeMachineId: "machine-1" };
  const conversation = fixtures.chatConversation([...askers, target]);
  const { service, storage, tempRoot } = fixtures.testService({
    conversation,
    run: async (participant: any) => ({ participant, ok: true, content: "Thanks.", durationMs: 1 })
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  const link = fixtures.fakeServerLink("desktop-device");
  if (options.refuseSecondTurn) {
    // The server refuses the second turn asked of the member.
    const answered = link.opAnswered;
    link.opAnswered = (async (opId: string) => {
      const asks = link.ops.filter((op) => op.kind === "turn.request");
      return asks.length === 2 && asks[1].opId === opId ? { status: "rejected" as const, seq: 1, reason: "its machine is being updated" } : answered(opId);
    }) as typeof link.opAnswered;
  }
  service.setServerLink(link);
  const turnRequests = () => link.ops.filter((op): op is Extract<HubOp, { kind: "turn.request" }> => op.kind === "turn.request" && op.participantId === target.id);
  const requestMessage = (handle: string) => storage.current.messages.find((message: ChatMessage) => message.metadata?.participantRequest?.requesterParticipantId === handle)!;
  for (const asker of askers) {
    await service.requestParticipantsFromTool(fixtures.participantRequestActor(asker), { requests: [{ target: target.handle, prompt: `Question from ${asker.handle}` }] });
    if (asker.handle === "one") await fixtures.waitFor(() => turnRequests().length === 1, 5_000);
  }
  await fixtures.waitFor(() => ["two", "three"].every((handle) => requestMessage(handle)), 5_000);
  // Its turn for the first request ends: the next goes out with the one behind it.
  await fixtures.memberDeviceAnswers(service, turnRequests()[0], { participant: target, content: "Answered one." });
  await fixtures.waitFor(() => turnRequests().length >= 2, 5_000);
  return { service, storage, link, target, turnRequests, requestMessage };
}

test("a member on a machine gets the requests that waited in one turn, and each is answered by its reply", async () => {
  const { service, target, turnRequests, requestMessage } = await machineMemberAskedThrice();
  const second = turnRequests()[1];
  assert.equal(second.messageId, requestMessage("two").id);
  assert.deepEqual(second.request?.combined, [requestMessage("three").id], "the machine is told which requests go out with it");
  await fixtures.memberDeviceAnswers(service, second, { participant: target, content: "Answered two and three.", metadata: { combinedRequestMessageIds: [requestMessage("three").id] } });
  await fixtures.waitFor(() => ["two", "three"].every((handle) => requestMessage(handle).metadata!.participantRequest!.items[0].status === "answered"), 5_000);
  assert.equal(requestMessage("three").metadata!.participantRequest!.items[0].replyMessageId, requestMessage("two").metadata!.participantRequest!.items[0].replyMessageId);
  assert.equal(turnRequests().length, 2, "no turn of its own for the third");
});

test("a machine whose program does not take requests together answers only the first: the one behind it runs on its own", async () => {
  const { service, target, turnRequests, requestMessage } = await machineMemberAskedThrice();
  await fixtures.memberDeviceAnswers(service, turnRequests()[1], { participant: target, content: "Answered two." });
  await fixtures.waitFor(() => turnRequests().length === 3, 5_000);
  assert.equal(turnRequests()[2].messageId, requestMessage("three").id);
  assert.equal(turnRequests()[2].request?.combined, undefined);
  await fixtures.memberDeviceAnswers(service, turnRequests()[2], { participant: target, content: "Answered three." });
  await fixtures.waitFor(() => requestMessage("three").metadata!.participantRequest!.items[0].status === "answered", 5_000);
  assert.notEqual(requestMessage("three").metadata!.participantRequest!.items[0].replyMessageId, requestMessage("two").metadata!.participantRequest!.items[0].replyMessageId);
});

test("a machine asked for a turn with requests that go out together prompts its member with all of them and says so on the reply", async () => {
  const askers = [chatParticipant({ id: "a1", handle: "a1", ...ASKS }), chatParticipant({ id: "a2", handle: "a2", ...ASKS })];
  const chat = selfCompactingChat({ participant: { homeMachineId: "box" }, others: askers, turn: async () => "Answered both." });
  const parts = chatParts(chat.service);
  chat.service.setHostMachineId("box");
  parts.host.machineRuntime = true;
  const link = (await import("./chat/test/compactionFixtures")).fakeServerLink("machine-device");
  chat.service.setServerLink(link);
  const request = (id: string, asker: string) => ({
    id, role: "participant", participantId: asker, content: `Question from ${asker}`, createdAt: new Date().toISOString(), status: "done",
    metadata: { threadId: id, serverSeq: 9, serverWriter: "desktop-device", participantRequest: {
      id: `batch-${id}`, requesterParticipantId: asker, requesterHandle: asker, status: "running", source: "mcp", resumeRequester: true,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      items: [{ targetParticipantId: "codex-admin", targetHandle: "admin", prompt: `Question from ${asker}`, status: "running", updatedAt: new Date().toISOString() }] } }
  });
  chat.storage.current.messages.push(request("req-1", "a1"), request("req-2", "a2"));
  const turn = { runId: "turn-combined", conversationId: chat.conversation.id, messageId: "req-1", participantId: "codex-admin", state: "requested" as const,
    requestedBy: "desktop-device", request: { kind: "turn", combined: ["req-2"] } };
  await chat.service.startServerTurn(turn);
  await waitFor(() => chat.replies().some((message) => message.content === "Answered both."), 5_000);
  assert.deepEqual([...chat.prompts[0].prompt.matchAll(/Question from (a\d)/g)].map((match) => match[1]), ["a1", "a2"]);
  const reply = chat.replies().find((message) => message.content === "Answered both.");
  assert.deepEqual(reply.metadata.combinedRequestMessageIds, ["req-2"]);
});

test("a machine gives its member the requests that wait there with the urgent one made after them, and ends their turns without a bubble", async () => {
  const boss = chatParticipant({ id: "boss", handle: "boss", ...ASKS });
  let release!: () => void;
  const busy = new Promise<void>((resolve) => { release = resolve; });
  const chat = selfCompactingChat({ participant: { homeMachineId: "box", kind: "grok-cli" }, others: [boss], turn: async ({ call, options }) => {
    if (call === 1) await busy;
    (options.steerIntoRunningTurn as ((outcome: "steered") => void) | undefined)?.("steered");
    release();
    return `Answer ${call}.`;
  } });
  chat.storage.current.metadata.mainSessionParticipantId = "boss";
  chat.service.setHostMachineId("box");
  chatParts(chat.service).host.machineRuntime = true;
  const link = fixtures.fakeServerLink("machine-device");
  chat.service.setServerLink(link as never);
  const asked = (index: number, deliver?: "now") => {
    const at = new Date(Date.now() + index).toISOString();
    chat.storage.current.messages.push({ id: `req-${index}`, role: "participant", participantId: "boss", content: `Part ${index}`, createdAt: at, status: "done",
      metadata: { threadId: `req-${index}`, serverSeq: 9 + index, serverWriter: "desktop-device", participantRequest: { id: `batch-${index}`, requesterParticipantId: "boss", requesterHandle: "boss",
        status: "running", source: "mcp", resumeRequester: true, createdAt: at, updatedAt: at,
        items: [{ targetParticipantId: "codex-admin", targetHandle: "admin", prompt: `Part ${index}`, status: "running", updatedAt: at, ...(deliver ? { deliver } : {}) }] } } });
    return chat.service.startServerTurn({ runId: `turn-${index}`, conversationId: chat.conversation.id, messageId: `req-${index}`, participantId: "codex-admin",
      state: "requested", requestedBy: "desktop-device", request: { kind: "turn" } });
  };
  const turns = [asked(1)];
  await waitFor(() => chat.prompts.length === 1, 5_000);
  // Offered in one go, as after the machine was away: the server's order holds.
  turns.push(asked(2), asked(3), asked(4, "now"));
  await Promise.all(turns);
  assert.deepEqual(chat.prompts.map((item) => [...item.prompt.matchAll(/^Part (\d)$/gm)].map((match) => match[1])), [["1"], ["2", "3", "4"]]);
  await waitFor(() => link.ops.filter((op) => op.kind === "turn.finish").length === 4, 5_000);
  assert.ok(link.ops.every((op) => op.kind !== "turn.finish" || op.outcome === "done"));
  assert.deepEqual(chat.storage.current.messages.filter((message: ChatMessage) => message.participantId === "codex-admin").map((message: ChatMessage) => [message.content, message.metadata?.sourceMessageId, message.metadata?.combinedRequestMessageIds]),
    [["Answer 1.", "req-1", undefined], ["Answer 2.", "req-4", ["req-2", "req-3"]]]);
});

test("a request its member's machine gave it with a later urgent one is answered by that one's reply", async () => {
  const { service, target, turnRequests, requestMessage } = await machineMemberAskedThrice();
  const request = turnRequests()[1];
  const urgent = requestMessage("three").id;
  const base = { runId: request.runId, conversationId: request.conversationId, messageId: request.messageId, participantId: request.participantId, state: "claimed" as const, executorDeviceId: "machine-device" };
  await service.applyServerEntries([
    fixtures.fromServer(request.conversationId, "machine-device", { kind: "turn.claim", turn: base }),
    fixtures.fromServer(request.conversationId, "machine-device", { kind: "message.create", message: { ...fixtures.pendingParticipantMessage(target, "urgent-reply", "turn-urgent"), status: "done", content: "Both done.",
      metadata: { runId: "turn-urgent", sourceMessageId: urgent, serverSeq: 30_000, serverWriter: "machine-device", combinedRequestMessageIds: [request.messageId] } } }),
    fixtures.fromServer(request.conversationId, "machine-device", { kind: "turn.finish", turn: { ...base, state: "finished", outcome: "done" } })
  ]);
  await fixtures.waitFor(() => requestMessage("two").metadata!.participantRequest!.items[0].answeredWith?.requestMessageId === urgent, 5_000);
});

test("requests answered together by a member that compacts itself on the way get the reply it goes on to, each requester reading it", async () => {
  const askers = ["asker1", "asker2"].map((id) => chatParticipant({ id, handle: id, ...ASKS }));
  let releaseBusy!: () => void;
  const busy = new Promise<void>((resolve) => { releaseBusy = resolve; });
  const asked: Record<string, any> = {};
  const chat = selfCompactingChat({
    participant: { permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestCompaction: "allow" }) },
    others: askers,
    turn: async ({ participantId, actor, service, call }) => {
      if (participantId.startsWith("asker")) {
        if (call === 1) asked[participantId] = await service.requestParticipantsFromTool(actor, { requests: [{ target: "admin", prompt: `Question from ${participantId}` }] });
        return call === 1 ? "Asked admin." : "Thanks.";
      }
      if (call === 1) { await busy; return "Busy work done."; }
      if (call === 2) { await service.requestSelfCompactionFromTool(actor, { instructions: "Answer both." }); return "Looked into both."; }
      return "Answered both after compacting.";
    }
  });
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
  await waitFor(() => adminPrompts(chat).length === 1, 5_000);
  for (const asker of ["asker1", "asker2"]) await ask(chat, asked, asker);
  releaseBusy();
  await waitFor(() => ["asker1", "asker2"].every((asker) => chat.prompts.filter((item) => item.participantId === asker).length === 2), 10_000);
  const final = chat.replies().find((message) => message.content === "Answered both after compacting.");
  for (const asker of ["asker1", "asker2"]) {
    assert.equal(itemFor(chat, asker).replyMessageId, final.id, asker);
    assert.match(chat.prompts.filter((item) => item.participantId === asker)[1].prompt, /Answered both after compacting\./, `${asker} reads the answer`);
  }
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
});

test("a request that went out with another ends when that one's item ends, wherever it ends: an approval's resume included, reading both replies", async () => {
  const records = await import("./chat/requests/requestRecords");
  const now = new Date().toISOString();
  const item = (extra: Record<string, unknown> = {}) => ({ targetParticipantId: "far", targetHandle: "far", prompt: "q", status: "running", createdAt: now, updatedAt: now, ...extra });
  const batch = (id: string, extra: Record<string, unknown> = {}) => ({ id, requesterParticipantId: "one", requesterHandle: "one", status: "running", source: "mcp",
    resumeRequester: true, depth: 0, createdAt: now, updatedAt: now, items: [item(extra)] });
  const conversation: any = { id: "c", messages: [
    { id: "lead", role: "participant", content: "", createdAt: now, status: "done", metadata: { participantRequest: batch("b-lead") } },
    { id: "taken", role: "participant", content: "", createdAt: now, status: "done", metadata: { participantRequest: batch("b-taken", { answeredWith: { requestMessageId: "lead", replyMessageId: "turn-reply" } }) } }
  ] };
  const target: any = { id: "far", handle: "far" };
  records.applyPermissionResumeToParticipantRequest(conversation, "lead", "b-lead", target, [{ id: "after-approval", status: "done" } as any]);
  const taken = conversation.messages[1].metadata.participantRequest;
  assert.equal(taken.items[0].status, "answered");
  assert.equal(taken.items[0].replyMessageId, "after-approval");
  assert.deepEqual(taken.items[0].earlierReplyMessageIds, ["turn-reply"], "it reads the reply of the turn it went out in too");
  assert.equal(taken.status, "answered");
});

test("a Stop of the reply before the member's machine started ends every request that went out with it; none starts again on its own", async () => {
  const { service, link, turnRequests, requestMessage } = await machineMemberAskedThrice();
  const lead = turnRequests()[1];
  assert.equal(service.cancelRun(lead.runId.replace(/^turn-/, "")), true);
  await fixtures.waitFor(() => link.ops.some((op) => op.kind === "turn.stop" && op.runId === lead.runId), 5_000);
  // The server ends the turn nobody took.
  await service.applyServerEntries([fixtures.fromServer(lead.conversationId, "desktop-device", { kind: "turn.stop",
    turn: { runId: lead.runId, conversationId: lead.conversationId, messageId: lead.messageId, participantId: lead.participantId, state: "stopped" } })]);
  await fixtures.waitFor(() => requestMessage("three").metadata!.participantRequest!.items[0].status === "interrupted", 5_000);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(turnRequests().length, 2, "no turn of its own for the third");
  // The first one ends interrupted too, as a local member's request stopped before it started: never answered with no reply.
  await fixtures.waitFor(() => requestMessage("two").metadata!.participantRequest!.items[0].status !== "running", 5_000);
  const first = requestMessage("two").metadata!.participantRequest!.items[0];
  assert.equal(first.status, "interrupted");
  assert.equal(first.replyMessageId, undefined);
});

test("a request to a member on a machine stopped before the machine started it ends interrupted, as a local one does", async () => {
  const { service, link, turnRequests, requestMessage } = await machineMemberAskedThrice();
  // "one" was answered; "two" and "three" went out together and wait for the machine.
  const lead = turnRequests()[1];
  assert.equal(service.cancelRun(lead.runId.replace(/^turn-/, "")), true);
  await fixtures.waitFor(() => link.ops.some((op) => op.kind === "turn.stop" && op.runId === lead.runId), 5_000);
  await service.applyServerEntries([fixtures.fromServer(lead.conversationId, "desktop-device", { kind: "turn.stop",
    turn: { runId: lead.runId, conversationId: lead.conversationId, messageId: lead.messageId, participantId: lead.participantId, state: "stopped" } })]);
  await fixtures.waitFor(() => ["two", "three"].every((handle) => requestMessage(handle).metadata!.participantRequest!.items[0].status === "interrupted"), 5_000);
  assert.equal(requestMessage("one").metadata!.participantRequest!.items[0].status, "answered");
});

test("a turn that fails before its reply exists leaves no request that went out with it waiting: each runs on its own and ends", async () => {
  const { service, target, turnRequests, requestMessage } = await machineMemberAskedThrice({ refuseSecondTurn: true });
  // The second turn (two, with three) was refused: two failed, three asks on its own.
  await fixtures.waitFor(() => requestMessage("two").metadata!.participantRequest!.items[0].status === "failed", 5_000);
  assert.match(requestMessage("two").metadata!.participantRequest!.items[0].error ?? "", /being updated/);
  await fixtures.waitFor(() => turnRequests().length === 3, 5_000);
  assert.equal(turnRequests()[2].messageId, requestMessage("three").id);
  await fixtures.memberDeviceAnswers(service, turnRequests()[2], { participant: target, content: "Answered three." });
  await fixtures.waitFor(() => requestMessage("three").metadata!.participantRequest!.items[0].status === "answered", 5_000);
});

test("a turn answering requests that went out together asks other members from the deepest of them, and within every one's chain limit", async () => {
  const sections = await import("./chat/turns/promptSections");
  const records = await import("./chat/requests/requestRecords");
  const request = (id: string, depth: number, chainRootId?: string) => ({ id, metadata: { participantRequest: { id: `b-${id}`, depth, ...(chainRootId ? { chainRootId } : {}) } } }) as any;
  assert.equal(sections.combinedRequestDepth(1, [request("a", 3), request("b", 2)]), 3);
  assert.equal(sections.combinedRequestDepth(4, [request("a", 1)]), 4);
  assert.deepEqual(sections.combinedChainRootIds([request("a", 1, "root-x"), request("b", 1), request("c", 1, "root-x")]), ["root-x", "b-b"]);
  // A chain at its limit among them refuses what this turn asks next.
  const full = Array.from({ length: 50 }, (_, index) => ({ id: `m${index}`, role: "participant", content: "", createdAt: new Date().toISOString(), status: "done",
    metadata: { participantRequest: { id: `full-${index}`, chainRootId: "root-full", requesterParticipantId: "x", items: [{ targetParticipantId: "y", status: "answered" }], createdAt: "2000-01-01T00:00:00.000Z" } } }));
  const conversation: any = { metadata: {}, messages: full };
  const requester: any = { id: "admin" };
  assert.equal(records.participantRequestLimitError(conversation, requester, { participantId: "admin" } as any, 1, 5, "root-free"), undefined);
  assert.match(records.participantRequestLimitError(conversation, requester, { participantId: "admin", combinedChainRootIds: ["root-full"] } as any, 1, 5, "root-free") ?? "",
    /chain limit/);
});

test("the turn's grant carries every joined request's chain and the deepest depth", async () => {
  const { chat, asked, releaseBusy, actors } = busyMemberWithAskers(3);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
  await waitFor(() => adminPrompts(chat).length === 1, 5_000);
  for (const asker of ["asker1", "asker2", "asker3"]) await ask(chat, asked, asker);
  const batchOf = (asker: string) => chat.storage.current.messages.find((message: any) => message.metadata?.participantRequest?.requesterParticipantId === asker)!.metadata.participantRequest;
  releaseBusy();
  await waitFor(() => adminPrompts(chat).length === 2, 5_000);
  const grant = actors[1];
  assert.equal(grant.chainRootId, batchOf("asker1").chainRootId ?? batchOf("asker1").id);
  assert.deepEqual(new Set(grant.combinedChainRootIds), new Set(["asker2", "asker3"].map((asker) => batchOf(asker).chainRootId ?? batchOf(asker).id)));
  assert.equal(grant.participantRequestDepth, Math.max(...["asker1", "asker2", "asker3"].map((asker) => batchOf(asker).depth)));
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
});

test("a joined request stopped after the member asked to compact itself ends alone: the compaction and the turn it goes on in still run for the others", async () => {
  const askers = ["asker1", "asker2"].map((id) => chatParticipant({ id, handle: id, ...ASKS }));
  let releaseBusy!: () => void;
  const busy = new Promise<void>((resolve) => { releaseBusy = resolve; });
  const asked: Record<string, any> = {};
  const chat = selfCompactingChat({
    participant: { permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestCompaction: "allow" }) },
    others: askers,
    turn: async ({ participantId, actor, service, call }) => {
      if (participantId.startsWith("asker")) {
        if (call === 1) asked[participantId] = await service.requestParticipantsFromTool(actor, { requests: [{ target: "admin", prompt: `Question from ${participantId}` }] });
        return call === 1 ? "Asked admin." : "Thanks.";
      }
      if (call === 1) { await busy; return "Busy work done."; }
      if (call === 2) {
        await service.requestSelfCompactionFromTool(actor, { instructions: "Answer the first." });
        // The User stops asker2's request, which went out in this turn.
        const joined = [...chatParts(service).activeRuns.chatRunMeta.entries()].find(([, meta]) => meta.participantId === "codex-admin" && !meta.pendingMessageId)?.[0];
        assert.ok(joined);
        service.cancelRun(joined);
        return "Looked into both.";
      }
      return "Answered after compacting.";
    }
  });
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
  await waitFor(() => adminPrompts(chat).length === 1, 5_000);
  for (const asker of ["asker1", "asker2"]) await ask(chat, asked, asker);
  releaseBusy();
  await waitFor(() => chat.debugEvents.some(({ event }) => event === "chat.self-compaction.resumed"), 10_000);
  await waitFor(() => itemFor(chat, "asker1").status === "answered", 8_000);
  const final = chat.replies().find((message) => message.content === "Answered after compacting.");
  assert.equal(itemFor(chat, "asker1").replyMessageId, final.id);
  assert.equal(itemFor(chat, "asker2").status, "interrupted");
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
});

/** Two requests that wait for a busy Antigravity member, the first one's
 *  thread holding a 600 KB message its turn reads; their prompts once both are answered. */
async function longWaitingRequests(member: Partial<import("../../shared/types").ChatParticipant>) {
  const { chat, asked, releaseBusy } = busyMemberWithAskers(2, undefined, member);
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
  await waitFor(() => adminPrompts(chat).length === 1, 5_000);
  await ask(chat, asked, "asker1");
  await ask(chat, asked, "asker2");
  // A long unseen message in the first request's thread, which its turn reads.
  const first = chat.storage.current.messages.find((message: any) => message.metadata?.participantRequest?.requesterParticipantId === "asker1");
  const root = participantRequestVisibleRootId(chat.storage.current.messages, first);
  chat.storage.current.messages.push({ id: "long", role: "user", content: "x".repeat(600 * 1024), createdAt: new Date().toISOString(), status: "done",
    metadata: { threadId: root, chatThreadRootId: root, parentMessageId: first.id } });
  releaseBusy();
  await waitFor(() => ["asker1", "asker2"].every((asker) => itemFor(chat, asker).status === "answered"), 10_000);
  return { chat, prompts: adminPrompts(chat) };
}

// Neither way of running agy takes the prompt in argv: print mode (a Gemini
// API key) reads it from stdin, ACP (agy's own sign-in) in a message on its stdin.
for (const [way, member] of [["in print mode (a Gemini API key)", { kind: "gemini-cli" as const, hostId: "host-google" }], ["over ACP (agy's own sign-in)", { kind: "gemini-cli" as const }]] as const) {
  test(`${way} an Antigravity prompt has no argument limit: the long joined requests go out together`, async () => {
    const { chat, prompts } = await longWaitingRequests(member);
    assert.equal(prompts.length, 2, "one turn answered both");
    assert.deepEqual([...prompts[1].matchAll(/Question from (asker\d)/g)].map((match) => match[1]), ["asker1", "asker2"]);
    assert.ok(Buffer.byteLength(prompts[1]) > 600 * 1024);
    assert.equal(chat.debugEvents.some(({ event }) => event === "chat.requests.combined"), true);
    await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  });
}

test("a turn whose reply ends in an error fails every request that went out with it, with that error", async () => {
  const askers = ["asker1", "asker2"].map((id) => chatParticipant({ id, handle: id, ...ASKS }));
  let releaseBusy!: () => void;
  const busy = new Promise<void>((resolve) => { releaseBusy = resolve; });
  const asked: Record<string, any> = {};
  const chat = selfCompactingChat({
    others: askers,
    turn: async ({ participantId, actor, service, call }) => {
      if (participantId.startsWith("asker")) {
        if (call === 1) asked[participantId] = await service.requestParticipantsFromTool(actor, { requests: [{ target: "admin", prompt: `Question from ${participantId}` }] });
        return call === 1 ? "Asked admin." : "Thanks.";
      }
      if (call === 1) { await busy; return "Busy work done."; }
      // The member's CLI fails on the turn that answers both.
      return { content: "The CLI exited unexpectedly.", ok: false, error: "The CLI exited unexpectedly." } as any;
    }
  });
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
  await waitFor(() => adminPrompts(chat).length === 1, 5_000);
  for (const asker of ["asker1", "asker2"]) await ask(chat, asked, asker);
  releaseBusy();
  await waitFor(() => ["asker1", "asker2"].every((asker) => itemFor(chat, asker).status === "failed"), 8_000);
  assert.equal(adminPrompts(chat).length, 2, "one turn for both, not a retry of the second");
  assert.equal(itemFor(chat, "asker2").replyMessageId, itemFor(chat, "asker1").replyMessageId);
  assert.equal(itemFor(chat, "asker2").error, itemFor(chat, "asker1").error);
  assert.match(itemFor(chat, "asker2").error ?? "", /exited unexpectedly/);
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
});

test("a joined request waiting while the member goes on after compacting itself is not taken for orphaned when its requester checks on it", async () => {
  const askers = ["asker1", "asker2"].map((id) => chatParticipant({ id, handle: id, ...ASKS }));
  let releaseBusy!: () => void;
  const busy = new Promise<void>((resolve) => { releaseBusy = resolve; });
  const asked: Record<string, any> = {};
  const askerActors: Record<string, any> = {};
  let checked: any;
  const chat = selfCompactingChat({
    participant: { permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestCompaction: "allow" }) },
    others: askers,
    turn: async ({ participantId, actor, service, call }) => {
      if (participantId.startsWith("asker")) {
        askerActors[participantId] = actor;
        if (call === 1) asked[participantId] = await service.requestParticipantsFromTool(actor, { requests: [{ target: "admin", prompt: `Question from ${participantId}` }] });
        return call === 1 ? "Asked admin." : "Thanks.";
      }
      if (call === 1) { await busy; return "Busy work done."; }
      if (call === 2) { await service.requestSelfCompactionFromTool(actor, { instructions: "Answer both." }); return "Looked into both."; }
      // While it goes on, asker2 checks on its request (which sweeps orphaned requests).
      checked = await service.memberRequestFromTool("status", askerActors.asker2, { requestId: asked.asker2.requestId });
      return "Answered both after compacting.";
    }
  });
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
  await waitFor(() => adminPrompts(chat).length === 1, 5_000);
  for (const asker of ["asker1", "asker2"]) await ask(chat, asked, asker);
  releaseBusy();
  await waitFor(() => ["asker1", "asker2"].every((asker) => itemFor(chat, asker).status !== "running"), 10_000);
  assert.ok(checked);
  const final = chat.replies().find((message) => message.content === "Answered both after compacting.");
  for (const asker of ["asker1", "asker2"]) {
    assert.equal(itemFor(chat, asker).status, "answered", asker);
    assert.equal(itemFor(chat, asker).replyMessageId, final.id, asker);
  }
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
});

test("a request its machine did not take together keeps its place: it runs before the User's message sent meanwhile", async () => {
  const { service, target, turnRequests, requestMessage } = await machineMemberAskedThrice();
  // The User writes to the member while "two" (with "three") is on its machine.
  await service.sendMessage({ conversationId: "conversation-1", content: "@far one more thing from me" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await fixtures.memberDeviceAnswers(service, turnRequests()[1], { participant: target, content: "Answered two." });
  await fixtures.waitFor(() => turnRequests().length >= 3, 5_000);
  assert.equal(turnRequests()[2].messageId, requestMessage("three").id, "the request that waited goes first");
});

test("Send now on one of the requests that wait puts that one into the running turn; the others keep waiting", async () => {
  let takeIn = () => {};
  const asked: Record<string, any> = {};
  const chat = selfCompactingChat({
    others: ["asker1", "asker2"].map((id) => chatParticipant({ id, handle: id, ...ASKS })),
    turn: async ({ participantId, actor, service, call, options }) => {
      if (participantId !== "codex-admin") {
        if (call === 1) asked[participantId] = await service.requestParticipantsFromTool(actor, { requests: [{ target: "admin", prompt: `Question from ${participantId}` }] });
        return "Asked.";
      }
      if (call === 1) {
        await new Promise<void>((resolve) => { takeIn = resolve; });
        return { content: "Half.", turnContinues: true };
      }
      (options.steerIntoRunningTurn as ((outcome: "steered") => void) | undefined)?.("steered");
      takeIn();
      return "Done.";
    }
  });
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
  await waitFor(() => adminPrompts(chat).length === 1, 5_000);
  for (const asker of ["asker1", "asker2"]) await ask(chat, asked, asker);
  await waitFor(() => waitingRequests(chat.storage.current.messages, "codex-admin").size === 2, 5_000);
  const [running] = chatParts(chat.service).turnQueue.runningTurnRunIds(chat.conversation.id, "codex-admin");
  await chat.service.sendNow(running!, itemFor(chat, "asker1").waitsAsRunId);
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  const questions = adminPrompts(chat).slice(1).map((prompt) => [...prompt.matchAll(/Question from (asker\d)/g)].map((match) => match[1]));
  assert.deepEqual(questions.map((ids) => ids.at(-1)), ["asker1", "asker2"], "each in a turn of its own");
  assert.ok(!questions[0]!.includes("asker2"));
});
