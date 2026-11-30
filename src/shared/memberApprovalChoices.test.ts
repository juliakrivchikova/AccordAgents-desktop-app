import assert from "node:assert/strict";
import test from "node:test";
import { APP_PERMISSIONS_REQUEST_CHANGE_TOOL, APP_TOOL_PERMISSION_TOOL } from "./appMcpToolContracts";
import { CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID, CODEX_GUARDIAN_DENIED_APPROVAL_METHOD, GROK_PERMISSION_APPROVAL_METHOD, GROK_PLAN_APPROVAL_METHOD } from "./codexApproval";
import {
  isMemberCliApproval, MEMBER_CLI_CODEX_APPROVAL_TOOL, memberApprovalAnswer, memberApprovalChoices, memberApprovalDeclineChoice
} from "./memberApprovalChoices";

const claude = (request: Record<string, unknown>) => ({ toolName: APP_TOOL_PERMISSION_TOOL, request: { kind: "toolPermission", ...request } }) as never;
const codex = (method: string, options: Array<{ id: string; label: string; outcome: "approve" | "deny" | "cancel" }>) =>
  ({ toolName: MEMBER_CLI_CODEX_APPROVAL_TOOL, request: { kind: "codexApproval", method, requestId: 1, action: "command", options } }) as never;

test("a Claude Code permission card offers what its card offers: for this chat only where it can be remembered, never in auto mode", () => {
  assert.deepEqual(memberApprovalChoices(claude({ toolName: "Bash" }))!.map((choice) => choice.id), ["once", "deny"], "a command without a prefix to remember");
  const scoped = memberApprovalChoices(claude({ toolName: "Bash", chatScope: { kind: "commands", prefixes: ["git status"] } }))!;
  assert.deepEqual(scoped.map((choice) => [choice.id, choice.label]), [
    ["once", "Yes, allow once"], ["chat", "Yes, and don't ask again for git status commands in this chat"], ["deny", "No, tell it what to do differently"]
  ]);
  assert.deepEqual(memberApprovalChoices(claude({ toolName: "WebSearch" }))!.map((choice) => choice.id), ["once", "chat", "deny"]);
  assert.deepEqual(memberApprovalChoices(claude({ toolName: "WebSearch", agentMode: "auto" }))!.map((choice) => choice.id), ["once", "deny"]);
  assert.deepEqual(memberApprovalAnswer(scoped[1]!), { approve: true, scope: "chat" });
  assert.equal(memberApprovalDeclineChoice(claude({ toolName: "Bash" }))?.id, "deny");
});

test("Claude Code's plan approval offers its own rows; No, keep planning takes words and is what a request delivered now answers", () => {
  const plan = claude({ toolName: "ExitPlanMode", planApproval: { plan: "Do it", autoModeAvailable: false } });
  const choices = memberApprovalChoices(plan)!;
  assert.deepEqual(choices.map((choice) => choice.id), ["yes-accept-edits-keep-context", "yes-default-keep-context", "no"]);
  assert.deepEqual(memberApprovalAnswer(choices[2]!, " Use the other API "), { approve: false, planDecision: { optionId: "no", feedback: "Use the other API" } });
  assert.deepEqual(memberApprovalAnswer(choices[0]!, "ignored"), { approve: true, planDecision: { optionId: "yes-accept-edits-keep-context" } });
  assert.equal(memberApprovalDeclineChoice(plan)?.id, "no");
});

test("Codex's and Grok's cards offer their own options; a request delivered now answers Codex's Cancel and Grok's own No", () => {
  const command = codex("item/commandExecution/requestApproval", [
    { id: "accept", label: "Allow once", outcome: "approve" }, { id: "decline", label: "Deny", outcome: "deny" }, { id: "cancel", label: "Cancel", outcome: "cancel" }
  ]);
  assert.deepEqual(memberApprovalChoices(command)!.map((choice) => [choice.id, choice.approve]), [["accept", true], ["decline", false], ["cancel", false]]);
  assert.deepEqual(memberApprovalAnswer(memberApprovalChoices(command)![0]!), { approve: true, codexDecisionId: "accept" });
  assert.equal(memberApprovalDeclineChoice(command)?.id, "cancel", "Cancel ends Codex's turn, as Esc in its prompt");
  const grok = codex(GROK_PERMISSION_APPROVAL_METHOD, [
    { id: "allow-session", label: "Yes, allow edits in src for this session", outcome: "approve" }, { id: "allow", label: "Yes", outcome: "approve" },
    { id: "reject", label: "No, and tell Grok what to do differently", outcome: "deny" }
  ]);
  assert.equal(memberApprovalDeclineChoice(grok)?.label, "No, and tell Grok what to do differently");
  const grokPlan = codex(GROK_PLAN_APPROVAL_METHOD, [
    { id: "approve", label: "Approve", outcome: "approve" }, { id: "request_changes", label: "Request changes", outcome: "deny" }, { id: "abandon", label: "Quit", outcome: "cancel" }
  ]);
  assert.equal(memberApprovalDeclineChoice(grokPlan)?.id, "request_changes", "back to planning, not out of plan mode");
  const guardian = codex(CODEX_GUARDIAN_DENIED_APPROVAL_METHOD, [{ id: "retry", label: "Retry", outcome: "approve" }]);
  assert.deepEqual(memberApprovalChoices(guardian)!.map((choice) => choice.id), ["retry", CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID], "the card's own Cancel");
  assert.equal(memberApprovalDeclineChoice(guardian)?.id, CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID, "a request delivered now cancels the retry");
});

test("the app's own cards are not a member's CLI approval: the main session does not answer them", () => {
  const grant = { toolName: APP_PERMISSIONS_REQUEST_CHANGE_TOOL, request: { kind: "portable", permissions: ["webAccess"] } } as never;
  assert.equal(isMemberCliApproval(grant), false);
  assert.equal(memberApprovalChoices(grant), undefined);
  assert.equal(isMemberCliApproval(claude({ toolName: "Bash" })), true);
});
