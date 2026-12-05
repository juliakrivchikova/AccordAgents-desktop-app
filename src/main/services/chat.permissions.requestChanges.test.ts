import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import type { HubOp } from "../../shared/hubOps";
import type { ChatMessage, ChatParticipant } from "../../shared/types";
import { chatParts } from "./chat/test/chatParts";
import { chatParticipant, selfCompactingChat, waitFor } from "./chat/test/compactionFixtures";
import {
  chatConversation, chatParticipant as fixtureParticipant, fakeServerLink, fromServer, participantRequestActor, testService
} from "./chat/test/permissionFixtures";
import { PARTICIPANT_REQUEST_WITHDRAWN, PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW } from "./chat/constants";

// A requester's request still waiting for a busy member is withdrawn, or
// delivered now instead (app_chat_change_request), so it is never sent twice
// (2026-12-02: the main session sent @wake the same request again).

const permissions = (requestParticipants: "allow" | "ask") =>
  normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestParticipants });

/** @admin is busy with the User's task; @asker asks it something. */
function busyAdmin(options: { askerAsks?: "allow" | "ask"; mainSession?: boolean; holdAnswer?: boolean; alsoAsk?: string } = {}) {
  const asker = chatParticipant({ id: "asker", handle: "asker", permissions: permissions(options.askerAsks ?? "allow") });
  const helper = chatParticipant({ id: "helper", handle: "helper" });
  let releaseBusy!: () => void;
  const busy = new Promise<void>((resolve) => { releaseBusy = resolve; });
  const actors: Record<string, any> = {};
  let asked: any;
  const chat = selfCompactingChat({
    others: [asker, helper],
    turn: async ({ participantId, prompt, actor, service, call }) => {
      actors[participantId] = actor;
      if (participantId === "helper") return "Helper answered.";
      if (participantId === "asker") {
        if (call === 1) {
          asked = await service.requestParticipantsFromTool(actor, { requests: [
            { target: "admin", prompt: "Question from asker" },
            ...(options.alsoAsk ? [{ target: options.alsoAsk, prompt: "Question for the helper" }] : [])
          ] });
        }
        return call === 1 ? "Asked admin." : "Resumed with the answer.";
      }
      if (call === 1 && !prompt.includes("Question from asker")) {
        await busy;
        return "Busy work done.";
      }
      if (options.holdAnswer) await busy;
      return "Answered the question.";
    }
  });
  if (options.mainSession) chat.storage.current.metadata.mainSessionParticipantId = "asker";
  const prompts = (participantId: string) => chat.prompts.filter((item) => item.participantId === participantId).map((item) => item.prompt);
  const requestItems = () => chat.storage.current.messages
    .filter((message: ChatMessage) => message.metadata?.participantRequest?.requesterParticipantId === "asker")
    .map((message: ChatMessage) => message.metadata!.participantRequest!.items[0]);
  const change = (raw: Record<string, unknown>, by = "asker") => chat.service.memberRequestFromTool("change", actors[by], raw) as Promise<any>;
  const start = async (): Promise<void> => {
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@admin do the long task" });
    await waitFor(() => prompts("codex-admin").length === 1, 5_000);
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "asker-run", content: "@asker ask admin" });
    await waitFor(() => Boolean(asked) && prompts("asker").length === 1, 5_000);
    await waitFor(() => chat.storage.current.messages.some((message: ChatMessage) => message.content === "Asked admin." && message.status === "done"), 5_000);
  };
  return { chat, asker, actors, asked: () => asked, releaseBusy, prompts, requestItems, change, start };
}

test("a request waiting for a busy member is withdrawn: the member never gets it, nobody is stopped, and its requester is not woken for it", async () => {
  const h = busyAdmin();
  await h.start();
  assert.equal(h.asked().status, "running");
  const result = await h.change({ requestId: h.asked().requestId, change: "withdraw" });
  assert.equal(result.status, "withdrawn", JSON.stringify(result));
  assert.equal(h.requestItems()[0].status, "interrupted");
  assert.equal(h.requestItems()[0].error, PARTICIPANT_REQUEST_WITHDRAWN);
  h.releaseBusy();
  await waitFor(() => h.chat.storage.current.metadata.running === false, 8_000);
  assert.deepEqual(h.prompts("codex-admin").length, 1, "the member never got it");
  assert.equal(h.prompts("asker").length, 1, "the requester is not woken for a request it withdrew");
  assert.equal(h.chat.storage.current.messages.some((message: ChatMessage) => message.role === "system" && /stopped/i.test(message.content)), false, "no Stop line");
  assert.ok(h.chat.debugEvents.some(({ event, payload }) => event === "chat.participant-request.auto-resume.skipped" && payload.reason === "all-items-withdrawn") ||
    !h.chat.debugEvents.some(({ event }) => event === "chat.participant-request.auto-resume.started"));
  const again = await h.change({ requestId: h.asked().requestId, change: "withdraw" });
  assert.equal(again.status, "ended", "a withdrawn request has nothing more to change");
});

test("the main session has a waiting request delivered now instead: withdrawn and asked again with deliver now, answered once", async () => {
  const h = busyAdmin({ mainSession: true });
  await h.start();
  const result = await h.change({ requestId: h.asked().requestId, target: "@admin", change: "deliver_now" });
  assert.equal(result.status, "delivered_now", JSON.stringify(result));
  assert.equal(result.newRequest.ok, true);
  assert.notEqual(result.newRequest.requestId, h.asked().requestId);
  const [old, renewed] = h.requestItems();
  assert.equal(old.status, "interrupted");
  assert.equal(old.error, PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW);
  assert.equal(renewed.deliver, "now");
  assert.equal(renewed.prompt, "Question from asker");
  h.releaseBusy();
  await waitFor(() => h.requestItems()[1].status === "answered" && h.chat.storage.current.metadata.running === false, 8_000);
  assert.equal(h.prompts("codex-admin").filter((prompt) => prompt.includes("Question from asker")).length, 1, "asked once");
  await waitFor(() => h.prompts("asker").length === 2, 5_000);
  assert.equal(h.prompts("asker").length, 2, "woken once, with the answer to the request delivered now");
});

test("a member that started on the request is not taken back; nor does anyone but its requester change it, nor a member deliver it now", async () => {
  const h = busyAdmin({ holdAnswer: true });
  // The member is idle: it starts on the request at once.
  const asker = h.asker;
  const { service } = h.chat;
  await service.sendMessage({ conversationId: h.chat.conversation.id, runId: "asker-run", content: "@asker ask admin" });
  await waitFor(() => Boolean(h.asked()) && h.prompts("codex-admin").length === 1, 5_000);
  const started = await h.change({ requestId: h.asked().requestId, change: "withdraw" });
  assert.equal(started.status, "started", JSON.stringify(started));
  assert.match(started.error, /has started on this request already/);
  const now = await h.change({ requestId: h.asked().requestId, change: "deliver_now" });
  assert.equal(now.status, "rejected");
  assert.match(now.error, /Only the chat's main session delivers a request now/);
  h.actors.other = { ...h.actors.asker, participantId: "codex-admin" };
  const other = await h.change({ requestId: h.asked().requestId, change: "withdraw" }, "other");
  assert.equal(other.status, "rejected");
  assert.match(other.error, /Only the member that made a request changes it/);
  const bad = await h.change({ requestId: h.asked().requestId, change: "cancel" });
  assert.equal(bad.status, "invalid_request");
  const missing = await h.change({ requestId: "no-such-request", change: "withdraw" });
  assert.equal(missing.status, "not_found");
  h.releaseBusy();
  await waitFor(() => h.requestItems()[0].status === "answered", 8_000);
  assert.equal(asker.handle, "asker");
});

test("a request still waiting for the User's approval is withdrawn: its card closes and the member is never asked", async () => {
  const h = busyAdmin({ askerAsks: "ask" });
  await h.chat.service.sendMessage({ conversationId: h.chat.conversation.id, runId: "asker-run", content: "@asker ask admin" });
  await waitFor(() => Boolean(h.asked()) && h.chat.approvals().some((approval: any) => approval.status === "pending"), 5_000);
  assert.equal(h.requestItems()[0].status, "pending_approval");
  const result = await h.change({ requestId: h.asked().requestId, change: "withdraw" });
  assert.equal(result.status, "withdrawn", JSON.stringify(result));
  assert.equal(h.requestItems()[0].status, "interrupted");
  assert.equal(h.requestItems()[0].error, PARTICIPANT_REQUEST_WITHDRAWN);
  assert.equal(h.chat.approvals().some((approval: any) => approval.status === "pending"), false, "its card closed");
  await waitFor(() => h.chat.storage.current.metadata.running === false, 5_000);
  assert.equal(h.prompts("codex-admin").length, 0);
  assert.equal(h.prompts("asker").length, 1, "not woken");
});

test("a request still waiting for the User's approval is not delivered now (it would wait for her again); withdrawn with the rest denied, nobody is woken", async () => {
  const h = busyAdmin({ askerAsks: "ask", mainSession: true, alsoAsk: "helper" });
  await h.chat.service.sendMessage({ conversationId: h.chat.conversation.id, runId: "asker-run", content: "@asker ask admin" });
  await waitFor(() => Boolean(h.asked()) && h.chat.approvals().some((approval: any) => approval.status === "pending"), 5_000);
  const now = await h.change({ requestId: h.asked().requestId, target: "admin", change: "deliver_now" });
  assert.equal(now.status, "rejected");
  assert.match(now.error, /waits for the User's approval/);
  const withdrawn = await h.change({ requestId: h.asked().requestId, target: "admin", change: "withdraw" });
  assert.equal(withdrawn.status, "withdrawn", JSON.stringify(withdrawn));
  assert.ok(h.chat.approvals().some((approval: any) => approval.status === "pending"), "the card stays for the helper's part");
  const card = h.chat.approvals().find((approval: any) => approval.status === "pending");
  await h.chat.service.respondToAppToolApproval({ conversationId: h.chat.conversation.id, approvalId: card.id, approve: false });
  await waitFor(() => h.chat.storage.current.metadata.running === false, 5_000);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(h.prompts("asker").length, 1, "nothing ran: the requester is not woken");
  assert.equal(h.prompts("helper").length, 0);
});

/** A member on a cloud machine, busy there: the request waits in its machine's queue. */
function cloudMember() {
  const asker: ChatParticipant = { ...fixtureParticipant("claude-code", { requestParticipants: "allow" }), id: "asker", handle: "asker" };
  const remote: ChatParticipant = { ...fixtureParticipant("codex-cli"), id: "remote-member", handle: "remote", homeMachineId: "box" };
  const h = testService({ conversation: chatConversation([asker, remote]) });
  const link = fakeServerLink();
  h.service.setServerLink(link as never);
  chatParts(h.service).requestChanges.withdrawWaitMs = 1_500;
  const actor = participantRequestActor(asker);
  const item = () => h.storage.current.messages.find((message: ChatMessage) => message.metadata?.participantRequest)?.metadata?.participantRequest?.items[0];
  const ask = async () => {
    const asked = await h.service.requestParticipantsFromTool(actor, { requests: [{ target: "remote", prompt: "Question for the cloud member" }] }) as any;
    await waitFor(() => link.ops.some((op) => op.kind === "turn.request"), 5_000);
    const request = link.ops.find((op): op is Extract<HubOp, { kind: "turn.request" }> => op.kind === "turn.request")!;
    // Its machine took it and holds it in its queue behind the member's turn.
    await h.service.applyServerEntries([fromServer(request.conversationId, "machine-device", { kind: "turn.claim",
      turn: { runId: request.runId, conversationId: request.conversationId, messageId: request.messageId, participantId: request.participantId, state: "claimed", executorDeviceId: "machine-device" } })]);
    return { asked, request };
  };
  return { h, link, actor, item, ask, remote };
}

test("a request waiting in a cloud member's queue is withdrawn by that member's device, through the server, as here", async () => {
  const { h, link, actor, item, ask } = cloudMember();
  const { asked, request } = await ask();
  const changing = h.service.memberRequestFromTool("change", actor, { requestId: asked.requestId, change: "withdraw" }) as Promise<any>;
  await waitFor(() => link.ops.some((op) => op.kind === "turn.withdraw"), 5_000);
  const withdraw = link.ops.find((op): op is Extract<HubOp, { kind: "turn.withdraw" }> => op.kind === "turn.withdraw")!;
  assert.equal(withdraw.runId, request.runId);
  assert.equal(link.ops.some((op) => op.kind === "turn.stop"), false, "never a Stop");
  // The machine withdrew it while it waited there, and ended its turn so.
  await h.service.applyServerEntries([fromServer(request.conversationId, "machine-device", { kind: "turn.finish",
    turn: { runId: request.runId, conversationId: request.conversationId, messageId: request.messageId, participantId: request.participantId, state: "finished", executorDeviceId: "machine-device", outcome: "withdrawn" } })]);
  const result = await changing;
  assert.equal(result.status, "withdrawn", JSON.stringify(result));
  await waitFor(() => item()?.status === "interrupted", 5_000);
  assert.equal(item()?.error, PARTICIPANT_REQUEST_WITHDRAWN);
});

test("a cloud member's device that did not withdraw it: a turn that then ends without a reply is not said withdrawn", async () => {
  const { h, actor, item, ask } = cloudMember();
  const { asked, request } = await ask();
  const result = await h.service.memberRequestFromTool("change", actor, { requestId: asked.requestId, change: "withdraw" }) as any;
  assert.equal(result.status, "not_confirmed", JSON.stringify(result));
  await h.service.applyServerEntries([fromServer(request.conversationId, "machine-device", { kind: "turn.finish",
    turn: { runId: request.runId, conversationId: request.conversationId, messageId: request.messageId, participantId: request.participantId, state: "finished", executorDeviceId: "machine-device", outcome: "stopped" } })]);
  await waitFor(() => item()?.status !== "running", 5_000);
  assert.notEqual(item()?.error, PARTICIPANT_REQUEST_WITHDRAWN);
});

test("a cloud member whose device does not withdraw it (it had started) goes on, and its reply comes back as usual", async () => {
  const { h, link, actor, item, ask, remote } = cloudMember();
  const { asked, request } = await ask();
  const result = await h.service.memberRequestFromTool("change", actor, { requestId: asked.requestId, change: "withdraw" }) as any;
  assert.equal(result.status, "not_confirmed", JSON.stringify(result));
  assert.ok(link.ops.some((op) => op.kind === "turn.withdraw"));
  // It runs there and answers.
  const reply: ChatMessage = {
    id: `reply-${request.runId}`, role: "participant", participantId: remote.id, content: "CLOUD_REPLY", createdAt: new Date().toISOString(), status: "done",
    metadata: { runId: request.runId, sourceMessageId: request.messageId, parentMessageId: request.messageId, serverSeq: 30_000, serverWriter: "machine-device" }
  };
  await h.service.applyServerEntries([fromServer(request.conversationId, "machine-device", { kind: "message.create", message: reply })]);
  await h.service.applyServerEntries([fromServer(request.conversationId, "machine-device", { kind: "turn.finish",
    turn: { runId: request.runId, conversationId: request.conversationId, messageId: request.messageId, participantId: request.participantId, state: "finished", executorDeviceId: "machine-device", outcome: "done" } })]);
  await waitFor(() => item()?.status === "answered", 5_000);
});
