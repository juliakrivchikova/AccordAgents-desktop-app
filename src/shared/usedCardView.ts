import type { ChatAppToolApproval, ChatMessage, ChatToolPermissionRequest, ChatUserQuestionSet } from "./types";
import {
  APP_CHAT_ASK_USER_TOOL, APP_CHAT_REQUEST_COMPACTION_TOOL, APP_CONNECTOR_SIGN_IN_TOOL, APP_PARTICIPANTS_REQUEST_CHANGE_TOOL, APP_ROLES_REQUEST_CHANGE_TOOL,
  APP_SCRIPTS_REQUEST_CHANGE_TOOL, APP_TOOL_PERMISSION_TOOL
} from "./appMcpToolContracts/toolNames";
import { CLAUDE_PLAN_APPROVAL_TITLE, CLAUDE_PLAN_KEEP_PLANNING_ID, claudePlanApprovalOption, isClaudePlanApprovalRequest } from "./claudePlanApproval";
import { compactionCardEnding, selfCompactionRequestOf } from "./compactionCard";
import { connectorSignInEnding, isConnectorSignInRequest } from "./connectorSignIn";
import { MEMBER_CLI_CODEX_APPROVAL_TOOL, memberApprovalChoices } from "./memberApprovalChoices";
import { controlCardFromApproval, type MobileControlCard } from "./mobileControlCards";
import { taskBlockOf } from "./taskCards";
import { usedQuestions, type UsedCardView } from "./usedCards";
import { chatUserQuestionSet, userQuestionAnswerLine, userQuestionSummary } from "./userQuestions";
import { type AppText, appSentence } from "./i18n/appText";

/** The app's own cards that leave their line in the chat once used. */
const APP_CARD_TOOLS: ReadonlySet<string> = new Set([
  APP_ROLES_REQUEST_CHANGE_TOOL, APP_PARTICIPANTS_REQUEST_CHANGE_TOOL, APP_SCRIPTS_REQUEST_CHANGE_TOOL, APP_CONNECTOR_SIGN_IN_TOOL,
  APP_CHAT_REQUEST_COMPACTION_TOOL, MEMBER_CLI_CODEX_APPROVAL_TOOL, APP_CHAT_ASK_USER_TOOL
]);

/**
 * Whether a card no longer asking leaves its line in the chat, desktop and
 * phone alike. A member's CLI's card leaves one where that CLI's own history
 * keeps a record of the answer (the User via @main, 2026-12-13): Codex's
 * ("You approved codex to run …"), Grok's and Antigravity's lines kept as
 * before, Claude Code's plan approval ("Approved Claude's plan" / "Rejected
 * Claude's plan:"), a question card of any CLI; a Claude Code permission
 * leaves none (its tool step says it), unless the chat's main session
 * answered it: the User sees what it decided for her member. What a paper
 * asks has no card in the chat, waiting or answered (the User, issue #49):
 * the paper keeps the answers, and her message with them. A decision its
 * CLI never received always leaves its line: nothing else in the chat says so.
 */
export function usedApprovalInTimeline(approval: ChatAppToolApproval): boolean {
  if (approval.status === "pending" || taskBlockOf(approval)?.paper) return false;
  if (APP_CARD_TOOLS.has(approval.toolName)) return true;
  if (approval.toolName !== APP_TOOL_PERMISSION_TOOL) return false;
  return Boolean(approval.answeredBy || approval.decisionNotReceived) || chatUserQuestionSet(approval.request) !== undefined || isClaudePlanApprovalRequest(approval.request);
}

/** An approval card no longer asking, opened: what it asked, the answer it
 *  offered that was given, her words, who answered. `say` puts the answers
 *  the app words itself in a language; Codex's keep theirs. */
export function usedApprovalView(approval: ChatAppToolApproval, say: (text: AppText) => string = (text) => text): UsedCardView {
  const asked = controlCardFromApproval(approval.conversationId, { ...approval, status: "pending" });
  const by = answerer(approval);
  const base: UsedCardView = {
    ...(asked.summary ? { summary: asked.summary } : {}),
    ...(asked.details ? { details: asked.details.split("\n").filter(Boolean) } : {}),
    ...(by ? { by } : {}),
    at: approval.updatedAt,
    ...(approval.decisionNotReceived ? { notReceived: true as const } : {})
  };
  const question = chatUserQuestionSet(approval.request);
  if (question) {
    const answers = approval.status === "approved" ? approval.questionAnswers : undefined;
    return { ...base, ...(question.title ? { summary: question.title } : {}), questions: usedQuestions(question, answers) };
  }
  if (isClaudePlanApprovalRequest(approval.request)) {
    const planApproval = approval.request.planApproval;
    const decision = approval.planDecision;
    const feedback = decision?.optionId === CLAUDE_PLAN_KEEP_PLANNING_ID ? decision.feedback?.trim() : undefined;
    return {
      ...base,
      plan: {
        ...(planApproval.plan !== undefined && planApproval.withheld !== true ? { text: planApproval.plan } : {}),
        ...(planApproval.planCut ? { cut: true as const } : {}),
        ...(planApproval.planFilePath ? { path: planApproval.planFilePath } : {})
      },
      options: asked.options.map((option) => ({ id: option.id, label: say(appSentence(option.label)), ...(option.id === decision?.optionId ? { picked: true as const } : {}) })),
      words: feedback ? [{ label: "What to change", text: feedback }] : [],
      ...(decision?.attached ? { attached: decision.attached } : {}),
      ...(decision && (approval.status === "approved" || approval.status === "denied") ? { ended: "Answered" } : {})
    };
  }
  const toolPermission = toolPermissionRequest(approval);
  if (toolPermission) {
    const choices = memberApprovalChoices(approval) ?? [];
    const pickedId = approval.status === "approved" ? approval.approvalScope === "chat" ? "chat" : "once" : approval.status === "denied" ? "deny" : undefined;
    return {
      ...base,
      details: [...toolInputLines(toolPermission), ...(base.details ?? [])],
      options: choices.map((choice) => ({ id: choice.id, label: say(appSentence(choice.label)), ...(choice.id === pickedId ? { picked: true as const } : {}) }))
    };
  }
  if (approval.toolName === MEMBER_CLI_CODEX_APPROVAL_TOOL && asked.optionAnswers) {
    // The CLI's own choices: the one given is kept from 2026-12-13 on; an
    // older card says only whether it was allowed.
    const decisionId = approval.codexDecision?.id;
    return {
      ...base,
      options: asked.options.map((option) => ({
        id: option.id,
        label: option.label,
        ...(option.description ? { description: option.description } : {}),
        ...(decisionId && asked.optionAnswers?.[option.id]?.codexDecisionId === decisionId ? { picked: true as const } : {})
      }))
    };
  }
  if (selfCompactionRequestOf(approval) || asked.options.some((option) => option.id !== "allow" && option.id !== "deny")) {
    // Its own worded answers (a removal's, a sign-in's, a compaction's).
    const pickedId = approval.status === "approved" || approval.status === "auto-applied" ? "allow" : approval.status === "denied" ? "deny" : undefined;
    const keeps = asked.keeps ? [`${asked.keeps.label} ${asked.keeps.text}`] : [];
    return {
      ...base,
      ...(keeps.length ? { details: [...(base.details ?? []), ...keeps] } : {}),
      options: asked.options.map((option) => ({ id: option.id, label: say(appSentence(option.label)), ...(option.id === pickedId ? { picked: true as const } : {}) }))
    };
  }
  // The app's own cards (rights, roles, members, a scheduled task, a saved
  // key): what it asked; how it ended is the line's.
  return base;
}

/** Who answered a card: her, the main session, or nobody (it expired, or
 *  its turn or the app closed it). */
function answerer(approval: ChatAppToolApproval): "you" | "main" | undefined {
  if (approval.answeredBy) return "main";
  // A server that did not connect: the line says that, which nobody chose.
  if (approval.status === "approved" && approval.error && isConnectorSignInRequest(approval.request)) return undefined;
  if (approval.status === "approved" || approval.status === "denied") return "you";
  if (approval.status === "cancelled" && (approval.declinedByMessageId || approval.decisionNotReceived || !approval.error)) return "you";
  return undefined;
}

function toolPermissionRequest(approval: ChatAppToolApproval): ChatToolPermissionRequest | undefined {
  const request = approval.request as Partial<ChatToolPermissionRequest> | undefined;
  return approval.toolName === APP_TOOL_PERMISSION_TOOL && request?.kind === "toolPermission" && typeof request.toolName === "string"
    ? request as ChatToolPermissionRequest
    : undefined;
}

/** What a Claude Code permission asked about: the tool, then its command,
 *  path or address, as its prompt names them. */
function toolInputLines(request: ChatToolPermissionRequest): string[] {
  const input = request.toolInput && typeof request.toolInput === "object" && !Array.isArray(request.toolInput)
    ? request.toolInput as Record<string, unknown>
    : {};
  const facts = (["command", "file_path", "path", "notebook_path", "url", "pattern"] as const)
    .flatMap((key) => typeof input[key] === "string" && input[key] ? [String(input[key])] : []);
  return [`Tool: ${request.toolName}`, ...facts, ...(request.reason ? [request.reason] : [])];
}

/** How much of a plan an opened card on the phone shows: a page carries
 *  every used card of its messages, the phone keeps them, and a kept plan
 *  may be 64 KB. The whole plan is on the desktop and in its plan file. */
export const PHONE_USED_PLAN_CHARS = 2_000;
/** How much of what a card showed under it (a command, files) the phone's
 *  opened card carries, for the same reason. */
const PHONE_USED_DETAIL_LINES = 12;
const PHONE_USED_DETAIL_CHARS = 500;

/**
 * The phone's line for an approval card no longer asking, under the reply
 * of the turn that asked it (the desktop places it by its time, after that
 * reply), opened as the desktop's (usedApprovalView). Undefined when that
 * reply is not among the messages given (another page) or the card leaves
 * no line (usedApprovalInTimeline).
 */
export function usedApprovalCard(approval: ChatAppToolApproval, messages: readonly ChatMessage[]): MobileControlCard | undefined {
  if (!usedApprovalInTimeline(approval)) return undefined;
  const source = askingReply(approval, messages);
  if (!source) return undefined;
  const view = usedApprovalView(approval);
  const plan = view.plan?.text && view.plan.text.length > PHONE_USED_PLAN_CHARS
    ? { ...view.plan, text: view.plan.text.slice(0, PHONE_USED_PLAN_CHARS), cut: true as const }
    : view.plan;
  // Why a server is not connected: the desktop's opened card says it below.
  const failed = isConnectorSignInRequest(approval.request) && approval.status === "approved" ? approval.error : undefined;
  const details = (failed ? [...(view.details ?? []), failed] : view.details)?.slice(0, PHONE_USED_DETAIL_LINES)
    .map((detail) => detail.length > PHONE_USED_DETAIL_CHARS ? `${detail.slice(0, PHONE_USED_DETAIL_CHARS)}…` : detail);
  const line = usedApprovalLine(approval);
  const missed = approval.decisionNotReceived && approval.error ? approval.error.replace(/\.$/, "") : undefined;
  return {
    id: approval.id,
    kind: "permission",
    conversationId: approval.conversationId,
    title: line.preview,
    summary: "",
    ...(approval.requesterHandle ? { requesterLabel: `@${approval.requesterHandle}` } : {}),
    options: [],
    allowsCustomAnswer: false,
    allowsCancel: false,
    status: "answered",
    outcome: missed ? `${line.ended} · ${missed}` : line.ended,
    decidedAt: approval.updatedAt,
    createdAt: approval.createdAt,
    sourceMessageId: source.id,
    used: { ...view, ...(plan ? { plan } : {}), ...(details ? { details } : {}), ...(missed && !view.ended ? { ended: appSentence(line.ended) } : {}) },
    usedIcon: line.icon
  };
}

/** The reply of the turn that asked: by its run (of the parts one turn was
 *  split into, the newest begun when it was asked, as on the computer:
 *  replyCards.ts), else the asking member's last reply before it was asked,
 *  else the last reply before it. */
function askingReply(approval: ChatAppToolApproval, messages: readonly ChatMessage[]): ChatMessage | undefined {
  const runId = approval.resumeContext?.runId;
  const replies = messages.filter((message) => message.role === "participant");
  const parts = runId ? replies.filter((message) => message.metadata?.runId === runId && message.participantId === approval.requesterParticipantId)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt)) : [];
  const byRun = parts.filter((message) => message.createdAt <= approval.createdAt).at(-1) ?? parts[0];
  if (byRun) return byRun;
  const before = replies.filter((message) => message.createdAt <= approval.createdAt);
  return before.filter((message) => message.participantId === approval.requesterParticipantId).at(-1) ?? before.at(-1);
}

/** A question's or a proposal's line: what was asked, the answer and who
 *  gave it (the User, 2026-12-26), else how it closed without one. `error`:
 *  why the answer went no further, as it came. */
export function usedQuestionLine(approval: ChatAppToolApproval, set: ChatUserQuestionSet):
  { preview: string; ended: string; answer?: string; detail?: AppText; error?: string } {
  const preview = userQuestionSummary(set);
  if (approval.status === "approved") {
    // Recorded, but its call ended and it could not be sent on (the chat
    // archived, the member gone): the card says so, as the chat does.
    const undelivered = approval.questionDetachedAt ? approval.error : undefined;
    return {
      preview, ended: "Answered", answer: userQuestionAnswerLine(set, approval.questionAnswers),
      ...(undelivered ? { error: undelivered } : {})
    };
  }
  // She wrote to the member instead (the User, 2026-12-01).
  if (approval.declinedByMessageId) return { preview, ended: "Declined", detail: appSentence(`You wrote to @${approval.requesterHandle} instead.`) };
  if (approval.taskCardClosed) return { preview, ended: approval.taskCardClosed };
  // Her Cancel (or the main session's); a card its turn closed says why.
  if ((approval.status === "denied" || approval.status === "cancelled") && !approval.error) return { preview, ended: "Cancelled" };
  return { preview, ended: "Not answered", detail: approval.error ? appSentence(`Closed: ${approval.error}`) : "Closed without an answer." };
}

/** The used card's one line on the phone: what it was about and how it
 *  ended, in the desktop line's words where they are shared. */
export function usedApprovalLine(approval: ChatAppToolApproval): { preview: string; ended: string; icon: "question" | "plan" | "terminal" | "card" } {
  const byMain = approval.answeredBy ? " by the main session" : "";
  const question = chatUserQuestionSet(approval.request);
  if (question) {
    const { preview, ended, answer } = usedQuestionLine(approval, question);
    const outcome = answer !== undefined ? `${answer || ended} · ${approval.answeredBy ? "main session" : "you"}`
      : ended + (ended === "Not answered" ? "" : byMain);
    return { preview, ended: outcome, icon: "question" };
  }
  if (isClaudePlanApprovalRequest(approval.request)) {
    const picked = claudePlanApprovalOption(approval.request.planApproval, approval.planDecision?.optionId);
    const ended = picked && (approval.status === "approved" || approval.status === "denied") ? picked.label + byMain : "Closed";
    return { preview: CLAUDE_PLAN_APPROVAL_TITLE, ended, icon: "plan" };
  }
  const compaction = selfCompactionRequestOf(approval);
  if (compaction) return { preview: approval.summary, ended: compactionCardEnding(approval).ended + byMain, icon: "card" };
  const status = approval.status === "approved" ? "Approved" : approval.status === "auto-applied" ? "Applied" : approval.status === "denied" ? "Denied"
    : approval.status === "expired" ? "Expired" : "Cancelled";
  if (toolPermissionRequest(approval)) {
    const allowed = approval.status === "approved" ? approval.approvalScope === "chat" ? "Allowed for this chat" : "Allowed once" : status;
    return { preview: approval.summary, ended: allowed + byMain, icon: "terminal" };
  }
  if (approval.toolName === MEMBER_CLI_CODEX_APPROVAL_TOOL && (approval.request as { kind?: unknown }).kind === "codexApproval") {
    return { preview: approval.summary, ended: status + byMain, icon: "terminal" };
  }
  if (isConnectorSignInRequest(approval.request)) {
    return { preview: approval.request.connector, ended: connectorSignInEnding(approval, approval.request).ended + byMain, icon: "card" };
  }
  return { preview: approval.summary, ended: status + byMain, icon: "card" };
}
