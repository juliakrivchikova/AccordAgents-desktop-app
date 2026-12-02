import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { controlCardFromHubCard } from "../../shared/mobileControlCards";
import type { ChatAppToolApproval, ChatParticipant, ChatParticipantSession } from "../../shared/types";
import { chatParts } from "./chat/test/chatParts";
import { approvalOf, at, chat, chatService, desk, linkedDesktop, until } from "./chat/test/cardFixtures";
import { toolPermissionActor } from "./chat/test/permissionFixtures";

/**
 * A member's CLI asking with its own question tool (Claude Code's
 * AskUserQuestion, Codex's request_user_input, Grok's ask_user_question):
 * the card its desktop raises on the User's server, read the way the server
 * shows it to the phone, and answered from the phone, reaches the CLI in
 * the CLI's own answer shape; Cancel is the CLI's own; an older phone's
 * plain Allow is refused and the card asked again. The CLIs are played by
 * the test, in the shapes they send (probed 2026-12-01).
 */

const member = (id: string, handle: string, kind: ChatParticipant["kind"]): ChatParticipant => ({
  id, handle, kind, roleConfigId: "software-engineer", permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
});
const CODEX = member("33333333-3333-4333-8333-333333333333", "codex", "codex-cli");
const GROK = member("44444444-4444-4444-8444-444444444444", "grok", "grok-cli");

function session(participant: ChatParticipant): ChatParticipantSession {
  return {
    participantId: participant.id, sessionId: `${participant.handle}-session`, roleConfigId: "software-engineer", roleConfigVersion: 1,
    roleLabel: "Software engineer", roleInstructions: "", roleAppToolCapabilities: [], participantKind: participant.kind,
    participantAgentMode: "default", participantPermissions: participant.permissions, updatedAt: at
  } as ChatParticipantSession;
}

const CODEX_PARAMS = {
  threadId: "codex-thread", turnId: "turn-1", itemId: "item-1", isBlocking: true,
  questions: [
    { id: "db", header: "Database", question: "Which database?", options: [{ label: "SQLite", description: "File" }, { label: "Postgres", description: "Server" }], isOther: true, isSecret: false },
    { id: "token", header: "Token", question: "Paste the API token", options: null, isOther: false, isSecret: true }
  ]
};
const GROK_PARAMS = {
  sessionId: "s", toolCallId: "call-q", mode: "default",
  questions: [{ question: "Which framework?", options: [{ label: "React" }, { label: "Vue", description: "Lighter" }] }]
};
const CLAUDE_INPUT = {
  questions: [{ question: "Which color do you prefer?", header: "Color", options: [{ label: "Blue", description: "Calm" }, { label: "Red", description: "Bold" }], multiSelect: false }]
};

async function pendingCard(h: Awaited<ReturnType<typeof linkedDesktop>>, conversationId: string, match: (approval: ChatAppToolApproval) => boolean): Promise<ChatAppToolApproval> {
  const approval = (await until(async () => ((await h.desktopStorage.getConversation(conversationId))?.metadata.pendingAppToolApprovals as ChatAppToolApproval[] | undefined)
    ?.find((item) => item.status === "pending" && match(item)), Boolean))!;
  await until(() => h.card(approval.id), (item) => item?.state === "pending");
  return approval;
}

test("a CLI's own questions answered from the phone reach it in its own shape; a secret is not kept; Cancel is the CLI's own", async (t) => {
  const conversationId = "cards-questions";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [desk, CODEX, GROK] } as never));
  const parts = chatParts(h.desktopChat);
  parts.codexApprovals.setCodexApprovalWaitMsForTests(10_000);
  const cancelled: string[] = [];
  const cancelRun = parts.runCancel.cancelRun.bind(parts.runCancel);
  parts.runCancel.cancelRun = (runId: string, reason?: string) => {
    cancelled.push(runId);
    return cancelRun(runId, reason);
  };
  const ask = (participant: ChatParticipant, method: string, params: Record<string, unknown>, requestId: number) => {
    const conversation = h.desktopStorage.getConversation(conversationId);
    return conversation.then((current) => parts.codexApprovals.requestCodexApprovalFromCli(current!, participant, session(participant), `run-${requestId}`,
      `${conversationId}-start`, { id: requestId, method, params, signal: new AbortController().signal, responseDelivered: Promise.resolve({ turnActive: true }) } as never));
  };

  // Codex: its ids, a note as user_note, the secret's words reach it only.
  const codexAnswer = ask(CODEX, "item/tool/requestUserInput", CODEX_PARAMS, 201);
  void codexAnswer.catch((error) => console.error("codex ask failed", error));
  const codexCard = await pendingCard(h, conversationId, (item) => (item.request as { requestId?: unknown }).requestId === 201);
  const shown = controlCardFromHubCard((await h.card(codexCard.id))!)!;
  assert.deepEqual(shown.questions?.map((question) => question.id), ["db", "token"], "the phone gets the questions");
  // An older phone's Submit without answers: refused, asked again.
  const old = await h.phoneAnswers(conversationId, codexCard.id, { approve: true, codexDecisionId: "submit" });
  assert.equal(old.result.status, "accepted");
  const askedAgain = await until(() => h.card(codexCard.id), (item) => item?.state === "pending" && Boolean((item.card as { refusals?: unknown[] }).refusals?.length));
  assert.match(JSON.stringify((askedAgain!.card as { refusals?: unknown[] }).refusals), /Update the phone app to answer this question/);
  const sent = await h.phoneAnswers(conversationId, codexCard.id, {
    approve: true, questionAnswers: { db: { selected: ["SQLite"], note: "keep it local" }, token: { selected: [], other: "sk-123" } }
  });
  assert.equal(sent.result.status, "accepted");
  assert.deepEqual(await codexAnswer, { answers: { db: { answers: ["SQLite", "user_note: keep it local"] }, token: { answers: ["sk-123"] } } });
  await until(() => h.card(codexCard.id), (item) => item?.state === "settled");
  // Taken by its call: the card no longer marks it as not taken.
  const codexAnswered = (await until(() => approvalOf(h.desktopStorage, conversationId, codexCard.id), (item) => !item?.questionUndeliveredAt))!;
  assert.equal(codexAnswered.status, "approved");
  assert.deepEqual(codexAnswered.questionAnswers, { db: { selected: ["SQLite"], note: "keep it local" }, token: { selected: [], hidden: true } });
  assert.ok(!JSON.stringify(await h.desktopStorage.getConversation(conversationId)).includes("sk-123"), "the secret is nowhere in the chat");
  assert.equal(cancelled.length, 0, "an answer does not stop the turn");

  // Codex's Cancel: no answers, and its turn stops, as its Esc interrupts.
  const codexCancel = ask(CODEX, "item/tool/requestUserInput", { ...CODEX_PARAMS, itemId: "item-2" }, 202);
  void codexCancel.catch(() => undefined);
  const cancelCard = await pendingCard(h, conversationId, (item) => (item.request as { requestId?: unknown }).requestId === 202);
  await h.phoneAnswers(conversationId, cancelCard.id, { approve: false });
  assert.deepEqual(await codexCancel, { answers: {} });
  await until(async () => cancelled, (runs) => runs.includes("run-202"));
  assert.equal((await approvalOf(h.desktopStorage, conversationId, cancelCard.id))?.status, "cancelled");

  // Grok: by question text; her own words as its Other with notes.
  const grokAnswer = ask(GROK, "grok/ask_user_question", GROK_PARAMS, 203);
  void grokAnswer.catch(() => undefined);
  const grokCard = await pendingCard(h, conversationId, (item) => (item.request as { requestId?: unknown }).requestId === 203);
  assert.equal(grokCard.summary, "Which framework?");
  await h.phoneAnswers(conversationId, grokCard.id, { approve: true, questionAnswers: { q1: { selected: [], other: "Svelte" } } });
  assert.deepEqual(await grokAnswer, { outcome: "accepted", answers: { "Which framework?": ["Other"] }, annotations: { "Which framework?": { notes: "Svelte" } } });
  const grokCancel = ask(GROK, "grok/ask_user_question", { ...GROK_PARAMS, toolCallId: "call-q2" }, 204);
  void grokCancel.catch(() => undefined);
  const grokCancelCard = await pendingCard(h, conversationId, (item) => (item.request as { requestId?: unknown }).requestId === 204);
  await h.phoneAnswers(conversationId, grokCancelCard.id, { approve: false });
  assert.deepEqual(await grokCancel, { outcome: "cancelled" });
  assert.ok(!cancelled.includes("run-204"), "Grok decides itself what its cancelled question means");

  // Claude Code: AskUserQuestion through its permission prompt, answered
  // into its own input, the turn goes on with it.
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const actor = toolPermissionActor(desk, conversation, "run-205");
  const claudeAnswer = h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_q1" });
  const claudeCard = await pendingCard(h, conversationId, (item) => (item.request as { toolName?: unknown }).toolName === "AskUserQuestion");
  assert.deepEqual(controlCardFromHubCard((await h.card(claudeCard.id))!)!.questions?.map((question) => question.question), ["Which color do you prefer?"]);
  await h.phoneAnswers(conversationId, claudeCard.id, { approve: true, questionAnswers: { q1: { selected: ["Red"], note: "darker" } } });
  assert.deepEqual(await claudeAnswer, {
    behavior: "allow",
    updatedInput: { ...CLAUDE_INPUT, answers: { "Which color do you prefer?": "Red" }, annotations: { "Which color do you prefer?": { notes: "darker" } } }
  });
  const claudeAnswered = (await until(() => approvalOf(h.desktopStorage, conversationId, claudeCard.id), (item) => item?.status === "approved"))!;
  assert.deepEqual(claudeAnswered.questionAnswers, { q1: { selected: ["Red"], note: "darker" } });
  const messages = (await h.desktopStorage.getConversation(conversationId))!.messages.map((message) => message.content);
  assert.ok(messages.includes("@taylor asks: Which color do you prefer?"), "the question is said in the chat");
  assert.ok(messages.includes("Answered @taylor: Color: Red (note: darker)."), "and its answer");
});

test("Claude Code's AskUserQuestion: Cancel is its Esc, a wrong answer is refused, a rule never answers it, the same call asked again gets her answer", async (t) => {
  const conversationId = "cards-claude-questions";
  const h = await linkedDesktop(t, chat(conversationId));
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  // A rule "for this chat" for the tool does not answer a question.
  conversation.metadata = { ...conversation.metadata, appToolApprovalPolicies: [{ id: "p1", participantId: desk.id, roleConfigId: desk.roleConfigId,
    toolName: "app_tool_permission", capability: "permissions.request", targetToolName: "AskUserQuestion", scope: "chat", createdAt: at, updatedAt: at }] };
  await (chatParts(h.desktopChat).store as unknown as { saveConversation(c: unknown): Promise<void> }).saveConversation(conversation);

  const actor = toolPermissionActor(desk, conversation, "run-301");
  const cancelled = h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_c1" });
  const card = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_c1");
  // An answer that is not one of its options: refused, asked again.
  await h.phoneAnswers(conversationId, card.id, { approve: true, questionAnswers: { q1: { selected: ["Green"] } } });
  const again = await until(() => h.card(card.id), (item) => item?.state === "pending" && Boolean((item.card as { refusals?: unknown[] }).refusals?.length));
  assert.match(JSON.stringify((again!.card as { refusals?: unknown[] }).refusals), /has no such option/);
  await h.phoneAnswers(conversationId, card.id, { approve: false });
  assert.deepEqual(await cancelled, {
    behavior: "deny",
    message: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."
  });
  assert.equal((await approvalOf(h.desktopStorage, conversationId, card.id))?.status, "denied");

  // Answered, then the same call asked again (the CLI's retry): her answer.
  const first = h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_c2" });
  const second = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_c2");
  await h.phoneAnswers(conversationId, second.id, { approve: true, questionAnswers: { q1: { selected: ["Blue"] } } });
  const answered = await first;
  assert.deepEqual((answered.updatedInput as { answers?: unknown }).answers, { "Which color do you prefer?": "Blue" });
  await until(() => approvalOf(h.desktopStorage, conversationId, second.id), (item) => item?.status === "approved");
  assert.deepEqual(await h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_c2" }), answered);

  // Questions it cannot have asked are refused back to it.
  const broken = await h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: { questions: [] }, tool_use_id: "toolu_c3" });
  assert.deepEqual(broken, { behavior: "deny", message: "The question tool asked no question." });
});

test("the main session answers a member's question card with answers to its questions, or cancels it; a wrong answer is said with the questions", async (t) => {
  const main: ChatParticipant = {
    id: "66666666-6666-4666-8666-666666666666", handle: "main", roleConfigId: "main-session", kind: "claude-code",
    permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
  };
  const conversationId = "cards-main-questions";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [main, desk], mainSessionParticipantId: main.id } as never));
  const mainActor = { conversationId, participantId: main.id, roleConfigId: main.roleConfigId, roleConfigVersion: 0, capabilities: ["participants.control"] } as never;
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const actor = toolPermissionActor(desk, conversation, "run-401");

  const call = h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_m1" });
  const card = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_m1");
  const noAnswers = await h.desktopChat.memberControlFromTool("answer", mainActor, { approvalId: card.id, choice: "answer" });
  assert.equal(noAnswers.status, "invalid_request");
  assert.match(String(noAnswers.error), /q1 = "Which color do you prefer\?" options "Blue", "Red" \(one answer, own words\)/, "the questions are listed");
  const wrong = await h.desktopChat.memberControlFromTool("answer", mainActor, { approvalId: card.id, choice: "answer", answers: { q1: { selected: ["Teal"] } } });
  assert.match(String(wrong.error), /has no such option/);
  const withAnswersOnCancel = await h.desktopChat.memberControlFromTool("answer", mainActor, { approvalId: card.id, choice: "cancel", answers: { q1: { selected: ["Blue"] } } });
  assert.match(String(withAnswersOnCancel.error), /takes no answers/);
  const answered = await h.desktopChat.memberControlFromTool("answer", mainActor, { approvalId: card.id, choice: "answer", answers: { q1: { selected: ["Blue"] } } });
  assert.equal(answered.ok, true, JSON.stringify(answered));
  assert.deepEqual((await call).updatedInput, { ...CLAUDE_INPUT, answers: { "Which color do you prefer?": "Blue" } });
  const approval = await until(() => approvalOf(h.desktopStorage, conversationId, card.id), (item) => item?.status === "approved");
  assert.deepEqual(approval?.answeredBy, { participantId: main.id, handle: "main" }, "the card says the main session answered it");

  const second = h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_m2" });
  const secondCard = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_m2");
  await h.desktopChat.memberControlFromTool("answer", mainActor, { approvalId: secondCard.id, choice: "cancel" });
  assert.equal((await second).behavior, "deny");
});

test("a question waits as long as the member's turn may run, not 30 minutes; past it the CLI is told, and the card stays open, answered as a message", async (t) => {
  const conversationId = "cards-question-wait";
  const h = await linkedDesktop(t, chat(conversationId));
  const parts = chatParts(h.desktopChat) as unknown as { toolPermissions: { deps: { cliRunner: Record<string, unknown> } } };
  // The turn's time limit (Settings), here a fraction of a second.
  parts.toolPermissions.deps.cliRunner.runTimeoutMs = () => 300;
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const call = h.desktopChat.requestToolPermissionFromTool(toolPermissionActor(desk, conversation, "run-wait"), { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_w1" });
  assert.deepEqual(await call, { behavior: "deny", message: "Nobody answered within the turn's time limit." });
  // The User, 2026-12-01: a question stays open when its turn is gone.
  const card = await until(async () => ((await h.desktopStorage.getConversation(conversationId))!.metadata.pendingAppToolApprovals as ChatAppToolApproval[])
    .find((item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_w1"), (item) => Boolean(item?.questionDetachedAt));
  assert.equal(card!.status, "pending", "still open");
  const shown = controlCardFromHubCard((await until(() => h.card(card!.id), (item) => (item?.card as { approval?: ChatAppToolApproval })?.approval?.questionDetachedAt !== undefined))!)!;
  assert.equal(shown.summary, "@taylor is no longer waiting on this question. Your answer goes to it as a message.", "the phone says where her answer goes");
  const before = h.turns.length;
  await h.phoneAnswers(conversationId, card!.id, { approve: true, questionAnswers: { q1: { selected: ["Blue"] } } });
  const turn = await until(async () => h.turns.slice(before).find((item) => item.participantId === desk.id), Boolean);
  const message = (await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === turn!.triggerId)!;
  assert.equal(message.content, "User answered your questions:\n- Which color do you prefer?\n  Blue", "her answer goes to the member as a message with the question");
  assert.equal((await approvalOf(h.desktopStorage, conversationId, card!.id))?.status, "approved", "and the card shows it was answered");
});

test("a question survives Stop and a restart of the app, and is answered as a message; an archived chat closes it", async (t) => {
  const conversationId = "cards-question-restart";
  const h = await linkedDesktop(t, chat(conversationId));
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  // Stop of the run its call waits in: the call is told, the card stays.
  const actor = toolPermissionActor(desk, conversation, "run-stop");
  const stopped = h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_s1" });
  const card = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_s1");
  const parts = chatParts(h.desktopChat);
  await (parts.store as unknown as { withChatMutation(c: unknown, f: () => Promise<void>): Promise<void> }).withChatMutation(conversation, async () => {
    parts.approvalDecisions.markPendingAppToolApprovalsForRunTerminal(conversation, "run-stop", "Stopped by user.");
    await (parts.store as unknown as { saveConversation(c: unknown): Promise<void> }).saveConversation(conversation);
  });
  assert.equal((await stopped).behavior, "deny", "its CLI no longer waits");
  const open = await until(() => approvalOf(h.desktopStorage, conversationId, card.id), (item) => Boolean(item?.questionDetachedAt));
  assert.equal(open!.status, "pending");

  // A restart: a question no call waits on is not expired, it is open.
  const orphan = { ...open!, id: "orphan-question", questionDetachedAt: undefined, resumeContext: { runId: "run-gone", triggerMessageId: `${conversationId}-start` } };
  const reloaded = (await h.desktopStorage.getConversation(conversationId))!;
  reloaded.metadata = { ...reloaded.metadata, pendingAppToolApprovals: [...(reloaded.metadata.pendingAppToolApprovals as ChatAppToolApproval[]), orphan] };
  assert.equal(parts.toolPermissions.expireOrphanedToolPermissions(reloaded), true);
  const kept = (reloaded.metadata.pendingAppToolApprovals as ChatAppToolApproval[]).find((item) => item.id === "orphan-question")!;
  assert.equal(kept.status, "pending");
  assert.equal(typeof kept.questionDetachedAt, "string");

  // Archived: closed with the chat.
  await h.desktopChat.setArchived({ conversationId, archived: true } as never);
  const closed = await until(() => approvalOf(h.desktopStorage, conversationId, card.id), (item) => item?.status !== "pending");
  assert.equal(closed!.status, "cancelled");
});

test("a question its call asks again is answered into that call, never twice; one answered as a message is not given to the call again", async (t) => {
  const conversationId = "cards-question-rejoin";
  const h = await linkedDesktop(t, chat(conversationId));
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const actor = toolPermissionActor(desk, conversation, "run-rejoin");
  const ask = (id: string, abandoned?: AbortSignal) => h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: id }, abandoned);

  // Its CLI stops waiting (the call is dropped): the card stays open.
  const dropped = new AbortController();
  const first = ask("toolu_j1", dropped.signal);
  const card = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_j1");
  dropped.abort();
  assert.equal((await first).behavior, "deny");
  await until(() => approvalOf(h.desktopStorage, conversationId, card.id), (item) => Boolean(item?.questionDetachedAt));
  // The same call asks again: waited on again, and her answer goes into it.
  const again = ask("toolu_j1");
  const waited = await until(() => approvalOf(h.desktopStorage, conversationId, card.id), (item) => item?.status === "pending" && !item.questionDetachedAt);
  assert.ok(waited, "the card no longer says nothing waits");
  const before = h.turns.length;
  await until(() => h.card(card.id), (item) => item?.state === "pending");
  await h.phoneAnswers(conversationId, card.id, { approve: true, questionAnswers: { q1: { selected: ["Blue"] } } });
  assert.deepEqual(((await again).updatedInput as { answers?: unknown }).answers, { "Which color do you prefer?": "Blue" });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(h.turns.slice(before).filter((item) => item.participantId === desk.id).length, 0, "not also sent as a message");

  // Answered as a message, then the same call asks again: told so, no answer.
  const dropped2 = new AbortController();
  const third = ask("toolu_j2", dropped2.signal);
  const card2 = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_j2");
  dropped2.abort();
  await third;
  await until(() => approvalOf(h.desktopStorage, conversationId, card2.id), (item) => Boolean(item?.questionDetachedAt));
  await until(() => h.card(card2.id), (item) => (item?.card as { approval?: ChatAppToolApproval })?.approval?.questionDetachedAt !== undefined);
  await h.phoneAnswers(conversationId, card2.id, { approve: true, questionAnswers: { q1: { selected: ["Red"] } } });
  await until(() => approvalOf(h.desktopStorage, conversationId, card2.id), (item) => item?.status === "approved");
  assert.deepEqual(await ask("toolu_j2"), {
    behavior: "deny", message: "User answered this question after you stopped waiting on it: her answer comes as your next message."
  });
});

test("an answer whose call stopped waiting while it was routed goes as a message; another device's question and an archived chat's are not left open here", async (t) => {
  const conversationId = "cards-question-race";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [desk, CODEX] } as never));
  const parts = chatParts(h.desktopChat);
  parts.codexApprovals.setCodexApprovalWaitMsForTests(10_000);
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;

  // Claude Code: the router saw a waiting call, which is gone by the time
  // the answer is applied.
  const call = h.desktopChat.requestToolPermissionFromTool(toolPermissionActor(desk, conversation, "run-race"), { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_r1" });
  const card = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_r1");
  const waiters = (parts.toolPermissions as unknown as { toolPermissionWaiters: Map<string, number> }).toolPermissionWaiters;
  waiters.delete(card.id);
  const before = h.turns.length;
  await parts.toolPermissions.respondToToolPermissionApproval({ conversationId, approvalId: card.id, approve: true, questionAnswers: { q1: { selected: ["Red"] } } } as never);
  const answered = await until(() => approvalOf(h.desktopStorage, conversationId, card.id), (item) => item?.status === "approved");
  assert.equal(typeof answered!.questionDetachedAt, "string", "settled with no call waiting");
  const turn = await until(async () => h.turns.slice(before).find((item) => item.participantId === desk.id), Boolean);
  const message = (await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === turn!.triggerId)!;
  assert.equal(message.content, "User answered your questions:\n- Which color do you prefer?\n  Red");
  parts.toolPermissions.resolveToolPermissionApproval(card.id, { approve: false, source: "abort", reason: "test over" });
  await call;

  // Codex: its call is gone (its time ran out, say) when her answer comes.
  const codexAsk = parts.codexApprovals.requestCodexApprovalFromCli((await h.desktopStorage.getConversation(conversationId))!, CODEX, session(CODEX), "run-codex-race",
    `${conversationId}-start`, { id: 501, method: "item/tool/requestUserInput", params: CODEX_PARAMS, signal: new AbortController().signal, responseDelivered: Promise.resolve({ turnActive: true }) } as never);
  void codexAsk.catch(() => undefined);
  const codexCard = await pendingCard(h, conversationId, (item) => (item.request as { requestId?: unknown }).requestId === 501);
  parts.codexApprovals.codexApprovalResolvers.get(codexCard.id)!.submitted = true;
  const beforeCodex = h.turns.length;
  await parts.codexApprovals.respondToCodexApproval((await h.desktopStorage.getConversation(conversationId))!,
    { conversationId, approvalId: codexCard.id, approve: true, questionAnswers: { db: { selected: ["SQLite"] }, token: { selected: [], other: "s3cret" } } } as never);
  const codexTurn = await until(async () => h.turns.slice(beforeCodex).find((item) => item.participantId === CODEX.id), Boolean);
  const codexMessage = (await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === codexTurn!.triggerId)!;
  assert.doesNotMatch(codexMessage.content, /s3cret/, "a secret is never kept in the chat");
  assert.match(codexMessage.content, /A secret answer was given but is not passed on in a message/, "the member is told it was not passed on");
  parts.codexApprovals.codexApprovalResolvers.get(codexCard.id)?.cleanup();

  // Another machine's member's question, and any question of an archived
  // chat, at a restart.
  const current = (await h.desktopStorage.getConversation(conversationId))!;
  const base = (await approvalOf(h.desktopStorage, conversationId, codexCard.id))!;
  const elsewhere = { ...base, id: "elsewhere-question", status: "pending" as const, questionAnswers: undefined, questionDetachedAt: undefined, homeMachineId: "machine-far" };
  current.metadata = { ...current.metadata, pendingAppToolApprovals: [...(current.metadata.pendingAppToolApprovals as ChatAppToolApproval[]), elsewhere] };
  parts.codexApprovals.expireOrphanedCodexApprovals(current);
  const far = (current.metadata.pendingAppToolApprovals as ChatAppToolApproval[]).find((item) => item.id === "elsewhere-question")!;
  assert.equal(far.questionDetachedAt, undefined, "its own device says when it is left open");
  const claudeOrphan = { ...answered!, id: "archived-question", status: "pending" as const, questionDetachedAt: undefined, questionAnswers: undefined };
  current.metadata = { ...current.metadata, archived: true, pendingAppToolApprovals: [...(current.metadata.pendingAppToolApprovals as ChatAppToolApproval[]), claudeOrphan] };
  assert.equal(parts.toolPermissions.expireOrphanedToolPermissions(current), true);
  const archivedCard = (current.metadata.pendingAppToolApprovals as ChatAppToolApproval[]).find((item) => item.id === "archived-question")!;
  assert.equal(archivedCard.status, "cancelled");
  assert.equal(archivedCard.error, "The chat was archived.");
});

test("an answer routed as a message while its call waits on the question again goes into that call", async (t) => {
  const conversationId = "cards-question-handover";
  const h = await linkedDesktop(t, chat(conversationId));
  const parts = chatParts(h.desktopChat);
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const call = h.desktopChat.requestToolPermissionFromTool(toolPermissionActor(desk, conversation, "run-handover"), { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_h1" });
  const card = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_h1");
  const before = h.turns.length;
  // Routed to the message path when no call waited; its call asks again
  // before the answer is applied.
  await parts.questionMessages.respond({ conversationId, approvalId: card.id, approve: true, questionAnswers: { q1: { selected: ["Red"] } } } as never);
  assert.deepEqual(((await call).updatedInput as { answers?: unknown }).answers, { "Which color do you prefer?": "Red" });
  const settled = await until(() => approvalOf(h.desktopStorage, conversationId, card.id), (item) => item?.status === "approved");
  assert.equal(settled!.questionDetachedAt, undefined, "answered into the call, not as a message");
  assert.ok(!(await h.desktopStorage.getConversation(conversationId))!.messages.some((message) => message.content.startsWith("User answered your questions")));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(h.turns.slice(before).filter((item) => item.participantId === desk.id).length, 0, "not also sent as a message");
});

test("an answer never waits nowhere: a call that waits when it goes as a message hears so, and one recorded for a call that ended goes as a message", async (t) => {
  const conversationId = "cards-question-never-lost";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [desk, CODEX] } as never));
  const parts = chatParts(h.desktopChat);
  parts.codexApprovals.setCodexApprovalWaitMsForTests(10_000);
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const actor = toolPermissionActor(desk, conversation, "run-never-lost");
  const sentAsMessage = async (before: number, participantId: string, answer: string) => {
    const turn = await until(async () => h.turns.slice(before).find((item) => item.participantId === participantId), Boolean);
    const message = (await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === turn!.triggerId)!;
    assert.match(message.content, new RegExp(`\\n  ${answer}`));
  };

  // Settled as a message while a call waits on it (it asked again at that
  // moment): the call is told her answer comes as its next message.
  const waiting = h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_n1" });
  const first = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_n1");
  let before = h.turns.length;
  await parts.questionMessages.respond({ conversationId, approvalId: first.id, approve: true, questionAnswers: { q1: { selected: ["Blue"] } } } as never, undefined, undefined, false);
  assert.deepEqual(await waiting, { behavior: "deny", message: "User answered this question after you stopped waiting on it: her answer comes as your next message." });
  await sentAsMessage(before, desk.id, "Blue");

  // Recorded for its call, which then ended before getting it: sent as a message.
  const dropped = new AbortController();
  const ended = h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_n2" }, dropped.signal);
  const second = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_n2");
  const store = parts.store as unknown as { withChatMutation(c: unknown, f: () => Promise<void>): Promise<void>; saveConversation(c: unknown): Promise<void> };
  const current = (await h.desktopStorage.getConversation(conversationId))!;
  await store.withChatMutation(current, async () => {
    current.metadata = { ...current.metadata, pendingAppToolApprovals: (current.metadata.pendingAppToolApprovals as ChatAppToolApproval[])
      .map((item) => item.id === second.id ? { ...item, status: "approved" as const, questionAnswers: { q1: { selected: ["Red"] } }, questionUndeliveredAt: at } : item) };
    await store.saveConversation(current);
  });
  before = h.turns.length;
  dropped.abort();
  assert.equal((await ended).behavior, "deny");
  await sentAsMessage(before, desk.id, "Red");
  assert.equal(typeof (await approvalOf(h.desktopStorage, conversationId, second.id))!.questionDetachedAt, "string");
  assert.deepEqual(await h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_n2" }), {
    behavior: "deny", message: "User answered this question after you stopped waiting on it: her answer comes as your next message."
  }, "never also given to the call asking again");

  // Codex: its answer could not be delivered (its turn stopped at that moment).
  const lost = Promise.reject(new Error("connection closed"));
  lost.catch(() => undefined);
  const codexAsk = parts.codexApprovals.requestCodexApprovalFromCli((await h.desktopStorage.getConversation(conversationId))!, CODEX, session(CODEX), "run-codex-lost",
    `${conversationId}-start`, { id: 601, method: "item/tool/requestUserInput", params: { ...CODEX_PARAMS, questions: [CODEX_PARAMS.questions[0]] },
      signal: new AbortController().signal, responseDelivered: lost } as never);
  void codexAsk.catch(() => undefined);
  const codexCard = await pendingCard(h, conversationId, (item) => (item.request as { requestId?: unknown }).requestId === 601);
  before = h.turns.length;
  await h.phoneAnswers(conversationId, codexCard.id, { approve: true, questionAnswers: { db: { selected: ["Postgres"] } } });
  await sentAsMessage(before, CODEX.id, "Postgres");

  // A secret answer it could not receive: a message never carries it, and the card says so.
  const secretAsk = parts.codexApprovals.requestCodexApprovalFromCli((await h.desktopStorage.getConversation(conversationId))!, CODEX, session(CODEX), "run-codex-secret",
    `${conversationId}-start`, { id: 602, method: "item/tool/requestUserInput", params: { ...CODEX_PARAMS, itemId: "item-s" },
      signal: new AbortController().signal, responseDelivered: lost } as never);
  void secretAsk.catch(() => undefined);
  const secretCard = await pendingCard(h, conversationId, (item) => (item.request as { requestId?: unknown }).requestId === 602);
  before = h.turns.length;
  await h.phoneAnswers(conversationId, secretCard.id, { approve: true, questionAnswers: { db: { selected: ["SQLite"] }, token: { selected: [], other: "sk-999" } } });
  await sentAsMessage(before, CODEX.id, "SQLite");
  const secretSent = (await until(() => approvalOf(h.desktopStorage, conversationId, secretCard.id), (item) => Boolean(item?.questionDetachedAt)))!;
  assert.equal(secretSent.error, "Your secret answer did not reach @codex: a message never carries a secret.");
  assert.ok(!JSON.stringify(await h.desktopStorage.getConversation(conversationId)).includes("sk-999"));

  // Where it cannot go (the chat archived meanwhile), the chat says so.
  const archived = (await h.desktopStorage.getConversation(conversationId))!;
  const late = { ...first, id: "late-answer", status: "approved" as const, questionDetachedAt: undefined, questionAnswers: { q1: { selected: ["Red"] } }, questionUndeliveredAt: at };
  await store.withChatMutation(archived, async () => {
    archived.metadata = { ...archived.metadata, archived: true, pendingAppToolApprovals: [...(archived.metadata.pendingAppToolApprovals as ChatAppToolApproval[]), late] };
    await store.saveConversation(archived);
  });
  await parts.questionMessages.forwardAnswer(conversationId, "late-answer");
  assert.ok((await h.desktopStorage.getConversation(conversationId))!.messages.some((message) => message.content === "Your answer did not reach @taylor: the chat was archived."));
});

test("an answer its call missed starts the member's turn under the chat's run lock, as every turn's start does", async (t) => {
  const conversationId = "cards-question-run-lock";
  const h = await linkedDesktop(t, chat(conversationId));
  const parts = chatParts(h.desktopChat);
  const store = parts.store as unknown as { withChatMutation(c: unknown, f: () => Promise<void>): Promise<void>; saveConversation(c: unknown): Promise<void> };
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const call = h.desktopChat.requestToolPermissionFromTool(toolPermissionActor(desk, conversation, "run-lock"), { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_l1" });
  const card = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_l1");
  parts.toolPermissions.resolveToolPermissionApproval(card.id, { approve: false, source: "abort", reason: "test" });
  await call;
  await until(() => approvalOf(h.desktopStorage, conversationId, card.id), (item) => Boolean(item?.questionDetachedAt));
  const current = (await h.desktopStorage.getConversation(conversationId))!;
  await store.withChatMutation(current, async () => {
    current.metadata = { ...current.metadata, pendingAppToolApprovals: (current.metadata.pendingAppToolApprovals as ChatAppToolApproval[])
      .map((item) => item.id === card.id ? { ...item, status: "approved" as const, questionDetachedAt: undefined, questionAnswers: { q1: { selected: ["Blue"] } }, questionUndeliveredAt: at } : item) };
    await store.saveConversation(current);
  });
  let release!: () => void;
  const held = parts.activeRuns.withChatRunLock(conversationId, () => new Promise<void>((resolve) => { release = resolve; }));
  const before = h.turns.length;
  const forwarded = parts.questionMessages.forwardAnswer(conversationId, card.id);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(h.turns.slice(before).length, 0, "waits for the run lock");
  assert.equal((await approvalOf(h.desktopStorage, conversationId, card.id))!.questionDetachedAt, undefined);
  release();
  await held;
  await forwarded;
  await until(async () => h.turns.slice(before).find((item) => item.participantId === desk.id), Boolean);
});

test("an answer recorded for a call that ended with the app goes as a message at the next start, once; one its call took is not sent again", async (t) => {
  const conversationId = "cards-question-quit";
  const h = await linkedDesktop(t, chat(conversationId));
  const parts = chatParts(h.desktopChat);
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const actor = toolPermissionActor(desk, conversation, "run-quit");

  // Taken by its call: the card no longer marks it as not taken.
  const taken = h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_q1" });
  const takenCard = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_q1");
  await h.phoneAnswers(conversationId, takenCard.id, { approve: true, questionAnswers: { q1: { selected: ["Red"] } } });
  assert.equal((await taken).behavior, "allow");
  await until(() => approvalOf(h.desktopStorage, conversationId, takenCard.id), (item) => item?.status === "approved" && !item.questionUndeliveredAt);

  // Recorded for its call, and the app quit before the call took it (the
  // call never hears it here) and before anything else was saved.
  const quit = new AbortController();
  t.after(() => quit.abort());
  const resolve = parts.toolPermissions.resolveToolPermissionApproval.bind(parts.toolPermissions);
  parts.toolPermissions.resolveToolPermissionApproval = () => undefined;
  const lost = h.desktopChat.requestToolPermissionFromTool(actor, { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_q2" }, quit.signal);
  const lostCard = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_q2");
  await h.phoneAnswers(conversationId, lostCard.id, { approve: true, questionAnswers: { q1: { selected: ["Blue"] } } });
  const recorded = (await until(() => approvalOf(h.desktopStorage, conversationId, lostCard.id), (item) => item?.status === "approved"))!;
  assert.equal(typeof recorded.questionUndeliveredAt, "string", "recorded with what its call has not taken, in one save");
  const onServer = await until(() => h.card(lostCard.id), (item) => item?.state === "settled");
  assert.ok(!JSON.stringify(onServer).includes("questionUndeliveredAt"), "this device's own mark, not other devices'");
  const before = h.turns.length;
  // Before a start, a call of this run may still take it: not sent on.
  await h.desktopChat.hydrateContextUsage((await h.desktopStorage.getConversation(conversationId))!);
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(h.turns.length, before);

  // The next start (with or without the server): her answer goes to the
  // member as a message, once, whichever reads the chat first.
  const restarted = chatService(h.desktopStorage, h.turns, "desktop");
  await restarted.resendUndeliveredAnswersAtStart();
  const turn = await until(async () => h.turns.slice(before).find((item) => item.participantId === desk.id), Boolean);
  const message = (await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === turn!.triggerId)!;
  assert.match(message.content, /\n  Blue/);
  assert.doesNotMatch(message.content, /Red/, "the answer its call took is not sent again");
  const sent = (await until(() => approvalOf(h.desktopStorage, conversationId, lostCard.id), (item) => Boolean(item?.questionDetachedAt)))!;
  assert.equal(sent.questionUndeliveredAt, undefined);
  await restarted.hydrateContextUsage((await h.desktopStorage.getConversation(conversationId))!);
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(h.turns.slice(before).length, 1, "sent once");
  assert.equal((await approvalOf(h.desktopStorage, conversationId, takenCard.id))!.questionDetachedAt, undefined);

  // The old call's end (the quit) finds it sent: nothing more.
  parts.toolPermissions.resolveToolPermissionApproval = resolve;
  quit.abort();
  assert.equal((await lost).behavior, "deny");
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(h.turns.slice(before).length, 1);
});

test("an answer whose call ended without it, and whose close failed to save, goes as a message at the next read of the chat", async (t) => {
  const conversationId = "cards-question-close-failed";
  const h = await linkedDesktop(t, chat(conversationId));
  const parts = chatParts(h.desktopChat);
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const ended = new AbortController();
  t.after(() => ended.abort());
  const resolve = parts.toolPermissions.resolveToolPermissionApproval.bind(parts.toolPermissions);
  parts.toolPermissions.resolveToolPermissionApproval = () => undefined;
  const call = h.desktopChat.requestToolPermissionFromTool(toolPermissionActor(desk, conversation, "run-close-failed"),
    { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_f1" }, ended.signal);
  const card = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_f1");
  await h.phoneAnswers(conversationId, card.id, { approve: true, questionAnswers: { q1: { selected: ["Red"] } } });
  await until(() => approvalOf(h.desktopStorage, conversationId, card.id), (item) => item?.status === "approved");
  parts.toolPermissions.resolveToolPermissionApproval = resolve;
  const save = parts.questionMessages.saveMissedAnswer.bind(parts.questionMessages);
  parts.questionMessages.saveMissedAnswer = async () => { throw new Error("disk full"); };
  const before = h.turns.length;
  ended.abort();
  assert.equal((await call).behavior, "deny");
  parts.questionMessages.saveMissedAnswer = save;
  assert.equal(typeof (await approvalOf(h.desktopStorage, conversationId, card.id))!.questionUndeliveredAt, "string", "still marked");
  // Never into a chat she deleted.
  parts.deletion.deletedConversationIds.add(conversationId);
  await parts.questionMessages.forwardAnswer(conversationId, card.id);
  assert.equal(h.turns.length, before);
  parts.deletion.deletedConversationIds.delete(conversationId);
  await h.desktopChat.hydrateContextUsage((await h.desktopStorage.getConversation(conversationId))!);
  const turn = await until(async () => h.turns.slice(before).find((item) => item.participantId === desk.id), Boolean);
  assert.match((await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === turn!.triggerId)!.content, /\n  Red/);
});

test("an answer given to Claude Code's call whose connection had closed goes as a message", async (t) => {
  const conversationId = "cards-question-connection-closed";
  const h = await linkedDesktop(t, chat(conversationId));
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const connection = new AbortController();
  const call = h.desktopChat.requestToolPermissionFromTool(toolPermissionActor(desk, conversation, "run-connection"),
    { tool_name: "AskUserQuestion", input: CLAUDE_INPUT, tool_use_id: "toolu_k1" }, connection.signal);
  const card = await pendingCard(h, conversationId, (item) => (item.request as { nativeOccurrenceId?: unknown }).nativeOccurrenceId === "toolu_k1");
  const before = h.turns.length;
  await h.phoneAnswers(conversationId, card.id, { approve: true, questionAnswers: { q1: { selected: ["Blue"] } } });
  assert.equal((await call).behavior, "allow");
  // Its connection closed before the reply was written: it reached nobody.
  connection.abort();
  const turn = await until(async () => h.turns.slice(before).find((item) => item.participantId === desk.id), Boolean);
  assert.match((await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === turn!.triggerId)!.content, /\n  Blue/);
  const sent = (await approvalOf(h.desktopStorage, conversationId, card.id))!;
  assert.equal(typeof sent.questionDetachedAt, "string");
  assert.equal(sent.questionUndeliveredAt, undefined);
});
