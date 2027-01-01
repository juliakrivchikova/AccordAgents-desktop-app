import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { usedApprovalCard, usedApprovalInTimeline } from "../../shared/usedCardView";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, ChatParticipantSession } from "../../shared/types";
import { chatParts } from "./chat/test/chatParts";
import { approvalOf, at, chat, linkedDesktop, until } from "./chat/test/cardFixtures";
import { chatConversation, chatParticipant, pendingToolPermission, testService, toolPermissionActor, waitFor } from "./chat/test/permissionFixtures";

/** A decision its member's CLI never got: the card keeps what was decided
 *  and says that it did not arrive, on every device. */

const member = (id: string, handle: string, kind: ChatParticipant["kind"]): ChatParticipant => ({
  id, handle, kind, roleConfigId: "software-engineer", permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
});
const CODEX = member("33333333-3333-4333-8333-333333333333", "codex", "codex-cli");
const GROK = member("44444444-4444-4444-8444-444444444444", "grok", "grok-cli");
const AGY = member("55555555-5555-4555-8555-555555555555", "agy", "gemini-cli");
const acpOptions = [{ optionId: "allow-once", name: "Allow", kind: "allow_once" }, { optionId: "reject-once", name: "Deny", kind: "reject_once" }];
const ASKS = [
  { participant: CODEX, cli: "Codex", method: "item/commandExecution/requestApproval", params: {
    threadId: "codex-thread", turnId: "turn-1", itemId: "item-1", startedAtMs: 1, environmentId: null, command: "git push", availableDecisions: ["accept", "decline", "cancel"] } },
  { participant: GROK, cli: "Grok", method: "grok/session/request_permission", params: {
    sessionId: "s", toolCall: { toolCallId: "c1", kind: "execute", title: "Execute `npm test`", rawInput: { command: "npm test" } }, options: acpOptions } },
  { participant: AGY, cli: "Antigravity", method: "antigravity/session/request_permission", params: {
    sessionId: "s", toolCall: { toolCallId: "c2", name: "run_command", kind: "execute", title: "ls", rawInput: { CommandLine: "ls" } }, options: acpOptions } }
];
const session = (participant: ChatParticipant): ChatParticipantSession => ({
  participantId: participant.id, sessionId: `${participant.handle}-session`, roleConfigId: "software-engineer", roleConfigVersion: 1,
  roleLabel: "Software engineer", roleInstructions: "", roleAppToolCapabilities: [], participantKind: participant.kind,
  participantAgentMode: "default", participantPermissions: participant.permissions, updatedAt: at
}) as ChatParticipantSession;

test("a decision the CLI never received says so on its card, on the computer and on the phone", async (t) => {
  const conversationId = "cards-undelivered";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [CODEX, GROK, AGY] } as never));
  let requestId = 100;
  for (const { participant, cli, method, params } of ASKS) {
    for (const status of ["approved", "denied", ...(cli === "Codex" ? ["cancelled"] : [])]) {
      const id = requestId += 1;
      const what = `${cli} ${status}`;
      let fail!: (error: Error) => void;
      const responseDelivered = new Promise<never>((_resolve, reject) => { fail = reject; });
      void responseDelivered.catch(() => undefined);
      const conversation = (await h.desktopStorage.getConversation(conversationId))!;
      void chatParts(h.desktopChat).codexApprovals.requestCodexApprovalFromCli(conversation, participant, session(participant), `run-${id}`, `${conversationId}-start`,
        { id, method, params, signal: new AbortController().signal, responseDelivered } as never).then(() => fail(new Error("stdin closed")));
      const asked = (await until(async () => ((await h.desktopStorage.getConversation(conversationId))?.metadata.pendingAppToolApprovals as ChatAppToolApproval[] | undefined)
        ?.find((item) => (item.request as { requestId?: unknown }).requestId === id), Boolean))!;
      await until(() => h.card(asked.id), (item) => item?.state === "pending");
      const options = (asked.request as { options: Array<{ id: string; outcome: string }> }).options;
      const option = options.find((item) => item.outcome === (status === "approved" ? "approve" : status === "denied" ? "deny" : "cancel"))!;
      await h.phoneAnswers(conversationId, asked.id, { approve: status === "approved", codexDecisionId: option.id });
      const settled = (await until(() => h.card(asked.id), (item) => item?.state === "settled"))!;
      const notice = `${cli} did not receive this decision.`;
      const here = (await approvalOf(h.desktopStorage, conversationId, asked.id))!;
      assert.deepEqual([here.status, here.decisionNotReceived, here.error], [status, true, notice], `${what}: the computer's card`);
      const there = (settled.outcome as { approval: ChatAppToolApproval }).approval;
      assert.deepEqual([there.status, there.decisionNotReceived, there.error], [status, true, notice], `${what}: the card on her server`);
      const reply = { id: "r", role: "participant", participantId: participant.id, content: "", createdAt: at, metadata: { runId: `run-${id}` } } as ChatMessage;
      const used = usedApprovalCard(there, [reply])!;
      const word = { approved: "Approved", denied: "Denied", cancelled: "Cancelled" }[status];
      assert.equal(used.outcome, `${word} · ${cli} did not receive this decision`, `${what}: the phone's line`);
      assert.deepEqual([used.used?.ended, used.used?.by, used.used?.notReceived], [word, "you", true], `${what}: the phone's opened card`);
    }
  }
});

test("a refusal sent when nobody answered in time is not said to have been received when it was not", async () => {
  const conversation = chatConversation([chatParticipant("codex-cli")]);
  const { service, storage } = testService({ conversation });
  service.setCodexApprovalWaitMsForTests(5);
  const participant = (conversation.metadata.participants as ChatParticipant[])[0]!;
  const responseDelivered = Promise.reject(new Error("stdin closed"));
  void responseDelivered.catch(() => undefined);
  await chatParts(service).codexApprovals.requestCodexApprovalFromCli(conversation, participant, session(participant), "run-late", "user-message",
    { id: 1, method: ASKS[0]!.method, params: ASKS[0]!.params, signal: new AbortController().signal, responseDelivered } as never);
  await waitFor(() => storage.current.metadata.pendingAppToolApprovals[0].status === "expired");
  assert.equal(storage.current.metadata.pendingAppToolApprovals[0].error, "Timed out waiting for User approval.");
});

for (const approve of [true, false]) {
  test(`a Claude Code permission ${approve ? "allowed" : "denied"} as its call ends leaves a line that says it was not received, until the call asks again and gets it`, async () => {
    const participant = chatParticipant("claude-code");
    const conversation = chatConversation([participant]);
    const { service, storage } = testService({ conversation });
    const actor = toolPermissionActor(participant, conversation);
    const ask = { tool_name: "Bash", input: { command: "git push" }, tool_use_id: "toolu_1" };
    const gone = new AbortController();
    const first = service.requestToolPermissionFromTool(actor, ask, gone.signal);
    const card = await pendingToolPermission(storage, "Bash");
    const kept = (): ChatAppToolApproval => (storage.current.metadata.pendingAppToolApprovals as ChatAppToolApproval[]).find((item) => item.id === card.id)!;
    // The call ends while the answer is being recorded.
    await service.respondToAppToolApproval({ conversationId: conversation.id, approvalId: card.id, approve, scope: "once" }, undefined,
      { beforeApply: async () => { gone.abort(); } });
    assert.equal((await first).behavior, "deny");
    assert.deepEqual([kept().status, kept().decisionNotReceived, kept().error], [approve ? "approved" : "denied", true, "Claude Code did not receive this decision."]);
    assert.equal(usedApprovalInTimeline(kept()), true);
    const again = await service.requestToolPermissionFromTool(actor, ask);
    assert.deepEqual([again.behavior, again.message], approve ? ["allow", undefined] : ["deny", "User denied this tool request."]);
    assert.deepEqual([kept().decisionNotReceived, kept().error, usedApprovalInTimeline(kept())], [undefined, undefined, false]);
  });
}

test("a Claude Code call that asks again: the card never says its decision was missed when it got it, and keeps saying so when that call is gone too", async () => {
  const participant = chatParticipant("claude-code");
  const conversation = chatConversation([participant]);
  const { service, storage } = testService({ conversation });
  const actor = toolPermissionActor(participant, conversation);
  const kept = (id: string): ChatAppToolApproval => (storage.current.metadata.pendingAppToolApprovals as ChatAppToolApproval[]).find((item) => item.id === id)!;
  const answeredAsItsCallEnds = async (toolUseId: string, during: () => void, awaitNativeDelivery = false) => {
    const gone = new AbortController();
    const ask = { tool_name: "Bash", input: { command: `git push ${toolUseId}` }, tool_use_id: toolUseId };
    void service.requestToolPermissionFromTool(actor, ask, gone.signal);
    await waitFor(() => storage.current.metadata.pendingAppToolApprovals?.some((item: ChatAppToolApproval) => item.status === "pending"));
    const { id } = (storage.current.metadata.pendingAppToolApprovals as ChatAppToolApproval[]).find((item) => item.status === "pending")!;
    const answered = service.respondToAppToolApproval({ conversationId: conversation.id, approvalId: id, approve: true, scope: "once" }, undefined,
      { awaitNativeDelivery, beforeApply: async () => { gone.abort(); during(); } });
    return { id, ask, answered };
  };
  // It asks again while the answer is still being recorded: that call gets it.
  let again: Promise<Record<string, unknown>> | undefined;
  const raced = await answeredAsItsCallEnds("toolu_1", () => { again = service.requestToolPermissionFromTool(actor, { tool_name: "Bash", input: { command: "git push toolu_1" }, tool_use_id: "toolu_1" }); });
  await raced.answered;
  assert.deepEqual([(await again!).behavior, kept(raced.id).status, kept(raced.id).decisionNotReceived], ["allow", "approved", undefined]);

  // The call that asks again is gone as well: nobody got it still.
  const lost = await answeredAsItsCallEnds("toolu_2", () => undefined);
  await lost.answered;
  await service.requestToolPermissionFromTool(actor, lost.ask, AbortSignal.abort());
  assert.equal(kept(lost.id).decisionNotReceived, true);
  // The card cannot be saved without the notice: the call gets its decision all the same.
  const save = storage.saveConversation;
  storage.saveConversation = async () => { throw new Error("database is locked"); };
  const unsaved = await service.requestToolPermissionFromTool(actor, lost.ask);
  storage.saveConversation = save;
  assert.equal(unsaved.behavior, "allow");

  // While its turn goes on, her server hears what came of the card only after the call had its time to ask again.
  const runs = chatParts(service).activeRuns.chatRunControllers;
  runs.set(actor.runId!, new Set([new AbortController()]));
  const cut = await answeredAsItsCallEnds("toolu_3", () => undefined, true);
  await waitFor(() => kept(cut.id).decisionNotReceived === true);
  assert.equal(await Promise.race([cut.answered.then(() => "settled"), Promise.resolve("waits")]), "waits");
  assert.equal((await service.requestToolPermissionFromTool(actor, cut.ask)).behavior, "allow");
  await cut.answered;
  assert.equal(kept(cut.id).decisionNotReceived, undefined);
  // Its turn over, nobody asks again: settled at once.
  const ended = await answeredAsItsCallEnds("toolu_4", () => { runs.delete(actor.runId!); }, true);
  const since = Date.now();
  await ended.answered;
  assert.ok(Date.now() - since < 2_000);
  assert.equal(kept(ended.id).decisionNotReceived, true);
});

for (const received of [true, false]) {
  test(`a turn that fails right after she answered keeps her decision on the card, ${received ? "received" : "not received"}`, async () => {
    const participant = chatParticipant("codex-cli");
    const conversation = chatConversation([participant]);
    const { service, storage, tempRoot } = testService({
      conversation,
      run: async (runParticipant, _prompt, _repoPath, _diffMode, _kind, _signal, options) => {
        const delivery = new Promise((resolve, reject) => { settle = () => received ? resolve({ turnActive: true }) : reject(new Error("write EPIPE")); });
        void delivery.catch(() => undefined);
        await options.onCodexServerRequest({ id: 7, method: ASKS[0]!.method, params: ASKS[0]!.params, signal: new AbortController().signal, responseDelivered: delivery });
        settle();
        return { participant: runParticipant, ok: false, content: "", error: "Codex exited with code 1.", durationMs: 1 };
      }
    });
    let settle = (): void => undefined;
    chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
    await service.sendMessage({ conversationId: conversation.id, runId: "run-1", content: `@${participant.handle} push it` });
    const card = (): ChatAppToolApproval => storage.current.metadata.pendingAppToolApprovals?.[0];
    await waitFor(() => card()?.status === "pending");
    await service.respondToAppToolApproval({ conversationId: conversation.id, approvalId: card().id, approve: true, codexDecisionId: "accept" });
    await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.role === "participant" && message.status === "error") &&
      (received || card().decisionNotReceived === true));
    assert.deepEqual([card().status, card().decisionNotReceived, card().error], ["approved", received ? undefined : true, received ? undefined : "Codex did not receive this decision."]);
  });
}
