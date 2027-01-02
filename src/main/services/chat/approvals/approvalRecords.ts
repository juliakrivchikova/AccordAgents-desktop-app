import { isClaudePlanApprovalRequest } from "../../../../shared/claudePlanApproval";
import { CLAUDE_PLAN_KEPT_CHARS } from "../../../../shared/usedCards";
import { chatUserQuestionSet, userQuestionSummary } from "../../../../shared/userQuestions";
import { createHash, randomUUID } from "node:crypto";
import { isHubTurnRunId } from "../../../../shared/hubOps";
import type {
  ChatAppToolApproval, ChatAppToolApprovalPolicy, ChatAppToolApprovalRequest, ChatAppToolCapability, ChatCodexApprovalRequest,
  ChatParticipant, ChatParticipantChangeRequest, ChatParticipantRemovalRequest, ChatParticipantRequestApprovalRequest,
  ChatParticipantRequestInput, ChatPermissionChangeRequest, ChatPermissionRequestToolResult, ChatRoleChangeRequest,
  ChatRoleParticipantChangeRequest, ChatRosterChangeRequest, ChatSelfCompactionRequest, ChatShellPermissionRule,
  ChatToolPermissionRequest, Conversation
} from "../../../../shared/types";
import { CODEX_APPROVAL_TOOL_NAME } from "../../codexApprovals";
import {
  CODEX_MCP_REQUEST_METHOD, CODEX_USER_INPUT_METHOD, acpApprovalCli, isCodexGuardianDeniedApprovalMethod, isCodexGuardianTimedOutApprovalMethod
} from "../../../../shared/codexApproval";
import {
  APP_CHAT_REQUEST_PARTICIPANTS_TOOL, APP_CHAT_REQUEST_COMPACTION_TOOL, APP_CONNECTOR_SIGN_IN_TOOL,
  APP_PERMISSIONS_REQUEST_CHANGE_TOOL, APP_PARTICIPANTS_REQUEST_CHANGE_TOOL, APP_ROLES_REQUEST_CHANGE_TOOL,
  APP_ROSTER_REQUEST_CHANGE_TOOL, APP_TOOL_PERMISSION_TOOL, APP_SCRIPTS_REQUEST_CHANGE_TOOL, APP_ENVIRONMENT_SAVE_TOOL
} from "../../appMcp";
import { APP_CHAT_ASK_USER_TOOL } from "../../../../shared/appMcpToolContracts";
import { chatToolPermissionScopesEqual, normalizeChatToolPermissionScope } from "../../../../shared/toolPermissionScope";
import { isChatScriptChangeRequest, type ChatScriptChangeRequest } from "../../../../shared/scripts";
import { isConnectorSignInRequest, type McpServerStatus } from "../../../../shared/connectorSignIn";
import { isChatEnvironmentSaveRequest } from "../../../../shared/environmentSave";
import { CHAT_GITHUB_APP_PERMISSION_MAX_LENGTH, CHAT_GITHUB_APP_PERMISSION_PATTERN, CHAT_GITHUB_APP_REPOSITORY_PATTERN } from "./constants";
import { withoutFencedCode } from "../../../../shared/codeFence";
import type { ChatAppMcpActor } from "../types";
import { liveRunPositions } from "../turns/liveRunPositions";
import { createChatMessage } from "../store/messages";
import type { ChatStore } from "../store/chatStore";
import { laterThan } from "../members/removalRules";

/** The run a permission approval resumes its member in. It is a turn of its
 *  own on the User's server: the turn that asked for the permission has ended
 *  there, and a claim of it again is answered "finished", so nothing would
 *  run. Named after the approval, the resume is one turn however often the
 *  approval is read again. Its run here has the same name as its turn on the
 *  server, so every device (the computer stopping a cloud member's turn, the
 *  phone, the member's own device) names it the same way. */
export function permissionApprovalResumeRunId(approvalId: string): string {
  const named = `turn-permission-resume-${approvalId}`;
  return isHubTurnRunId(named)
    ? named
    : `turn-permission-resume-${createHash("sha256").update(approvalId).digest("hex").slice(0, 32)}`;
}

/** Reconnects the server in the member's process, as the CLI's /mcp does
 *  after a sign-in, and says what the CLI reports then. */
export async function reconnectConnectorForMember(
  control: (request: Record<string, unknown>) => Promise<Record<string, unknown> | undefined>,
  serverNow: (name: string) => Promise<McpServerStatus | undefined>,
  connector: string
): Promise<Record<string, unknown>> {
  try {
    const reconnected = await control({ subtype: "mcp_reconnect", serverName: connector });
    if (!reconnected) {
      return { status: "unavailable", connector, message: "This member's Claude Code process ended before the server could be reconnected." };
    }
    const server = await serverNow(connector);
    if (server?.status === "connected") {
      return { status: "connected", connector, message: "Connected. Its tools are available now, in this same reply (find them with ToolSearch)." };
    }
    return {
      status: server?.status ?? "not_found",
      connector,
      message: `The User finished, but Claude Code still reports ${server?.status ?? "no such server"} for ${connector}.`
    };
  } catch (error) {
    return { status: "error", connector, message: `Claude Code could not reconnect ${connector}: ${(error instanceof Error ? error.message : String(error))}` };
  }
}

export function isGuardianDeniedApproval(approval: ChatAppToolApproval): boolean {
  return isCodexApprovalRequest(approval.request) &&
    isCodexGuardianDeniedApprovalMethod(approval.request.method);
}

export function codexApprovalSummary(request: ChatCodexApprovalRequest): string {
  if (request.userQuestion) return userQuestionSummary(request.userQuestion);
  const acpCli = acpApprovalCli(request.method);
  if (acpCli) {
    if (request.action === "plan") return `${acpCli} has a plan ready for your review.`;
    return request.title ? `${acpCli} wants to: ${request.title.replace(/`/g, "")}` : `${acpCli} asks for permission.`;
  }
  if (isCodexGuardianDeniedApprovalMethod(request.method)) {
    return request.command
      ? `Codex Auto Review denied: ${request.command}`
      : request.networkTarget
        ? `Codex Auto Review denied network access to ${request.networkTarget}.`
        : request.mcpToolName
          ? `Codex Auto Review denied the MCP tool ${request.mcpToolName}.`
          : "Codex Auto Review denied a protected action.";
  }
  if (request.action === "command") {
    return request.command ? `Codex wants to run: ${request.command}` : "Codex wants to run a protected command.";
  }
  if (request.action === "permissions") {
    return "Codex is requesting additional filesystem or network permissions.";
  }
  if (request.action === "mcpToolCall") {
    return `Codex wants to run ${request.mcpToolName ? `the MCP tool ${request.mcpToolName}` : "an MCP tool"}${request.mcpServer ? ` of ${request.mcpServer}` : ""}.`;
  }
  const count = request.fileChanges?.length ?? 0;
  return count > 0
    ? `Codex wants to apply ${count} protected file ${count === 1 ? "change" : "changes"}.`
    : "Codex wants to apply protected file changes.";
}

export function confirmationRequestWasAsked(content: string): boolean {
  const searchable = withoutFencedCode(content);
  return [
    /\bdo\s+you\s+agree\b/i,
    /\bagree\??\s*$/i,
    /\b(?:can|could|please|pls|kindly|would\s+you)\s+(?:confirm|approve|acknowledge|validate)\b/i,
    /\bconfirm\??\s*$/i,
    /\bconfirm\s+(?:this|that|it|whether|if)\b/i,
    /\bconfirm\s+or\s+(?:correct|add|object)\b/i,
    /\b(?:any|no)\s+objections?\b/i,
    /\breview\b[^.!?\n]{0,80}\b(?:objections?|corrections?|blockers?)\b/i,
    /\bare\s+you\s+(?:ok|okay|aligned|good)\s+with\b/i,
    /\bdoes\s+this\s+(?:look|seem)\s+(?:right|correct|good)\b/i,
    /\bis\s+this\s+(?:right|correct|ok|okay)\b/i,
    /\b(?:sign\s*off|lgtm)\b/i
  ].some((pattern) => pattern.test(searchable));
}

export function isTerminalAppToolApprovalStatus(status: string): boolean {
  return status === "approved" || status === "denied" || status === "cancelled" || status === "expired" || status === "auto-applied";
}

export function permissionRequestIdFromRaw(rawRequest: unknown): string | undefined {
  if (!rawRequest || typeof rawRequest !== "object" || Array.isArray(rawRequest)) {
    return undefined;
  }
  const requestId = (rawRequest as Record<string, unknown>).requestId;
  return typeof requestId === "string" ? requestId.trim() || undefined : undefined;
}

export function permissionRequestStatusForTool(
  conversation: Conversation,
  requester: ChatParticipant,
  requestId: string,
  actor: ChatAppMcpActor
): ChatPermissionRequestToolResult {
  const approval = chatAppToolApprovals(conversation).find((item) =>
    item.id === requestId &&
    item.requesterParticipantId === requester.id &&
    item.toolName === APP_PERMISSIONS_REQUEST_CHANGE_TOOL &&
    isPermissionChangeRequest(item.request) &&
    (!actor.runId || isPermissionRequestOfRun(item, actor.runId))
  );
  if (!approval) {
    return {
      ok: false,
      status: "not_found",
      requestId,
      error: "Permission request was not found for this member run."
    };
  }
  return permissionRequestStatusResult(approval);
}

export function permissionRequestStatusResult(approval: ChatAppToolApproval): ChatPermissionRequestToolResult {
  const status: ChatPermissionRequestToolResult["status"] =
    approval.status === "pending"
      ? "pending_user_approval"
      : approval.status === "approved"
        ? "approved"
        : approval.status === "denied"
          ? "denied"
          : "already_granted";
  return {
    ok: true,
    status,
    requestId: approval.id,
    approvalId: approval.id,
    summary: approval.summary,
    request: isPermissionChangeRequest(approval.request) ? approval.request : undefined,
    approvalScope: approval.approvalScope,
    updatedAt: approval.updatedAt,
    ...(approval.error ? { error: approval.error } : {})
  };
}

/** A member's permission request belongs to the run that asked for it and
 *  to the run its approval resumed the member in: there the member may ask
 *  for it again, or for its status, and gets the answer it already has. */
export function isPermissionRequestOfRun(approval: ChatAppToolApproval, runId: string): boolean {
  return approval.resumeContext?.runId === runId || permissionApprovalResumeRunId(approval.id) === runId;
}

export function hasPendingPermissionApprovalForResume(conversation: Conversation, approval: ChatAppToolApproval): boolean {
  const triggerMessageId = approval.resumeContext?.triggerMessageId;
  if (!triggerMessageId) {
    return false;
  }
  return chatAppToolApprovals(conversation).some((item) =>
    item.id !== approval.id &&
    item.status === "pending" &&
    item.toolName === APP_PERMISSIONS_REQUEST_CHANGE_TOOL &&
    item.requesterParticipantId === approval.requesterParticipantId &&
    item.resumeContext?.triggerMessageId === triggerMessageId
  );
}

export function hasPendingPermissionApprovalForParticipantTurn(
  conversation: Conversation,
  participant: ChatParticipant,
  triggerMessageId: string,
  participantRequestBatchId?: string
): boolean {
  return chatAppToolApprovals(conversation).some((approval) =>
    approval.status === "pending" &&
    approval.toolName === APP_PERMISSIONS_REQUEST_CHANGE_TOOL &&
    approval.requesterParticipantId === participant.id &&
    approval.resumeContext?.triggerMessageId === triggerMessageId &&
    (!participantRequestBatchId || approval.resumeContext?.participantRequestBatchId === participantRequestBatchId)
  );
}

export function newAppToolApproval(
  conversation: Conversation,
  requester: ChatParticipant,
  toolName: string,
  capability: ChatAppToolCapability,
  request: ChatAppToolApprovalRequest,
  summary: string,
  status: ChatAppToolApproval["status"]
): ChatAppToolApproval {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    conversationId: conversation.id,
    requesterParticipantId: requester.id,
    requesterHandle: requester.handle,
    requesterRoleConfigId: requester.roleConfigId,
    toolName,
    capability,
    status,
    request,
    summary,
    createdAt: now,
    updatedAt: now
  };
}

/** A member's CLI never got the decision given on its card (a question's
 *  answer goes as a message instead): the card keeps the decision and says
 *  so, on every device and after a restart. `receivedSince`: it got it after
 *  all, before this was saved. */
export async function saveDecisionNotReceived(
  store: Pick<ChatStore, "saveChatChange">, conversation: Conversation, approvalId: string, cli: string, receivedSince?: () => boolean
): Promise<void> {
  await store.saveChatChange(conversation, () => {
    const approval = chatAppToolApprovals(conversation).find((item) => item.id === approvalId);
    if (!approval || approval.status === "pending" || receivedSince?.()) return;
    upsertAppToolApproval(conversation, {
      ...approval, decisionNotReceived: true, error: `${cli} did not receive this decision.`, updatedAt: laterThan(approval.updatedAt)
    });
  });
}

/** A card put up for User on a member's request, the chat told so; the
 *  tool's answer while it waits. */
export async function raisePendingCard(
  store: Pick<ChatStore, "saveChatChange">, conversation: Conversation, requester: ChatParticipant, toolName: string, request: ChatAppToolApprovalRequest, summary: string, what: string
): Promise<{ ok: true; status: "pending_user_approval"; approvalId: string; summary: string }> {
  const approval = newAppToolApproval(conversation, requester, toolName, "participants.manage", request, summary, "pending");
  await store.saveChatChange(conversation, () => {
    upsertAppToolApproval(conversation, approval);
    conversation.messages.push(createChatMessage("system", `${what} approval needed from @${requester.handle}: ${summary}.`, undefined, { threadId: "system" }));
  });
  return { ok: true, status: "pending_user_approval", approvalId: approval.id, summary };
}

export function upsertAppToolApproval(conversation: Conversation, approval: ChatAppToolApproval): void {
  const approvals = chatAppToolApprovals(conversation);
  const existing = approvals.find((item) => item.id === approval.id);
  if (!existing) stampLiveRunPosition(approval);
  // Where it was asked stays with the card through every change of it.
  const next = existing?.afterContentLength !== undefined && approval.afterContentLength === undefined
    ? { ...approval, afterContentLength: existing.afterContentLength, afterActivitySequence: existing.afterActivitySequence }
    : approval;
  conversation.metadata = {
    ...conversation.metadata,
    pendingAppToolApprovals: existing
      ? approvals.map((item) => (item.id === approval.id ? next : item))
      : [...approvals, next]
  };
}

/** A card a running turn asks notes how far the turn's words and steps had
 *  come (on the card the caller holds too), so it stands after the words
 *  written before it, inside the turn (shared/replyCards.ts). */
function stampLiveRunPosition(approval: ChatAppToolApproval): void {
  const runId = approval.resumeContext?.runId;
  if (!runId || approval.afterContentLength !== undefined) return;
  const position = liveRunPositions.get(runId)?.();
  if (!position) return;
  approval.afterContentLength = position.contentLength;
  approval.afterActivitySequence = position.activitySequence;
}

function appToolApprovalPolicyMatches(
  policy: ChatAppToolApprovalPolicy,
  participant: ChatParticipant,
  toolName: string,
  capability: ChatAppToolCapability,
  targetParticipantId?: string,
  targetToolName?: string
): boolean {
  return policy.participantId === participant.id &&
    policy.roleConfigId === participant.roleConfigId &&
    policy.toolName === toolName &&
    policy.capability === capability &&
    (targetParticipantId ? policy.targetParticipantId === targetParticipantId : !policy.targetParticipantId) &&
    (targetToolName ? policy.targetToolName === targetToolName : !policy.targetToolName) &&
    policy.scope === "chat";
}

export function matchingAppToolApprovalPolicy(
  conversation: Conversation,
  participant: ChatParticipant,
  toolName: string,
  capability: ChatAppToolCapability,
  targetParticipantId?: string,
  targetToolName?: string
): ChatAppToolApprovalPolicy | undefined {
  return chatAppToolApprovalPolicies(conversation).find((policy) =>
    appToolApprovalPolicyMatches(policy, participant, toolName, capability, targetParticipantId, targetToolName)
  );
}

export function upsertAppToolApprovalPolicy(conversation: Conversation, policy: ChatAppToolApprovalPolicy): void {
  const policies = chatAppToolApprovalPolicies(conversation);
  const existing = policies.find((item) =>
    appToolApprovalPolicyMatches(
      item,
      { id: policy.participantId, roleConfigId: policy.roleConfigId } as ChatParticipant,
      policy.toolName,
      policy.capability,
      policy.targetParticipantId,
      policy.targetToolName
    ) &&
    chatToolPermissionScopesEqual(item.targetToolScope, policy.targetToolScope) &&
    item.scope === policy.scope
  );
  conversation.metadata = {
    ...conversation.metadata,
    appToolApprovalPolicies: existing
      ? policies.map((item) => (item.id === existing.id ? { ...item, updatedAt: policy.updatedAt } : item))
      : [...policies, policy]
  };
}

export function chatAppToolApprovals(conversation: Pick<Conversation, "metadata">): ChatAppToolApproval[] {
  const value = conversation.metadata.pendingAppToolApprovals;
  return Array.isArray(value) ? value.filter((item): item is ChatAppToolApproval => isChatAppToolApproval(item)) : [];
}

export function chatAppToolApprovalPolicies(conversation: Conversation): ChatAppToolApprovalPolicy[] {
  const value = conversation.metadata.appToolApprovalPolicies;
  return Array.isArray(value)
    ? value.filter((item): item is ChatAppToolApprovalPolicy => isChatAppToolApprovalPolicy(item))
    : [];
}

export function isChatAppToolApproval(item: unknown): item is ChatAppToolApproval {
  const approval = item as Partial<ChatAppToolApproval>;
  const isRosterApproval =
    approval.toolName === APP_ROSTER_REQUEST_CHANGE_TOOL &&
    approval.capability === "participants.manage" &&
    isRosterChangeRequest(approval.request);
  const isRoleApproval =
    approval.toolName === APP_ROLES_REQUEST_CHANGE_TOOL &&
    approval.capability === "participants.manage" &&
    isRoleChangeRequest(approval.request);
  const isParticipantChangeApproval =
    approval.toolName === APP_PARTICIPANTS_REQUEST_CHANGE_TOOL &&
    approval.capability === "participants.manage" &&
    (
      isParticipantChangeRequest(approval.request) ||
      isRoleParticipantChangeRequest(approval.request) ||
      isParticipantRemovalRequest(approval.request)
    );
  const isPermissionApproval =
    approval.toolName === APP_PERMISSIONS_REQUEST_CHANGE_TOOL &&
    approval.capability === "permissions.request" &&
    isPermissionChangeRequest(approval.request);
  const isToolPermissionApproval =
    approval.toolName === APP_TOOL_PERMISSION_TOOL &&
    approval.capability === "permissions.request" &&
    isToolPermissionRequest(approval.request);
  const isParticipantRequestApproval =
    approval.toolName === APP_CHAT_REQUEST_PARTICIPANTS_TOOL &&
    approval.capability === "participants.request" &&
    isParticipantRequestApprovalRequest(approval.request);
  const isSelfCompactionApproval =
    approval.toolName === APP_CHAT_REQUEST_COMPACTION_TOOL &&
    approval.capability === "compaction.request" &&
    isSelfCompactionRequest(approval.request);
  const isCodexApproval =
    approval.toolName === CODEX_APPROVAL_TOOL_NAME &&
    approval.capability === "permissions.request" &&
    isCodexApprovalRequest(approval.request);
  const isConnectorSignInApproval =
    approval.toolName === APP_CONNECTOR_SIGN_IN_TOOL &&
    approval.capability === "permissions.request" &&
    isConnectorSignInRequest(approval.request);
  const isScriptApproval =
    approval.toolName === APP_SCRIPTS_REQUEST_CHANGE_TOOL &&
    approval.capability === "scripts.request" &&
    isScriptChangeRequest(approval.request);
  const isEnvironmentSaveApproval =
    approval.toolName === APP_ENVIRONMENT_SAVE_TOOL &&
    approval.capability === "permissions.request" &&
    isChatEnvironmentSaveRequest(approval.request);
  const isAskUserApproval = isUserQuestionMessageApproval(approval);
  return (
    typeof approval.id === "string" &&
    typeof approval.conversationId === "string" &&
    typeof approval.requesterParticipantId === "string" &&
    typeof approval.requesterHandle === "string" &&
    typeof approval.requesterRoleConfigId === "string" &&
    (isRosterApproval || isRoleApproval || isParticipantChangeApproval || isPermissionApproval || isToolPermissionApproval || isParticipantRequestApproval ||
      isSelfCompactionApproval || isCodexApproval || isScriptApproval || isConnectorSignInApproval || isEnvironmentSaveApproval || isAskUserApproval) &&
    (approval.status === "pending" || approval.status === "approved" || approval.status === "denied" || approval.status === "cancelled" || approval.status === "expired" || approval.status === "auto-applied") &&
    typeof approval.summary === "string" &&
    typeof approval.createdAt === "string" &&
    typeof approval.updatedAt === "string"
  );
}

/** A question card answered as its member's next message (app_chat_ask_user,
 *  Antigravity's ask_question). */
export function isUserQuestionMessageApproval(approval: Partial<Pick<ChatAppToolApproval, "toolName" | "capability" | "request">>): boolean {
  return approval.toolName === APP_CHAT_ASK_USER_TOOL && approval.capability === "questions.ask" &&
    (approval.request as { kind?: unknown } | undefined)?.kind === "userQuestion" && chatUserQuestionSet(approval.request) !== undefined;
}

/** A CLI's question card no call waits on any more (its turn ended, its CLI
 *  stopped waiting, the app restarted): left open, her answer going to the
 *  member as a message (the User, 2026-12-01). In an archived chat it is
 *  closed instead, as archiving closes it. */
export function questionLeftOpen(conversation: Conversation, approval: ChatAppToolApproval, now: string): ChatAppToolApproval {
  if (conversation.metadata.archived === true) return { ...approval, status: "cancelled", error: QUESTION_CLOSED_ON_ARCHIVE, updatedAt: now };
  return approval.questionDetachedAt ? approval : { ...approval, questionDetachedAt: now, updatedAt: now };
}

export const QUESTION_CLOSED_ON_ARCHIVE = "The chat was archived.";

export function isScriptChangeRequest(request: unknown): request is ChatScriptChangeRequest {
  return isChatScriptChangeRequest(request);
}

/** What a scheduled-task change is about: its code and schedule, its
 *  switch, or its end. */
export function scriptChangeKind(op: ChatScriptChangeRequest["op"]): "version" | "switch" | "delete" {
  return op === "create" || op === "update" ? "version" : op === "delete" ? "delete" : "switch";
}

/** Cancels the cards still waiting about a scheduled task that `reasonFor`
 *  gives a reason for, besides `keepId`; returns what they proposed. */
export function cancelWaitingScriptCards(
  conversation: Conversation,
  scriptId: string,
  keepId: string,
  reasonFor: (older: ChatScriptChangeRequest) => string | undefined
): ChatScriptChangeRequest[] {
  const cancelled: ChatScriptChangeRequest[] = [];
  for (const older of chatAppToolApprovals(conversation)) {
    if (older.id === keepId || older.status !== "pending" || older.toolName !== APP_SCRIPTS_REQUEST_CHANGE_TOOL ||
      !isScriptChangeRequest(older.request) || older.request.scriptId !== scriptId) continue;
    const reason = reasonFor(older.request);
    if (!reason) continue;
    upsertAppToolApproval(conversation, { ...older, status: "cancelled", error: reason, updatedAt: new Date().toISOString() });
    cancelled.push(older.request);
  }
  return cancelled;
}

export function isCodexApprovalRequest(request: unknown): request is ChatCodexApprovalRequest {
  const candidate = request as Partial<ChatCodexApprovalRequest>;
  const method = candidate.method;
  return Boolean(
    request &&
    typeof request === "object" &&
    !Array.isArray(request) &&
    candidate.kind === "codexApproval" &&
    (
      method === "item/commandExecution/requestApproval" ||
      method === "item/fileChange/requestApproval" ||
      method === "item/permissions/requestApproval" ||
      isCodexGuardianDeniedApprovalMethod(method) ||
      isCodexGuardianTimedOutApprovalMethod(method) ||
      method === "applyPatchApproval" ||
      method === "execCommandApproval" ||
      method === CODEX_USER_INPUT_METHOD ||
      method === CODEX_MCP_REQUEST_METHOD ||
      acpApprovalCli(method) !== undefined
    ) &&
    (typeof candidate.requestId === "string" || typeof candidate.requestId === "number") &&
    (
      candidate.action === "command" ||
      candidate.action === "fileChange" ||
      candidate.action === "permissions" ||
      candidate.action === "network" ||
      candidate.action === "mcpToolCall" ||
      candidate.action === "plan" ||
      (candidate.action === "question" && chatUserQuestionSet(candidate) !== undefined)
    ) &&
    Array.isArray(candidate.options) &&
    (isCodexGuardianTimedOutApprovalMethod(method) ? candidate.options.length === 0 : candidate.options.length > 0) &&
    candidate.options.every((option) =>
      typeof option?.id === "string" &&
      typeof option.label === "string" &&
      (option.detail === undefined || typeof option.detail === "string") &&
      (option.outcome === "approve" || option.outcome === "deny" || option.outcome === "cancel")
    )
  );
}

export function isRosterChangeRequest(request: unknown): request is ChatRosterChangeRequest {
  return Boolean(
    request &&
    typeof request === "object" &&
    !Array.isArray(request) &&
    Array.isArray((request as Partial<ChatRosterChangeRequest>).operations)
  );
}

export function isRoleChangeRequest(request: unknown): request is ChatRoleChangeRequest {
  return Boolean(
    request &&
    typeof request === "object" &&
    !Array.isArray(request) &&
    Array.isArray((request as Partial<ChatRoleChangeRequest>).operations) &&
    (request as Partial<ChatRoleChangeRequest>).operations?.every((operation) =>
      operation?.type === "create_role" || operation?.type === "edit_role" || operation?.type === "archive_role"
    )
  );
}

export function isParticipantChangeRequest(request: unknown): request is ChatParticipantChangeRequest {
  return Boolean(
    request &&
    typeof request === "object" &&
    !Array.isArray(request) &&
    Array.isArray((request as Partial<ChatParticipantChangeRequest>).operations) &&
    (request as Partial<ChatParticipantChangeRequest>).operations?.every((operation) =>
      operation?.type === "add_new_participant_to_chat" || operation?.type === "add_existing_participant_to_chat"
    )
  );
}

export function isParticipantRemovalRequest(request: unknown): request is ChatParticipantRemovalRequest {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return false;
  }
  const record = request as Partial<ChatParticipantRemovalRequest>;
  return record.kind === "participant_removal" &&
    Array.isArray(record.operations) &&
    record.operations.length > 0 &&
    record.operations.every((operation) =>
      operation?.type === "remove_participant_from_chat" &&
      typeof operation.participantId === "string" &&
      typeof operation.handle === "string"
    );
}

export function isRoleParticipantChangeRequest(request: unknown): request is ChatRoleParticipantChangeRequest {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return false;
  }
  const record = request as Partial<ChatRoleParticipantChangeRequest>;
  return record.kind === "role_participant_change" &&
    isRoleChangeRequest(record.roleRequest) &&
    isParticipantChangeRequest(record.participantRequest);
}

export function isPermissionChangeRequest(request: unknown): request is ChatPermissionChangeRequest {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return false;
  }
  const record = request as Record<string, unknown>;
  if (record.kind === "shellRules") {
    const rules = record.rules;
    return Array.isArray(rules) && rules.length > 0 && rules.every((item) =>
      Boolean(
        item &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        ((item as Partial<ChatShellPermissionRule>).action === "allow" ||
          (item as Partial<ChatShellPermissionRule>).action === "ask" ||
          (item as Partial<ChatShellPermissionRule>).action === "deny") &&
        ((item as Partial<ChatShellPermissionRule>).match === "exact" ||
          (item as Partial<ChatShellPermissionRule>).match === "prefix") &&
        typeof (item as Partial<ChatShellPermissionRule>).pattern === "string"
      )
    );
  }
  if (record.kind === "providerNative") {
    return record.provider === "claude-code" &&
      Array.isArray(record.allowedTools) &&
      record.allowedTools.length > 0 &&
      record.allowedTools.every((token) => typeof token === "string");
  }
  if (record.kind === "githubApp") {
    const repositoryFullName = record.repository_full_name;
    const permissions = record.permissions;
    return typeof repositoryFullName === "string" &&
      CHAT_GITHUB_APP_REPOSITORY_PATTERN.test(repositoryFullName.trim()) &&
      Array.isArray(permissions) &&
      permissions.length > 0 &&
      permissions.every((token) =>
        typeof token === "string" &&
        token.trim().length > 0 &&
        token.trim().length <= CHAT_GITHUB_APP_PERMISSION_MAX_LENGTH &&
        CHAT_GITHUB_APP_PERMISSION_PATTERN.test(token.trim())
      );
  }
  const permissions = record.permissions;
  return (record.kind === "portable" || record.kind === undefined) &&
    Array.isArray(permissions) &&
    permissions.length > 0 &&
    permissions.every((permission) => permission === "workspaceWrite" || permission === "webAccess" || permission === "repoRead");
}

export function isToolPermissionRequest(request: unknown): request is ChatToolPermissionRequest {
  return Boolean(
    request &&
    typeof request === "object" &&
    !Array.isArray(request) &&
    (request as Partial<ChatToolPermissionRequest>).kind === "toolPermission" &&
    typeof (request as Partial<ChatToolPermissionRequest>).toolName === "string"
  );
}

export function isParticipantRequestApprovalRequest(request: unknown): request is ChatParticipantRequestApprovalRequest {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return false;
  }
  const requests = (request as Partial<ChatParticipantRequestApprovalRequest>).requests;
  return Array.isArray(requests) && requests.every((item) =>
    Boolean(
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      typeof (item as Partial<ChatParticipantRequestInput>).target === "string" &&
      typeof (item as Partial<ChatParticipantRequestInput>).prompt === "string"
    )
  );
}

function isChatAppToolApprovalPolicy(item: unknown): item is ChatAppToolApprovalPolicy {
  const policy = item as Partial<ChatAppToolApprovalPolicy>;
  return (
    typeof policy.id === "string" &&
    typeof policy.participantId === "string" &&
    typeof policy.roleConfigId === "string" &&
    ((
      policy.toolName === APP_ROSTER_REQUEST_CHANGE_TOOL &&
      policy.capability === "participants.manage" &&
      typeof policy.targetParticipantId !== "string" &&
      typeof policy.targetToolName !== "string"
    ) || (
      policy.toolName === APP_TOOL_PERMISSION_TOOL &&
      policy.capability === "permissions.request" &&
      typeof policy.targetParticipantId !== "string" &&
      typeof policy.targetToolName === "string" &&
      (policy.targetToolScope === undefined || (normalizeChatToolPermissionScope(policy.targetToolScope) !== undefined &&
        chatToolPermissionScopesEqual(normalizeChatToolPermissionScope(policy.targetToolScope), policy.targetToolScope)))
    )) &&
    policy.scope === "chat" &&
    typeof policy.createdAt === "string" &&
    typeof policy.updatedAt === "string"
  );
}

/** A plan approval no longer asking (answered, expired, closed with its
 *  turn) keeps what it asked, what she picked and its plan only up to
 *  CLAUDE_PLAN_KEPT_CHARS (the User via @main, 2026-12-13): the opened card
 *  shows it, the rest stays in the plan file, so plans do not pile up in
 *  the chat. */
export function withAnsweredPlansCapped(conversation: Conversation): void {
  const approvals = conversation.metadata?.pendingAppToolApprovals;
  const overLong = (approval: ChatAppToolApproval): boolean => approval.status !== "pending" &&
    isClaudePlanApprovalRequest(approval.request) && (approval.request.planApproval.plan?.length ?? 0) > CLAUDE_PLAN_KEPT_CHARS;
  if (!Array.isArray(approvals) || !approvals.some(overLong)) return;
  conversation.metadata = {
    ...conversation.metadata,
    pendingAppToolApprovals: approvals.map((approval) => {
      if (!overLong(approval) || !isClaudePlanApprovalRequest(approval.request)) return approval;
      const planApproval = approval.request.planApproval;
      const kept = { ...planApproval, plan: planApproval.plan?.slice(0, CLAUDE_PLAN_KEPT_CHARS), planCut: true };
      return { ...approval, request: { ...approval.request, planApproval: kept } };
    })
  };
}

export function isSelfCompactionRequest(value: unknown): value is ChatSelfCompactionRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const request = value as Partial<ChatSelfCompactionRequest>;
  return request.type === "self_compaction" &&
    (request.instructions === undefined || typeof request.instructions === "string") &&
    (request.contextPercentage === undefined || typeof request.contextPercentage === "number") &&
    (request.targetParticipantId === undefined || typeof request.targetParticipantId === "string") &&
    (request.targetHandle === undefined || typeof request.targetHandle === "string");
}
