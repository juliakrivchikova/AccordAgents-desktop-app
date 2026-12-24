import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { APP_PERMISSIONS_REQUEST_CHANGE_TOOL } from "../../shared/appMcpToolContracts";
import { CLAUDE_REJECT_STOP } from "../../shared/claudePlanApproval";
import { isChatMessageHiddenFromTimeline } from "../../shared/chatTimelineVisibility";
import type { HubOp } from "../../shared/hubOps";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, ChatRequestAnswer } from "../../shared/types";
import { HubClient } from "./hubClient";
import { chatDependencies, chatParts } from "./chat/test/chatParts";
import { approvalOf, at, callWaitsOn, chat, desk, linkedDesktop, toolApproval, until } from "./chat/test/cardFixtures";

/** The chat's main session, on the computer (the User, 2026-11-30: it answers
 *  members' approval cards and stops members). */
const main: ChatParticipant = {
  id: "33333333-3333-4333-8333-333333333333", handle: "main", roleConfigId: "main-session", kind: "claude-code",
  permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
};

const mainActor = (conversationId: string, capabilities: string[] = ["participants.control"]) => ({
  conversationId, participantId: main.id, roleConfigId: main.roleConfigId, roleConfigVersion: 0, capabilities
}) as never;

const withMain = (approvals: ChatAppToolApproval[] = [], extra: Record<string, unknown> = {}) =>
  ({ participants: [main, desk], mainSessionParticipantId: main.id, pendingAppToolApprovals: approvals, ...extra }) as never;

test("the main session answers a member's approval card with the card's own choice, through the User's server; the first answer counts and the card says who answered", async (t) => {
  const approvalId = randomUUID();
  const h = await linkedDesktop(t, chat("main-a", withMain([toolApproval(approvalId, desk, "main-a")])), (setup) => callWaitsOn(setup.desktopChat, approvalId));
  await until(() => h.card(approvalId), (item) => item?.state === "pending");

  // Not a choice the card offers; not the main session; not a member's CLI card.
  const wrong = await h.desktopChat.memberControlFromTool("answer", mainActor("main-a"), { approvalId, choice: "always" });
  assert.equal(wrong.status, "invalid_request");
  assert.match(String(wrong.error), /once = "Yes, allow once"/);
  const notMain = await h.desktopChat.memberControlFromTool("answer", mainActor("main-a", []), { approvalId, choice: "once" });
  assert.equal(notMain.status, "rejected");

  const answered = await h.desktopChat.memberControlFromTool("answer", mainActor("main-a"), { approvalId, choice: "once" });
  assert.equal(answered.ok, true, JSON.stringify(answered));
  const settled = await until(() => h.card(approvalId), (item) => item?.state === "settled");
  assert.deepEqual((settled!.answer as { answeredBy?: unknown }).answeredBy, { participantId: main.id, handle: "main" }, "the server keeps who answered");
  const approval = await approvalOf(h.desktopStorage, "main-a", approvalId);
  assert.equal(approval?.status, "approved");
  assert.equal(approval?.approvalScope, "once");
  assert.deepEqual(approval?.answeredBy, { participantId: main.id, handle: "main" }, "the card says the main session answered it");

  // The User answering after it: refused, the first answer is the one.
  const late = await h.phoneAnswers("main-a", approvalId, { approve: false });
  assert.equal(late.result.status, "rejected");
  const again = await h.desktopChat.memberControlFromTool("answer", mainActor("main-a"), { approvalId, choice: "deny" });
  assert.equal(again.status, "already_answered");
});

test("the server takes an answer in the main session's name only from the device it runs on, as itself, and only for a member's CLI card", async (t) => {
  const cliCard = randomUUID();
  const grant = {
    ...toolApproval(randomUUID(), desk, "main-b"), toolName: APP_PERMISSIONS_REQUEST_CHANGE_TOOL,
    request: { kind: "portable", permissions: ["webAccess"], reason: "To read the docs." }, summary: "Grant @taylor web access"
  } as unknown as ChatAppToolApproval;
  const h = await linkedDesktop(t, chat("main-b", withMain([toolApproval(cliCard, desk, "main-b"), grant])), (setup) => callWaitsOn(setup.desktopChat, cliCard));
  await until(() => h.card(cliCard), (item) => item?.state === "pending");
  await until(() => h.card(grant.id), (item) => item?.state === "pending");
  const desktopHub = new HubClient({ url: h.hubUrl, identity: () => h.desktopEvents.getOrCreateDeviceIdentity() });
  const write = async (client: HubClient, cardId: string, answer: Record<string, unknown>) => {
    const op: HubOp = { opId: `op-${randomUUID()}`, kind: "card.answer", conversationId: "main-b", cardId, answer };
    return (await client.writeOps([op])).results[0];
  };
  const asMain = { participantId: main.id, handle: "main" };
  assert.equal((await write(h.phoneHub, cliCard, { approve: true, answeredBy: asMain })).status, "rejected", "a phone is the User, never the main session");
  assert.equal((await write(desktopHub, cliCard, { approve: true, answeredBy: { participantId: desk.id, handle: "taylor" } })).status, "rejected",
    "only the chat's main session");
  assert.equal((await write(desktopHub, grant.id, { approve: true, answeredBy: asMain })).status, "rejected", "the app's own cards are the User's");
  // The tool says so before the server is asked.
  const tool = await h.desktopChat.memberControlFromTool("answer", mainActor("main-b"), { approvalId: grant.id, choice: "once" });
  assert.equal(tool.status, "rejected");
  assert.equal((await write(desktopHub, cliCard, { approve: true, answeredBy: asMain })).status, "accepted");
});

test("a request delivered now to a member waiting on its CLI's card answers the card No for that request, here, and the CLI is told to stop and wait for it", async (t) => {
  const approvalId = randomUUID();
  const card = { ...toolApproval(approvalId, desk, "main-c"), resumeContext: { runId: "member-run", triggerMessageId: "main-c-start" } } as ChatAppToolApproval;
  const h = await linkedDesktop(t, chat("main-c", withMain([card])), (setup) => callWaitsOn(setup.desktopChat, approvalId));
  await until(() => h.card(approvalId), (item) => item?.state === "pending");
  const parts = chatParts(h.desktopChat);
  const decision = parts.toolPermissions.waitForToolPermissionDecision("main-c", approvalId, undefined);

  // A request stopped before it was delivered: its card is not answered for it.
  await parts.runCancel.deliverNow("main-c", desk.id, "ended-run", "after-turn", "ended-message");
  assert.equal((await approvalOf(h.desktopStorage, "main-c", approvalId))?.status, "pending", "nothing is answered for a request that will not come");

  // Codex's way (its turn waits on the card): the card is answered, nothing is cut.
  const request = new AbortController();
  parts.activeRuns.chatRunControllers.set("request-run", new Set([request]));
  await parts.runCancel.deliverNow("main-c", desk.id, "request-run", "after-turn", "request-message");
  parts.activeRuns.chatRunControllers.delete("request-run");
  const told = await decision;
  assert.equal(told.approve, false);
  assert.equal(told.reason, CLAUDE_REJECT_STOP, "Claude Code's own rejection that stops and waits for what to do instead");
  const approval = await approvalOf(h.desktopStorage, "main-c", approvalId);
  assert.equal(approval?.status, "denied");
  assert.deepEqual(approval?.answeredBy, { participantId: main.id, handle: "main", forRequestMessageId: "request-message" });
  const settled = await until(() => h.card(approvalId), (item) => item?.state === "settled");
  assert.equal(((settled!.outcome as { approval?: ChatAppToolApproval }).approval)?.answeredBy?.handle, "main", "every device sees who declined it");
});

test("a request delivered now does not overrule the User's answer given first: its No goes through her server, where the first answer counts", async (t) => {
  const approvalId = randomUUID();
  const card = { ...toolApproval(approvalId, desk, "main-g"), resumeContext: { runId: "member-run", triggerMessageId: "main-g-start" } } as ChatAppToolApproval;
  const h = await linkedDesktop(t, chat("main-g", withMain([card])), (setup) => callWaitsOn(setup.desktopChat, approvalId));
  await until(() => h.card(approvalId), (item) => item?.state === "pending");
  const parts = chatParts(h.desktopChat);
  const decision = parts.toolPermissions.waitForToolPermissionDecision("main-g", approvalId, undefined);
  parts.activeRuns.chatRunControllers.set("request-run", new Set([new AbortController()]));
  // She allows it on her phone; the computer has not applied it yet.
  assert.equal((await h.phoneAnswers("main-g", approvalId, { approve: true })).result.status, "accepted");
  await parts.runCancel.deliverNow("main-g", desk.id, "request-run", "after-turn", "request-message");
  parts.activeRuns.chatRunControllers.delete("request-run");
  assert.equal((await decision).approve, true, "her Allow reaches the CLI");
  const approval = await until(() => approvalOf(h.desktopStorage, "main-g", approvalId), (item) => item?.status !== "pending");
  assert.equal(approval?.status, "approved");
  assert.equal(approval?.answeredBy, undefined, "her answer, not the main session's");
});

test("a member doing the main session's task waits on its CLI's card: the main session is woken once, with the card's choices", async (t) => {
  const approvalId = randomUUID();
  const request: ChatMessage = {
    id: "main-d-request", role: "participant", participantId: main.id, content: "", createdAt: at, status: "done",
    metadata: { participantRequest: {
      id: "batch-d", requesterParticipantId: main.id, requesterHandle: "main", source: "mcp", resumeRequester: true, status: "running", depth: 1,
      createdAt: at, updatedAt: at,
      items: [{ targetParticipantId: desk.id, targetHandle: "taylor", prompt: "Run the tests", status: "running", createdAt: at, updatedAt: at }]
    } }
  } as ChatMessage;
  const card = { ...toolApproval(approvalId, desk, "main-d"), resumeContext: { runId: "member-run", triggerMessageId: request.id, participantRequestBatchId: "batch-d" } } as ChatAppToolApproval;
  const h = await linkedDesktop(t, chat("main-d", withMain([card]), [request]), (setup) => callWaitsOn(setup.desktopChat, approvalId));
  const woken = await until(() => h.desktopStorage.getConversation("main-d"),
    (conversation) => Boolean(conversation?.messages.some((message) => message.metadata?.approvalWake?.approvalId === approvalId)));
  const line = woken!.messages.find((message) => message.metadata?.approvalWake?.approvalId === approvalId)!;
  assert.match(line.content, /@taylor is waiting on an approval card while it works on your task: Use Bash\./);
  // Bash without a command prefix to remember: the card offers no "for this chat", nor does the note.
  assert.match(line.content, /\(approvalId [^)]+\): once = "Yes, allow once"; deny = "No, tell it what to do differently"\./);
  assert.match(line.content, /app_chat_answer_approval/);
  assert.equal(line.metadata?.chatThreadRootId, request.id, "in the thread of the task it is about");
  await until(async () => h.turns.filter((turn) => turn.participantId === main.id && turn.triggerId === line.id).length, (count) => count === 1);
  // Saved again (and read again after a restart): not woken twice.
  await chatParts(h.desktopChat).store.saveConversation((await h.desktopStorage.getConversation("main-d"))!);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const lines = (await h.desktopStorage.getConversation("main-d"))!.messages.filter((message) => message.metadata?.approvalWake?.approvalId === approvalId);
  assert.equal(lines.length, 1);
});

test("a Codex member's card, which names only its turn's trigger, wakes the main session too when that trigger is the main session's request", async (t) => {
  const approvalId = randomUUID();
  const request: ChatMessage = {
    id: "main-f-request", role: "participant", participantId: main.id, content: "", createdAt: at, status: "done",
    metadata: { participantRequest: {
      id: "batch-f", requesterParticipantId: main.id, requesterHandle: "main", source: "mcp", resumeRequester: true, status: "running", depth: 1,
      createdAt: at, updatedAt: at,
      items: [{ targetParticipantId: desk.id, targetHandle: "taylor", prompt: "Run the tests", status: "running", createdAt: at, updatedAt: at }]
    } }
  } as ChatMessage;
  const card = {
    ...toolApproval(approvalId, desk, "main-f"), toolName: "codex_auto_review_approval",
    request: { kind: "codexApproval", method: "item/commandExecution/requestApproval", requestId: 7, action: "command", command: "npm test",
      options: [{ id: "accept", label: "Allow once", outcome: "approve" }, { id: "cancel", label: "Cancel", outcome: "cancel" }] },
    summary: "Run npm test", resumeContext: { runId: "member-run", triggerMessageId: request.id }
  } as unknown as ChatAppToolApproval;
  const h = await linkedDesktop(t, chat("main-f", withMain([card]), [request]));
  const woken = await until(() => h.desktopStorage.getConversation("main-f"),
    (conversation) => Boolean(conversation?.messages.some((message) => message.metadata?.approvalWake?.approvalId === approvalId)));
  const line = woken!.messages.find((message) => message.metadata?.approvalWake?.approvalId === approvalId)!;
  assert.match(line.content, /accept = "Allow once"; cancel = "Cancel"/);
});

test("a card of a turn that goes on with the main session's task wakes it, whether the member's CLI started the turn after background work, another member's answer resumed it or that member raised the card; one of a turn nobody asked for or of a late follow-up does not", async (t) => {
  const approvalId = randomUUID();
  const request: ChatMessage = {
    id: "main-h-request", role: "participant", participantId: main.id, content: "", createdAt: at, status: "done",
    metadata: { participantRequest: {
      id: "batch-h", requesterParticipantId: main.id, requesterHandle: "main", source: "mcp", resumeRequester: true, status: "completed", depth: 1,
      createdAt: at, updatedAt: at,
      items: [{ targetParticipantId: desk.id, targetHandle: "taylor", prompt: "Train it", status: "answered", createdAt: at, updatedAt: at, replyMessageId: "main-h-reply" }]
    } }
  } as ChatMessage;
  const reply = (id: string, requestAnswer?: ChatRequestAnswer): ChatMessage => ({
    id, role: "participant", participantId: desk.id, content: "It runs in the background.", createdAt: at, status: "done", metadata: requestAnswer ? { requestAnswer } : {}
  });
  // The turn's trigger is the member's own reply that started the work.
  const sam: ChatParticipant = { ...desk, id: randomUUID(), handle: "sam" };
  const cardAfter = (id: string, triggerMessageId: string, participantRequestBatchId?: string, requester = desk) =>
    ({ ...toolApproval(id, requester, "main-h"), resumeContext: { runId: `run-${id}`, triggerMessageId, participantRequestBatchId } }) as ChatAppToolApproval;
  const resumedId = randomUUID();
  const [helperId, lateId] = [randomUUID(), randomUUID()];
  // In the turn its CLI started it asked another member (such a request names
  // none it serves), and that answer's line resumes it.
  const asked = { ...request, id: "main-h-asked", participantId: desk.id, metadata: { sourceMessageId: "main-h-reply", participantRequest: {
    ...request.metadata!.participantRequest!, id: "batch-h2", requesterParticipantId: desk.id, requesterHandle: "taylor",
    items: [{ targetParticipantId: sam.id, targetHandle: "sam", prompt: "Check it", status: "answered", createdAt: at, updatedAt: at }]
  } } } as ChatMessage;
  const line = (id: string, metadata: ChatMessage["metadata"]) => ({ id, role: "system", content: "", createdAt: at, status: "done", metadata: { sourceMessageId: asked.id, ...metadata } }) as ChatMessage;
  const unasked = randomUUID();
  const h = await linkedDesktop(t, chat("main-h", withMain([cardAfter(approvalId, "main-h-reply"), cardAfter(resumedId, "main-h-resumed", "batch-h2"), cardAfter(helperId, asked.id, "batch-h2", sam),
    cardAfter(unasked, "main-h-own"), cardAfter(lateId, "main-h-late", "batch-h")
  ], { participants: [main, desk, sam] }), [
    request, reply("main-h-reply", { requestMessageId: request.id, state: "final" }), reply("main-h-own"), asked,
    line("main-h-resumed", {}), line("main-h-late", { followUpWake: { requestMessageId: asked.id, replyMessageId: "main-h-own" } })
  ]), (setup) => callWaitsOn(setup.desktopChat, approvalId));
  const wakes = (conversation: Awaited<ReturnType<typeof h.desktopStorage.getConversation>>) =>
    (conversation?.messages ?? []).filter((message) => message.metadata?.approvalWake);
  const woken = await until(() => h.desktopStorage.getConversation("main-h"), (conversation) => wakes(conversation).length > 2);
  assert.deepEqual(new Map(wakes(woken).map((message) => [message.metadata?.approvalWake?.approvalId, message.metadata?.chatThreadRootId])),
    new Map([[approvalId, request.id], [resumedId, request.id], [helperId, request.id]]));
});

test("the main session stops a member: its runs end, the chat shows it on every device; with force its own processes are killed", async (t) => {
  const h = await linkedDesktop(t, chat("main-e", withMain()));
  const parts = chatParts(h.desktopChat);
  const runner = chatDependencies(h.desktopChat).cliRunner as Record<string, unknown>;
  const killed: string[][] = [];
  runner.killMemberProcesses = async (conversationId: string, participantId: string) => {
    killed.push([conversationId, participantId]);
    return { processes: 3, survivors: 0 };
  };
  // A turn of the member that ends when it is stopped.
  const running = (runId: string) => {
    const controller = new AbortController();
    parts.activeRuns.registerTargetRun(runId, controller, { conversationId: "main-e", participantId: desk.id, participantHandle: desk.handle });
    controller.signal.addEventListener("abort", () => parts.activeRuns.unregisterTargetRun(runId, controller), { once: true });
    return controller;
  };
  const first = running("desk-run-1");
  const stopped = await h.desktopChat.memberControlFromTool("stop", mainActor("main-e"), { target: "@taylor", reason: "It went the wrong way." });
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.status, "stopped");
  assert.equal(first.signal.aborted, true, "its turn was stopped as the User's Stop stops it");
  assert.deepEqual(killed, [], "nothing is killed without force");

  running("desk-run-2");
  const forced = await h.desktopChat.memberControlFromTool("stop", mainActor("main-e"), { target: "taylor", force: true });
  assert.equal(forced.status, "killed");
  assert.equal(forced.killedProcesses, 3);
  assert.deepEqual(killed, [["main-e", desk.id]], "its own processes, by the member, never by a name");

  // Force with no process of its to kill (Antigravity runs one per turn):
  // stopped, never said killed.
  runner.killMemberProcesses = async () => ({ processes: 0, survivors: 0 });
  running("desk-run-3");
  assert.equal((await h.desktopChat.memberControlFromTool("stop", mainActor("main-e"), { target: "taylor", force: true })).status, "stopped");

  const lines = (await h.desktopStorage.getConversation("main-e"))!.messages.filter((message) => message.metadata?.memberStop);
  assert.deepEqual(lines.map((message) => message.content), [
    "The main session stopped @taylor. It went the wrong way.", "The main session killed @taylor: its processes were ended.", "The main session stopped @taylor."
  ]);
  assert.equal(lines.every((message) => !isChatMessageHiddenFromTimeline(message)), true, "shown in the chat, on the desktop and the phone");
  assert.equal((await h.desktopChat.memberControlFromTool("stop", mainActor("main-e"), { target: "main" })).status, "rejected", "not itself");
  assert.equal((await h.desktopChat.memberControlFromTool("stop", mainActor("main-e", []), { target: "taylor" })).status, "rejected", "only the main session");
});
