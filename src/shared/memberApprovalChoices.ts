import { APP_CHAT_ASK_USER_TOOL, APP_TOOL_PERMISSION_TOOL } from "./appMcpToolContracts/toolNames";
import { CLAUDE_PLAN_KEEP_PLANNING_ID, claudePlanApprovalOptions, isClaudePlanApprovalRequest } from "./claudePlanApproval";
import { CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID, GROK_PLAN_APPROVAL_METHOD, isCodexGuardianDeniedApprovalMethod } from "./codexApproval";
import { paperAsked, taskBlockOf } from "./taskCards";
import { chatToolPermissionIsScoped, chatToolPermissionScopeOptionLabel } from "./toolPermissionScope";
import type {
  ChatAppToolApproval, ChatAppToolApprovalScope, ChatClaudePlanDecision, ChatCodexApprovalRequest, ChatToolPermissionRequest, ChatUserQuestionAnswers
} from "./types";
import { chatUserQuestionSet, keepsWorking } from "./userQuestions";

/**
 * The approval cards a member's CLI raises while it works (Claude Code's
 * permission prompt and plan approval, Codex's and Grok's approvals), and the
 * choices each offers, as its card offers them to the User: the chat's main
 * session answers them with the same choices (app_chat_answer_approval; the
 * User, 2026-11-30). Cards the app itself raises (a member's rights, the
 * roster, a scheduled task, a sign-in) are not among them.
 */

/** The tool name the app files Codex's and Grok's approvals under. */
export const MEMBER_CLI_CODEX_APPROVAL_TOOL = "codex_auto_review_approval";

/** One choice of a member's approval card, and the answer it gives. */
export interface MemberApprovalChoice {
  id: string;
  label: string;
  detail?: string;
  approve: boolean;
  scope?: ChatAppToolApprovalScope;
  codexDecisionId?: string;
  /** Claude Code's plan approval: the row it answers with. */
  planOptionId?: string;
  /** The choice takes words of what to do instead ("No, keep planning"). */
  takesFeedback?: boolean;
  /** "No, and tell it what to do differently": what a request delivered now
   *  answers the card with. */
  declinesForInstead?: boolean;
  /** A question card's answer: it takes her answers to its questions. */
  takesAnswers?: boolean;
}

/** A question card's two choices: answer its questions, or Cancel (the
 *  CLI's Esc), which a request delivered now answers it with. */
const QUESTION_CHOICES: MemberApprovalChoice[] = [
  { id: "answer", label: "Answer the questions", approve: true, takesAnswers: true },
  { id: "cancel", label: "Cancel", approve: false, declinesForInstead: true }
];

export function isMemberCliApproval(approval: Pick<ChatAppToolApproval, "toolName" | "request">): boolean {
  if (approval.toolName === APP_TOOL_PERMISSION_TOOL) return isToolPermission(approval.request);
  // A member's questions through the app's own question tool, or agy's.
  if (approval.toolName === APP_CHAT_ASK_USER_TOOL) return chatUserQuestionSet(approval.request) !== undefined;
  return approval.toolName === MEMBER_CLI_CODEX_APPROVAL_TOOL && isCodexApproval(approval.request);
}

/** Such a card that its member waits on: the main session may answer it. */
export const holdsItsMember = (approval: Pick<ChatAppToolApproval, "toolName" | "request">): boolean => isMemberCliApproval(approval) && !keepsWorking(approval);

/** The choices a member's approval card offers, in its order; undefined for
 *  a card that is not a member's CLI approval. */
export function memberApprovalChoices(approval: Pick<ChatAppToolApproval, "toolName" | "request">): MemberApprovalChoice[] | undefined {
  // A card that blocks a task has no Cancel: it stays until it is answered; a paper's question only the User answers.
  const block = taskBlockOf(approval);
  if (block) return paperAsked(block) ? [] : QUESTION_CHOICES.slice(0, 1);
  if (isMemberCliApproval(approval) && chatUserQuestionSet(approval.request)) return keepsWorking(approval) ? [] : QUESTION_CHOICES;
  if (approval.toolName === MEMBER_CLI_CODEX_APPROVAL_TOOL && isCodexApproval(approval.request)) {
    const request = approval.request;
    const choices: MemberApprovalChoice[] = request.options.map((option) => ({
      id: option.id,
      label: option.label,
      ...(option.detail ? { detail: option.detail } : {}),
      approve: option.outcome === "approve",
      codexDecisionId: option.id
    }));
    // A retry of an action Codex's Auto Review denied: the card's Cancel.
    if (isCodexGuardianDeniedApprovalMethod(request.method)) {
      choices.push({ id: CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID, label: "Cancel", approve: false, codexDecisionId: CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID });
    }
    return markDecline(choices, request);
  }
  if (approval.toolName !== APP_TOOL_PERMISSION_TOOL || !isToolPermission(approval.request)) return undefined;
  if (isClaudePlanApprovalRequest(approval.request)) {
    return claudePlanApprovalOptions(approval.request.planApproval).map((option) => ({
      id: option.id,
      label: option.label,
      approve: Boolean(option.mode),
      planOptionId: option.id,
      ...(option.placeholder ? { takesFeedback: true } : {}),
      ...(option.id === CLAUDE_PLAN_KEEP_PLANNING_ID ? { declinesForInstead: true } : {})
    }));
  }
  const request = approval.request;
  const chatLabel = request.chatScope
    ? chatToolPermissionScopeOptionLabel(request.chatScope)
    : `Yes, allow it to use ${request.toolName} in this chat`;
  return [
    { id: "once", label: "Yes, allow once", approve: true, scope: "once" },
    ...(allowsChatScope(request) ? [{ id: "chat", label: chatLabel, approve: true, scope: "chat" as const }] : []),
    { id: "deny", label: "No, tell it what to do differently", approve: false, declinesForInstead: true }
  ];
}

/** The choice a request delivered now answers a card with: the CLI's "No,
 *  and tell it what to do differently" (Codex's Cancel ends the turn, so the
 *  request is taken at once; for an MCP tool it ends only the call, and the
 *  request joins the turn that goes on; Grok's own "No, and tell Grok what to
 *  do differently"; Claude Code's No, keep planning). */
export function memberApprovalDeclineChoice(approval: Pick<ChatAppToolApproval, "toolName" | "request">): MemberApprovalChoice | undefined {
  return memberApprovalChoices(approval)?.find((choice) => choice.declinesForInstead);
}

/** The answer a choice gives, as a card's answer carries it. */
export function memberApprovalAnswer(choice: MemberApprovalChoice, feedback?: string, answers?: ChatUserQuestionAnswers): {
  approve: boolean; scope?: ChatAppToolApprovalScope; codexDecisionId?: string; planDecision?: ChatClaudePlanDecision; questionAnswers?: ChatUserQuestionAnswers;
} {
  const words = choice.takesFeedback ? feedback?.trim() : undefined;
  return {
    approve: choice.approve,
    ...(choice.scope ? { scope: choice.scope } : {}),
    ...(choice.codexDecisionId ? { codexDecisionId: choice.codexDecisionId } : {}),
    ...(choice.planOptionId ? { planDecision: { optionId: choice.planOptionId, ...(words ? { feedback: words } : {}) } } : {}),
    ...(choice.takesAnswers && answers ? { questionAnswers: answers } : {})
  };
}

/** The deny the CLI offers as "tell it what to do differently": Codex's
 *  Cancel (Esc in its approval prompt), otherwise the first deny (Grok's own
 *  words name it). */
function markDecline(choices: MemberApprovalChoice[], request: ChatCodexApprovalRequest): MemberApprovalChoice[] {
  const cancel = request.options.find((option) => option.outcome === "cancel");
  const deny = request.options.find((option) => option.outcome === "deny");
  // Grok's plan: Request changes sends it back to planning, as Claude Code's
  // No, keep planning does; its Quit leaves plan mode altogether. A retry of
  // what Codex's Auto Review denied: the card's own Cancel.
  const pick = isCodexGuardianDeniedApprovalMethod(request.method)
    ? CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID
    : (request.method === GROK_PLAN_APPROVAL_METHOD ? deny ?? cancel : cancel ?? deny)?.id;
  return choices.map((choice) => choice.id === pick ? { ...choice, declinesForInstead: true } : choice);
}

function allowsChatScope(request: ChatToolPermissionRequest): boolean {
  return request.agentMode !== "auto" && (!chatToolPermissionIsScoped(request.toolName) || Boolean(request.chatScope));
}

function isToolPermission(request: unknown): request is ChatToolPermissionRequest {
  const candidate = request as Partial<ChatToolPermissionRequest> | undefined;
  return Boolean(candidate) && typeof candidate === "object" && candidate!.kind === "toolPermission" && typeof candidate!.toolName === "string";
}

function isCodexApproval(request: unknown): request is ChatCodexApprovalRequest {
  const candidate = request as Partial<ChatCodexApprovalRequest> | undefined;
  return Boolean(candidate) && typeof candidate === "object" && candidate!.kind === "codexApproval" && Array.isArray(candidate!.options);
}
