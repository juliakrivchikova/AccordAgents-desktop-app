import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { memberApprovalChoices } from "../../shared/memberApprovalChoices";
import { controlCardFromHubCard } from "../../shared/mobileControlCards";
import type { ArtifactSummary, ChatAppToolApproval, ChatParticipant, ChatParticipantSession } from "../../shared/types";
import { signedPaperQuestion } from "./chat/approvals/signedPaperQuestion";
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

test("app_chat_ask_user about a signed paper: any member asks it, it holds no turn, and her message to the member leaves it open", async (t) => {
  const conversationId = "cards-keep-working";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [desk, CODEX] } as never));
  // No questions.ask: as for a CLI with a question tool of its own, which would hold its turn.
  const asked = await h.desktopChat.memberControlFromTool("ask", askActor(desk, conversationId, "run-1", []), { signedPaperChanges: true });
  assert.equal(asked.status, "asked", JSON.stringify(asked));
  assert.doesNotMatch(String(asked.next), /End your turn/);
  assert.match(String(asked.next), /at work by the paper already, go on with that work now[^]+does not ask you to begin/, "the app keeps work from stopping, and does not start it");
  const approval = await card(h, conversationId, String(asked.approvalId));
  assert.equal(controlCardFromHubCard((await h.card(approval.id))!)!.holdsTurn, undefined, "its member is not waiting for her");

  const again = await h.desktopChat.memberControlFromTool("ask", askActor(desk, conversationId, "run-1", []), { signedPaperChanges: true });
  assert.equal(again.status, "rejected", "one such card at a time");
  const other = await h.desktopChat.memberControlFromTool("ask", askActor(desk, conversationId, "run-1", []), { ...QUESTIONS, signedPaperChanges: true });
  assert.equal(other.status, "invalid_request", "no question of another kind goes this way");

  const { approvalDecisions, questionMessages } = chatParts(h.desktopChat);
  const running = (await h.desktopStorage.getConversation(conversationId))!;
  assert.equal(approvalDecisions.markPendingAppToolApprovalsForRunTerminal(running, "run-1", "Stopped by user."), false, "the end of its turn is not the card's");
  assert.equal(await questionMessages.declineForMessage(conversationId, desk, "her-message", "run-2"), 0);
  assert.equal((await approvalOf(h.desktopStorage, conversationId, approval.id))?.status, "pending");
  assert.deepEqual(memberApprovalChoices(approval), [], "only she answers it");
  assert.equal((await chatsWorkWaitingForUser({ sqlite: storageParts(h.desktopStorage).sqlite }, [conversationId])).size, 0);
});

const paper = (id: string, name: string, signedAt?: string, more: Partial<ArtifactSummary> = {}): ArtifactSummary => ({
  id, name, owner: "codex", contributors: [], approval: { state: "approved", requiredSigners: [], signedCurrent: [] },
  paper: { status: "signed", signable: true, ...(signedAt ? { signedByUser: { version: 1, versionEventId: `${id}-v1`, at: signedAt } } : {}) }, ...more
}) as ArtifactSummary;

test("the card about a signed paper names it: the one its member gave, else the last signed of those it writes or signs", async (t) => {
  const papers = [
    paper("plan", "Release [1.2] *plan*", "2027-01-01T10:00:00.000Z"), paper("report", "Report", "2027-01-01T12:00:00.000Z"),
    paper("old", "Old plan", "2027-01-01T13:00:00.000Z", { archivedAt: "2027-01-01T14:00:00.000Z" }), paper("other", "Somebody's", "2027-01-01T15:00:00.000Z", { owner: "drew" }), paper("draft", "Unsigned")
  ];
  const named = (artifactId?: string, member = "codex", of = papers) => signedPaperQuestion({ signedPaperChanges: true, ...(artifactId ? { artifactId } : {}) }, of, member).questions[0]!.paper?.artifactId;
  assert.deepEqual([named("plan"), named("release [1.2] *plan* "), named("old"), named("other")], ["plan", "plan", "old", "other"], "the one given, by its id or its name");
  assert.deepEqual([named(), named(undefined, "drew"), named("draft", "codex", [papers[4]!])], ["report", "other", undefined]);
  assert.throws(() => named("draft"), /has not signed "draft"\. She signed: .*"Report" \(artifactId report\)/);
  assert.throws(() => named(undefined, "nora"), /^Error: Pass artifactId, .*work by\. She signed: /);

  const conversationId = "cards-signed-paper";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [desk, CODEX] } as never));
  // She signed it on her phone a moment ago: this copy has the paper, and the signature once it is read again.
  let held = [paper("plan", papers[0]!.name), papers[1]!];
  chatParts(h.desktopChat).paperFiles.papers = { list: async () => ({ ok: true, value: held }), refresh: async (_chat: string, id: string) => { if (id === "plan") held = papers; } } as never;
  const asked = await h.desktopChat.memberControlFromTool("ask", askActor(CODEX, conversationId, "run-1", []), { signedPaperChanges: true, artifactId: "plan" });
  const approval = await card(h, conversationId, String(asked.approvalId));
  assert.match(approval.summary, /^You signed Release \[1\.2\] \*plan\*\. If it has to change while I work, which/);
  assert.deepEqual(controlCardFromHubCard((await h.card(approval.id))!)!.questions![0]!.paper, { artifactId: "plan", name: "Release [1.2] *plan*" }, "the phone links it");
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
