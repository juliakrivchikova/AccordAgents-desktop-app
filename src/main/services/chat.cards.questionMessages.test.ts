import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { memberApprovalChoices } from "../../shared/memberApprovalChoices";
import { controlCardFromHubCard } from "../../shared/mobileControlCards";
import { EVERY_CHANGE, NO_CHANGES, ONLY_LOCKED_CHANGES, signedPaperAsks } from "../../shared/signedPaperWords";
import type { ChatAppToolApproval, ChatParticipant, ChatParticipantSession, ChatUserQuestionSet } from "../../shared/types";
import { chatParts } from "./chat/test/chatParts";
import { approvalOf, at, chat, desk, linkedDesktop, until } from "./chat/test/cardFixtures";
import { toolPermissionActor } from "./chat/test/permissionFixtures";
import { chatsWorkWaitingForUser } from "./storage/conversations/chatsWaitingForUser";
import { storageParts } from "./storage/test/storageParts";

/**
 * Questions answered as the member's next message (the User, 2026-12-01):
 * the app's own question tool for a member whose CLI has none here
 * (app_chat_ask_user), and Antigravity's ask_question, after which agy ends
 * its turn. And her message to a member whose question waits: the question
 * is declined, as its CLI's Esc, and her message goes to the member.
 */

const member = (id: string, handle: string, kind: ChatParticipant["kind"]): ChatParticipant => ({
  id, handle, kind, roleConfigId: "software-engineer", permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
});
const CODEX = member("33333333-3333-4333-8333-333333333333", "codex", "codex-cli");
const AGY = member("55555555-5555-4555-8555-555555555555", "agy", "gemini-cli");

const QUESTIONS = {
  title: "Before I start",
  questions: [
    { question: "Which database?", header: "Database", options: [{ label: "SQLite", description: "A file" }, { label: "Postgres" }] },
    { question: "Anything else?", header: "Notes" }
  ]
};

const askActor = (participant: ChatParticipant, conversationId: string, runId: string, capabilities: string[] = ["questions.ask"]) => ({
  conversationId, participantId: participant.id, roleConfigId: participant.roleConfigId, roleConfigVersion: 0, capabilities,
  runId, triggerMessageId: `${conversationId}-start`
}) as never;

async function card(h: Awaited<ReturnType<typeof linkedDesktop>>, conversationId: string, approvalId: string): Promise<ChatAppToolApproval> {
  const approval = (await until(() => approvalOf(h.desktopStorage, conversationId, approvalId), Boolean))!;
  await until(() => h.card(approvalId), (item) => item?.state === "pending");
  return approval;
}

test("app_chat_ask_user: the card returns at once, her answers go to the member as its next message and run its turn; Cancel sends nothing", async (t) => {
  const conversationId = "cards-ask-user";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [desk, CODEX] } as never));

  const refused = await h.desktopChat.memberControlFromTool("ask", askActor(CODEX, conversationId, "run-1", []), QUESTIONS);
  assert.equal(refused.status, "rejected", "only a member whose CLI has no question tool here");
  const bad = await h.desktopChat.memberControlFromTool("ask", askActor(CODEX, conversationId, "run-1"), { questions: [] });
  assert.equal(bad.status, "invalid_request");

  const asked = await h.desktopChat.memberControlFromTool("ask", askActor(CODEX, conversationId, "run-1"), QUESTIONS);
  assert.equal(asked.status, "asked", JSON.stringify(asked));
  assert.match(String(asked.next), /End your turn now: her answers come as your next message/);
  const approval = await card(h, conversationId, String(asked.approvalId));
  assert.equal(approval.toolName, "app_chat_ask_user");
  assert.deepEqual(approval.request, {
    kind: "userQuestion", via: "app",
    userQuestion: {
      title: "Before I start",
      questions: [
        { id: "q1", header: "Database", question: "Which database?", options: [{ label: "SQLite", description: "A file" }, { label: "Postgres" }], multiSelect: false, allowsOther: true },
        { id: "q2", header: "Notes", question: "Anything else?", options: [], multiSelect: false, allowsOther: true }
      ]
    }
  });
  // The phone gets the questions; the member waits for her.
  const shown = controlCardFromHubCard((await h.card(approval.id))!)!;
  assert.deepEqual(shown.questions?.map((question) => question.id), ["q1", "q2"]);
  assert.equal(shown.holdsTurn, true, "its member waits for her");

  const before = h.turns.length;
  await h.phoneAnswers(conversationId, approval.id, { approve: true, questionAnswers: { q1: { selected: ["Postgres"], note: "version 16" }, q2: { selected: [], other: "Use migrations." } } });
  const answered = await until(() => approvalOf(h.desktopStorage, conversationId, approval.id), (item) => item?.status === "approved");
  assert.deepEqual(answered!.questionAnswers, { q1: { selected: ["Postgres"], note: "version 16" }, q2: { selected: [], other: "Use migrations." } });
  const turn = await until(async () => h.turns.slice(before).find((item) => item.participantId === CODEX.id), Boolean);
  const message = (await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === turn!.triggerId)!;
  assert.equal(message.role, "user");
  assert.equal(message.metadata?.hiddenFromTimeline, true, "the card shows her answers");
  assert.equal(message.content, [
    "User answered your questions:",
    "- Which database?",
    "  Postgres (note: version 16)",
    "- Anything else?",
    "  \"Use migrations.\""
  ].join("\n"));

  // Cancel: closed, nothing sent, no turn.
  const second = await h.desktopChat.memberControlFromTool("ask", askActor(CODEX, conversationId, "run-2"), QUESTIONS);
  const secondCard = await card(h, conversationId, String(second.approvalId));
  const turnsBefore = h.turns.length;
  await h.phoneAnswers(conversationId, secondCard.id, { approve: false });
  await until(() => approvalOf(h.desktopStorage, conversationId, secondCard.id), (item) => item?.status === "denied");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(h.turns.length, turnsBefore, "a Cancel runs no turn");
});

/** The card the app wrote itself before the question stood in the paper (2027-01-02). */
const OF_BEFORE: ChatUserQuestionSet = {
  questions: [{
    id: "q1", question: signedPaperAsks("Plan"), paper: { artifactId: "plan", name: "Plan" }, multiSelect: false, allowsOther: true,
    options: [{ label: `${ONLY_LOCKED_CHANGES} (Recommended)` }, { label: EVERY_CHANGE }, { label: NO_CHANGES }]
  }],
  keepsWorking: true
};

test("a card about a signed paper from before stays open beside her messages and takes her answer; no new one is raised", async (t) => {
  const conversationId = "cards-keep-working";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [desk, CODEX] } as never));
  const old = await h.desktopChat.memberControlFromTool("ask", askActor(CODEX, conversationId, "run-1"), { signedPaperChanges: true, artifactId: "plan" });
  assert.equal(old.status, "rejected");
  assert.match(String(old.error), /a question of the paper itself, `later-changes`/);

  const { approvalDecisions, questionMessages } = chatParts(h.desktopChat);
  const raise = async (set: ChatUserQuestionSet) => {
    const conversation = (await h.desktopStorage.getConversation(conversationId))!;
    const { id } = (await (questionMessages as unknown as { raise(...args: unknown[]): Promise<ChatAppToolApproval> }).raise(conversation, CODEX.id, set, "app", { runId: "run-1", triggerMessageId: `${conversationId}-start` }));
    return card(h, conversationId, id);
  };
  const approval = await raise(OF_BEFORE);
  const shown = controlCardFromHubCard((await h.card(approval.id))!)!;
  assert.deepEqual([shown.holdsTurn, shown.questions![0]!.paper], [undefined, { artifactId: "plan", name: "Plan" }], "its member is not waiting for her, and the phone links the paper");
  const running = (await h.desktopStorage.getConversation(conversationId))!;
  assert.equal(approvalDecisions.markPendingAppToolApprovalsForRunTerminal(running, "run-1", "Stopped by user."), false, "the end of its turn is not the card's");
  assert.equal(await questionMessages.declineForMessage(conversationId, CODEX, "her-message", "run-2"), 0);
  assert.equal((await approvalOf(h.desktopStorage, conversationId, approval.id))?.status, "pending");
  assert.deepEqual(memberApprovalChoices(approval), [], "only she answers it");
  assert.equal((await chatsWorkWaitingForUser({ sqlite: storageParts(h.desktopStorage).sqlite }, [conversationId])).size, 0);

  const before = h.turns.length;
  await h.phoneAnswers(conversationId, approval.id, { approve: true, questionAnswers: { q1: { selected: [EVERY_CHANGE] } } });
  const turn = await until(async () => h.turns.slice(before).find((item) => item.participantId === CODEX.id), Boolean);
  const message = (await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === turn!.triggerId)!;
  assert.match(message.content, /has answered: "Every change"\.[^]+Do that step only after she has signed/);
});

test("Antigravity's own ask_question at the end of its turn is the same card; her answer is its next message", async (t) => {
  const conversationId = "cards-agy-question";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [desk, AGY] } as never));
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  chatParts(h.desktopChat).questionMessages.afterTurn(conversation, AGY.id, {
    askedUserQuestion: { toolCallId: "call_1", userQuestion: { questions: [{ id: "q1", question: "Which color do you prefer?", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false, allowsOther: true }] } }
  }, "run-agy", `${conversationId}-start`);
  const approval = await until(async () => ((await h.desktopStorage.getConversation(conversationId))?.metadata.pendingAppToolApprovals as ChatAppToolApproval[] | undefined)
    ?.find((item) => item.requesterParticipantId === AGY.id), Boolean);
  assert.deepEqual((approval!.request as { via?: string; toolCallId?: string }), { kind: "userQuestion", via: "antigravity", toolCallId: "call_1",
    userQuestion: { questions: [{ id: "q1", question: "Which color do you prefer?", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false, allowsOther: true }] } });
  await until(() => h.card(approval!.id), (item) => item?.state === "pending");
  const before = h.turns.length;
  await h.phoneAnswers(conversationId, approval!.id, { approve: true, questionAnswers: { q1: { selected: ["Blue"] } } });
  const turn = await until(async () => h.turns.slice(before).find((item) => item.participantId === AGY.id), Boolean);
  const message = (await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === turn!.triggerId)!;
  assert.equal(message.content, "User answered your questions:\n- Which color do you prefer?\n  Blue");
});

test("her message to a member whose question waits declines it: a next-message card closes, Claude Code's waiting call is told as by its Esc, her message runs", async (t) => {
  const conversationId = "cards-question-declined";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [desk, CODEX] } as never));

  // A question answered as the next message: closed by her message.
  const asked = await h.desktopChat.memberControlFromTool("ask", askActor(CODEX, conversationId, "run-1"), QUESTIONS);
  const pending = await card(h, conversationId, String(asked.approvalId));
  const before = h.turns.length;
  await h.desktopChat.sendMessage({ conversationId, content: "@codex never mind, use SQLite" } as never);
  const closed = await until(() => approvalOf(h.desktopStorage, conversationId, pending.id), (item) => item?.status === "denied");
  assert.equal(typeof closed!.declinedByMessageId, "string", "declined because she wrote");
  const turn = await until(async () => h.turns.slice(before).find((item) => item.participantId === CODEX.id), Boolean);
  const trigger = (await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === turn!.triggerId)!;
  assert.equal(trigger.id, closed!.declinedByMessageId, "her message is the member's next message");
  const settled = await until(() => h.card(pending.id), (item) => item?.state === "settled");
  assert.ok(settled, "the card is closed on every device");

  // Claude Code's AskUserQuestion its turn waits on: declined as its Esc.
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const call = h.desktopChat.requestToolPermissionFromTool(toolPermissionActor(desk, conversation, "run-claude"), {
    tool_name: "AskUserQuestion", input: { questions: [{ question: "Which color?", header: "Color", options: [{ label: "Blue", description: "" }, { label: "Red", description: "" }], multiSelect: false }] },
    tool_use_id: "toolu_d1"
  });
  const claudeCard = (await until(async () => ((await h.desktopStorage.getConversation(conversationId))?.metadata.pendingAppToolApprovals as ChatAppToolApproval[] | undefined)
    ?.find((item) => item.status === "pending" && (item.request as { toolName?: string }).toolName === "AskUserQuestion"), Boolean))!;
  await until(() => h.card(claudeCard.id), (item) => item?.state === "pending");
  await h.desktopChat.sendMessage({ conversationId, content: "@taylor skip the color, just start" } as never);
  assert.deepEqual(await call, {
    behavior: "deny",
    message: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."
  });
  const declined = await until(() => approvalOf(h.desktopStorage, conversationId, claudeCard.id), (item) => item?.status === "denied");
  assert.equal(typeof declined!.declinedByMessageId, "string");
  assert.ok((await h.desktopStorage.getConversation(conversationId))!.messages.some((message) => message.content === "Declined @taylor's question: User wrote to it instead."));
});

test("a Codex question its turn waits on, declined by her message, does not stop its turn: Codex hears no answers", async (t) => {
  const conversationId = "cards-codex-declined";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [desk, CODEX] } as never));
  const parts = chatParts(h.desktopChat);
  parts.codexApprovals.setCodexApprovalWaitMsForTests(10_000);
  const cancelled: string[] = [];
  const cancelRun = parts.runCancel.cancelRun.bind(parts.runCancel);
  parts.runCancel.cancelRun = (runId: string, reason?: string) => { cancelled.push(runId); return cancelRun(runId, reason); };
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const session = {
    participantId: CODEX.id, sessionId: "codex-session", roleConfigId: "software-engineer", roleConfigVersion: 1, roleLabel: "Software engineer",
    roleInstructions: "", roleAppToolCapabilities: [], participantKind: "codex-cli", participantAgentMode: "default", participantPermissions: CODEX.permissions, updatedAt: at
  } as ChatParticipantSession;
  const answer = parts.codexApprovals.requestCodexApprovalFromCli(conversation, CODEX, session, "run-codex", `${conversationId}-start`, {
    id: 7, method: "item/tool/requestUserInput", signal: new AbortController().signal, responseDelivered: Promise.resolve({ turnActive: true }),
    params: { threadId: "t", turnId: "u", itemId: "i", isBlocking: true, questions: [{ id: "db", header: "DB", question: "Which database?", options: [{ label: "SQLite", description: "" }], isOther: true }] }
  } as never);
  void answer.catch(() => undefined);
  const codexCard = (await until(async () => ((await h.desktopStorage.getConversation(conversationId))?.metadata.pendingAppToolApprovals as ChatAppToolApproval[] | undefined)
    ?.find((item) => item.status === "pending" && (item.request as { requestId?: unknown }).requestId === 7), Boolean))!;
  await until(() => h.card(codexCard.id), (item) => item?.state === "pending");
  await h.desktopChat.sendMessage({ conversationId, content: "@codex use Postgres instead" } as never);
  assert.deepEqual(await answer, { answers: {} });
  await until(() => approvalOf(h.desktopStorage, conversationId, codexCard.id), (item) => item?.status === "cancelled");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(!cancelled.includes("run-codex"), "her message goes into its turn: nothing is stopped");
});

test("a Codex question whose turn stops stays open; her answer goes to the member as a message", async (t) => {
  const conversationId = "cards-codex-detached";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [desk, CODEX] } as never));
  const parts = chatParts(h.desktopChat);
  parts.codexApprovals.setCodexApprovalWaitMsForTests(10_000);
  const conversation = (await h.desktopStorage.getConversation(conversationId))!;
  const session = {
    participantId: CODEX.id, sessionId: "codex-session", roleConfigId: "software-engineer", roleConfigVersion: 1, roleLabel: "Software engineer",
    roleInstructions: "", roleAppToolCapabilities: [], participantKind: "codex-cli", participantAgentMode: "default", participantPermissions: CODEX.permissions, updatedAt: at
  } as ChatParticipantSession;
  const turnStop = new AbortController();
  const answer = parts.codexApprovals.requestCodexApprovalFromCli(conversation, CODEX, session, "run-codex-stop", `${conversationId}-start`, {
    id: 9, method: "item/tool/requestUserInput", signal: turnStop.signal, responseDelivered: Promise.resolve({ turnActive: true }),
    params: { threadId: "t", turnId: "u", itemId: "i", isBlocking: true, questions: [{ id: "db", header: "DB", question: "Which database?", options: [{ label: "SQLite", description: "" }, { label: "Postgres", description: "" }], isOther: false }] }
  } as never);
  void answer.catch(() => undefined);
  const card = (await until(async () => ((await h.desktopStorage.getConversation(conversationId))?.metadata.pendingAppToolApprovals as ChatAppToolApproval[] | undefined)
    ?.find((item) => item.status === "pending" && (item.request as { requestId?: unknown }).requestId === 9), Boolean))!;
  turnStop.abort(new Error("Stopped by user."));
  await assert.rejects(answer, /Stopped by user/);
  const open = await until(() => approvalOf(h.desktopStorage, conversationId, card.id), (item) => Boolean(item?.questionDetachedAt));
  assert.equal(open!.status, "pending", "the question stays open when its turn is gone");
  const before = h.turns.length;
  await until(() => h.card(card.id), (item) => item?.state === "pending");
  await h.phoneAnswers(conversationId, card.id, { approve: true, questionAnswers: { db: { selected: ["Postgres"] } } });
  const turn = await until(async () => h.turns.slice(before).find((item) => item.participantId === CODEX.id), Boolean);
  const message = (await h.desktopStorage.getConversation(conversationId))!.messages.find((item) => item.id === turn!.triggerId)!;
  assert.equal(message.content, "User answered your questions:\n- Which database?\n  Postgres");
  assert.equal((await approvalOf(h.desktopStorage, conversationId, card.id))?.status, "approved");
});
