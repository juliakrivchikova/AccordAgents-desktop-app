import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID } from "../../shared/codexApproval";
import { buildChatParticipantActivitySnapshot } from "../../shared/chatParticipantActivity";
import { memberApprovalChoices } from "../../shared/memberApprovalChoices";
import { controlCardFromHubCard } from "../../shared/mobileControlCards";
import type { ChatAppToolApproval, ChatParticipant, ChatParticipantSession } from "../../shared/types";
import { chatParts } from "./chat/test/chatParts";
import { codexApprovalSummary } from "./chat/approvals/approvalRecords";
import { approvalWakeText } from "./chat/approvals/mainApprovals";
import { approvalOf, at, chat, linkedDesktop, until } from "./chat/test/cardFixtures";
import { codexApprovalCancellationResult, prepareCodexApproval } from "./codexApprovals";

/**
 * A member's CLI approval (Codex's, Grok's, Antigravity's) answered from the
 * phone: the card its desktop raises on the User's server, read the way the
 * server shows it to the phone, and answered with the choice the phone sends
 * for a tap, reaches the CLI exactly as the same choice on the desktop's card
 * does. The CLIs are played by the test, in the shapes they send.
 */

const member = (id: string, handle: string, kind: ChatParticipant["kind"]): ChatParticipant => ({
  id, handle, kind, roleConfigId: "software-engineer", permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
});
const CODEX = member("33333333-3333-4333-8333-333333333333", "codex", "codex-cli");
const GROK = member("44444444-4444-4444-8444-444444444444", "grok", "grok-cli");
const AGY = member("55555555-5555-4555-8555-555555555555", "agy", "gemini-cli");

interface Ask { participant: ChatParticipant; method: string; params: Record<string, unknown> }

const ASKS: Ask[] = [
  { participant: CODEX, method: "item/commandExecution/requestApproval", params: {
    threadId: "codex-thread", turnId: "turn-1", itemId: "item-1", startedAtMs: 1, environmentId: null, command: "git push origin main", cwd: "/tmp/scratch",
    availableDecisions: ["accept", { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["git", "push"] } }, "acceptForSession", "decline", "cancel"]
  } },
  { participant: CODEX, method: "mcpServer/elicitation/request", params: {
    threadId: "codex-thread", turnId: "turn-1", serverName: "docs", mode: "form", message: "Allow the docs MCP server to run tool \"create_note\"?",
    requestedSchema: { type: "object", properties: {} },
    _meta: { codex_approval_kind: "mcp_tool_call", persist: ["session", "always"], tool_name: "create_note", tool_params: { title: "Plan", id: 7 } }
  } },
  // A retry of what Codex's Auto Review denied: its card adds Cancel.
  { participant: CODEX, method: "item/autoApprovalReview/denied", params: {
    threadId: "codex-thread", turnId: "turn-1", startedAtMs: 100, completedAtMs: 200, reviewId: "review-1", targetItemId: "item-1", decisionSource: "agent",
    review: { status: "denied", riskLevel: "high", userAuthorization: "low", rationale: "Not authorized" },
    action: { type: "command", source: "unifiedExec", command: "git push origin main", cwd: "/tmp/scratch" }
  } },
  { participant: GROK, method: "grok/session/request_permission", params: {
    sessionId: "s", toolCall: { toolCallId: "c1", kind: "execute", title: "Execute `npm test`", rawInput: { command: "npm test" } },
    options: [
      { optionId: "allow-always", name: "always allow", kind: "allow_always" },
      { optionId: "allow-once", name: "allow once", kind: "allow_once" },
      { optionId: "reject-once", name: "reject once", kind: "reject_once" }
    ]
  } },
  { participant: GROK, method: "grok/exit_plan_mode", params: { sessionId: "s", toolCallId: "c2", planContent: "# Plan\n1. Write hello.txt" } },
  { participant: AGY, method: "antigravity/session/request_permission", params: {
    sessionId: "s",
    toolCall: { sessionUpdate: "tool_call", toolCallId: "call_1", status: "pending", name: "run_command", kind: "execute", title: "ls -la",
      rawInput: { CommandLine: "ls -la", Cwd: "/w", toolSummary: "List directory contents" } },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }]
  } }
];

function session(participant: ChatParticipant): ChatParticipantSession {
  return {
    participantId: participant.id, sessionId: `${participant.handle}-session`, roleConfigId: "software-engineer", roleConfigVersion: 1,
    roleLabel: "Software engineer", roleInstructions: "", roleAppToolCapabilities: [], participantKind: participant.kind,
    participantAgentMode: "default", participantPermissions: participant.permissions, updatedAt: at
  } as ChatParticipantSession;
}

/** What the CLI gets for a choice from the desktop's card. */
function desktopResponse(ask: Ask, id: number, choiceId: string): unknown {
  return choiceId === CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID
    ? codexApprovalCancellationResult(ask.method as never)
    : prepareCodexApproval({ id, method: ask.method, params: ask.params } as never).responseByOptionId.get(choiceId);
}

test("each choice of a desktop member's Codex, Grok or Antigravity approval answered from the phone reaches the CLI as the desktop card's would", async (t) => {
  const conversationId = "cards-cli";
  const h = await linkedDesktop(t, chat(conversationId, { participants: [CODEX, GROK, AGY] } as never));
  // An answer the desktop refuses leaves the CLI waiting: it gets its timeout
  // refusal in seconds, not the 30 minutes the User has.
  chatParts(h.desktopChat).codexApprovals.setCodexApprovalWaitMsForTests(10_000);
  let id = 100;
  let answered = 0;
  for (const ask of ASKS) {
    const sample = prepareCodexApproval({ id: 1, method: ask.method, params: ask.params } as never).request;
    const choiceIds = memberApprovalChoices({ toolName: "codex_auto_review_approval", request: sample })!.map((choice) => choice.id);
    for (const choiceId of choiceIds) {
      const requestId = id += 1;
      const what = `${ask.method} ${choiceId}`;
      const conversation = (await h.desktopStorage.getConversation(conversationId))!;
      const decision = chatParts(h.desktopChat).codexApprovals.requestCodexApprovalFromCli(conversation, ask.participant, session(ask.participant), `run-${requestId}`,
        `${conversationId}-start`, { id: requestId, method: ask.method, params: ask.params, signal: new AbortController().signal,
          responseDelivered: Promise.resolve({ turnActive: true }) } as never);
      void decision.catch(() => undefined);
      const approval = (await until(async () => ((await h.desktopStorage.getConversation(conversationId))?.metadata.pendingAppToolApprovals as ChatAppToolApproval[] | undefined)
        ?.find((item) => (item.request as { requestId?: unknown } | undefined)?.requestId === requestId), Boolean))!;
      const card = await until(() => h.card(approval.id), (item) => item?.state === "pending");
      // The card the server shows the phone: the CLI's own choices.
      const shown = controlCardFromHubCard(card!)!;
      assert.deepEqual(shown.options.map((option) => option.label), memberApprovalChoices(approval)!.map((choice) => choice.label), `${what}: the CLI's choices`);
      const tapped = shown.options.find((option) => option.id === choiceId)!;
      // The phone sends what the card says the tapped choice answers.
      const sent = await h.phoneAnswers(conversationId, approval.id, { ...shown.optionAnswers![tapped.id] });
      assert.equal(sent.result.status, "accepted", what);
      assert.deepEqual(await decision, desktopResponse(ask, requestId, choiceId), `${what}: the CLI gets the desktop card's answer`);
      const settled = await until(() => h.card(approval.id), (item) => item?.state === "settled");
      assert.equal((settled!.outcome as { result?: string }).result, "applied", what);
      const outcome = choiceId === CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID ? "cancel" : (approval.request as { options: Array<{ id: string; outcome: string }> }).options
        .find((option) => option.id === choiceId)!.outcome;
      assert.equal((await approvalOf(h.desktopStorage, conversationId, approval.id))?.status,
        outcome === "approve" ? "approved" : outcome === "cancel" ? "cancelled" : "denied", `${what}: recorded on the desktop`);
      answered += 1;
    }
  }
  assert.equal(answered, 5 + 4 + 3 + 3 + 3 + 2, "every choice of every card");
});

test("a CLI's choice answered on the phone reads as that choice while its device applies it", () => {
  const request = prepareCodexApproval({ id: 1, method: ASKS[0].method, params: ASKS[0].params } as never).request;
  const approval = {
    id: "codex-card", conversationId: "c", requesterParticipantId: CODEX.id, requesterHandle: "codex", requesterRoleConfigId: "software-engineer",
    toolName: "codex_auto_review_approval", capability: "permissions.request", status: "pending", request, summary: "Codex wants to run: git push origin main",
    createdAt: at, updatedAt: at
  } as ChatAppToolApproval;
  const raised = { cardId: "codex-card", conversationId: "c", cardKind: "permission" as const, raisedBy: "desktop", raisedAt: at, card: { approval } };
  const pending = controlCardFromHubCard({ ...raised, state: "pending" })!;
  assert.equal(pending.title, "@codex needs approval before Codex can continue", "worded as the desktop's card");
  assert.equal(pending.summary, "Codex wants to run: git push origin main");
  // What the desktop card lists under it, the command already said above.
  assert.equal(pending.details, "Working directory: /tmp/scratch");
  // An MCP tool's call: what it is called with, the tool and its server said in the line above.
  const mcpRequest = prepareCodexApproval({ id: 3, method: ASKS[1].method, params: ASKS[1].params } as never).request;
  const mcpApproval = { ...approval, request: mcpRequest, summary: codexApprovalSummary(mcpRequest) };
  const mcp = controlCardFromHubCard({ ...raised, state: "pending", card: { approval: mcpApproval } })!;
  assert.deepEqual([mcp.summary, mcp.details, mcp.command], ["Codex wants to run the MCP tool create_note of docs.", "id: 7\ntitle: Plan", undefined]);
  assert.match(approvalWakeText(mcpApproval, memberApprovalChoices(mcpApproval)!), /the MCP tool create_note of docs\.\nIts arguments:\nid: 7\ntitle: Plan\nChoices /, "the main session decides knowing them");
  const asked = { ...chat("mcp-activity", { participants: [CODEX] } as never), id: "c" };
  asked.metadata.pendingAppToolApprovals = [mcpApproval];
  assert.equal(buildChatParticipantActivitySnapshot(asked, at).participants[0].activeWork[0].approvalDependency?.arguments, "id: 7\ntitle: Plan");
  // Grok's plan is read before it is approved, as on the desktop.
  const planRequest = prepareCodexApproval({ id: 2, method: ASKS[4].method, params: ASKS[4].params } as never).request;
  const plan = controlCardFromHubCard({ ...raised, state: "pending", card: { approval: { ...approval, request: planRequest, summary: "Grok has a plan ready for your review." } } })!;
  assert.equal(plan.title, "@codex needs approval before Grok can continue");
  assert.equal(plan.details, "# Plan\n1. Write hello.txt");
  // What the choice allows beyond this once, as the desktop's card says it.
  assert.equal(pending.options.find((option) => option.description)?.description, "Command policy: git push");
  const sessionChoice = pending.options.find((option) => pending.optionAnswers?.[option.id]?.codexDecisionId === "acceptForSession")!;
  const answered = controlCardFromHubCard({ ...raised, state: "answered", answer: { ...pending.optionAnswers![sessionChoice.id] }, answeredAt: at })!;
  assert.equal(answered.outcome, `${sessionChoice.label}. Waiting for it to be applied.`);
  assert.deepEqual([answered.optionAnswers, answered.details], [undefined, undefined], "nothing left to answer");
});
