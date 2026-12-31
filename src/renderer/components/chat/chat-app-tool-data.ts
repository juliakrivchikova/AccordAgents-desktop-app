import type {
  ChatAgentMode,
  ChatAppToolApproval,
  ChatParticipantChangeRequest,
  ChatParticipantRemovalRequest,
  ChatParticipantRequestApprovalRequest,
  ChatParticipantRequestBatch,
  ChatPermissionChangeRequest,
  ChatPermissionGrant,
  ChatRoleChangeRequest,
  ChatRoleParticipantChangeRequest,
  ChatSelfCompactionRequest,
  ChatShellPermissionRule,
  ChatClaudePlanApproval,
  ChatConnectorSignInRequest,
  ChatToolPermissionRequest,
  Conversation
} from "../../../shared/types";
import { selfCompactionRequestOf } from "../../../shared/compactionCard";
import { isChatScriptChangeRequest, type ChatScriptChangeRequest } from "../../../shared/scripts";
import { isConnectorSignInRequest } from "../../../shared/connectorSignIn";
import { isChatEnvironmentSaveRequest, type ChatEnvironmentSaveRequest } from "../../../shared/environmentSave";
import { isClaudePlanApprovalRequest } from "../../../shared/claudePlanApproval";
import { chatToolPermissionIsScoped, normalizeChatToolPermissionScope } from "../../../shared/toolPermissionScope";
import { chatParticipantReference } from "../conversation/conversation-display";
import { CODEX_APPROVAL_TOOL_NAME, chatCodexApprovalRequest } from "./chat-codex-approval-presentation";
import { chatUserQuestionSet } from "../../../shared/userQuestions";
import { APP_CHAT_ASK_USER_TOOL } from "../../../shared/appMcpToolContracts";
import { type AppText, appSentence } from "../../lib/i18n";

export { CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID } from "../../../shared/codexApproval";

export {
  CODEX_APPROVAL_TOOL_NAME,
  chatApprovalKeyboardAction,
  chatApprovalShowsGenericSkip,
  chatCodexApprovalShowsCancel,
  chatCodexApprovalRequest
} from "./chat-codex-approval-presentation";
export type { ChatApprovalKeyboardAction } from "./chat-codex-approval-presentation";

export const APP_PERMISSIONS_REQUEST_CHANGE_TOOL = "app_permissions_request_change";
export const APP_TOOL_PERMISSION_TOOL = "app_tool_permission";
export const APP_ROSTER_REQUEST_CHANGE_TOOL = "app_roster_request_change";
export const APP_ROLES_REQUEST_CHANGE_TOOL = "app_roles_request_change";
export const APP_PARTICIPANTS_REQUEST_CHANGE_TOOL = "app_participants_request_change";
export const APP_CHAT_REQUEST_PARTICIPANTS_TOOL = "app_chat_request_participants";
export const APP_CHAT_REQUEST_COMPACTION_TOOL = "app_chat_request_compaction";
export const APP_SCRIPTS_REQUEST_CHANGE_TOOL = "app_scripts_request_change";
export const APP_CONNECTOR_SIGN_IN_TOOL = "app_connector_sign_in";
export const APP_ENVIRONMENT_SAVE_TOOL = "app_environment_save";

/** A member saving a value into Settings → Environment, when this approval is one. */
export function chatEnvironmentSaveRequest(approval: ChatAppToolApproval): ChatEnvironmentSaveRequest | undefined {
  return approval.toolName === APP_ENVIRONMENT_SAVE_TOOL && isChatEnvironmentSaveRequest(approval.request)
    ? approval.request
    : undefined;
}

/** A member asking the User to sign in to an MCP server, when this approval is one. */
export function chatConnectorSignInRequest(approval: ChatAppToolApproval): ChatConnectorSignInRequest | undefined {
  return approval.toolName === APP_CONNECTOR_SIGN_IN_TOOL && isConnectorSignInRequest(approval.request)
    ? approval.request
    : undefined;
}

export type ChatClaudePlanApprovalRequest = ChatToolPermissionRequest & { planApproval: ChatClaudePlanApproval };

/** Claude Code's plan approval (ExitPlanMode), when this approval is one. */
export function chatClaudePlanApprovalRequest(approval: ChatAppToolApproval): ChatClaudePlanApprovalRequest | undefined {
  return approval.toolName === APP_TOOL_PERMISSION_TOOL && isClaudePlanApprovalRequest(approval.request) ? approval.request : undefined;
}

/** A scheduled-script proposal, when this approval is one. */
export function chatScriptChangeRequest(approval: ChatAppToolApproval): ChatScriptChangeRequest | undefined {
  return approval.toolName === APP_SCRIPTS_REQUEST_CHANGE_TOOL && isChatScriptChangeRequest(approval.request)
    ? approval.request
    : undefined;
}

export function chatAppToolApprovals(conversation: Conversation | undefined): ChatAppToolApproval[] {
  const value = conversation?.metadata.pendingAppToolApprovals;
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is ChatAppToolApproval => {
    const approval = item as Partial<ChatAppToolApproval>;
    const request = approval.request;
    const isRosterRequest =
      approval.toolName === APP_ROSTER_REQUEST_CHANGE_TOOL &&
      request &&
      typeof request === "object" &&
      !Array.isArray(request) &&
      Array.isArray((request as { operations?: unknown }).operations);
    const isPermissionRequest =
      approval.toolName === APP_PERMISSIONS_REQUEST_CHANGE_TOOL &&
      Boolean(chatPermissionChangeRequest(approval as ChatAppToolApproval));
    const isToolPermissionRequest =
      approval.toolName === APP_TOOL_PERMISSION_TOOL &&
      Boolean(chatToolPermissionRequest(approval as ChatAppToolApproval));
    const isRoleRequest =
      approval.toolName === APP_ROLES_REQUEST_CHANGE_TOOL &&
      Boolean(chatRoleChangeRequest(approval as ChatAppToolApproval));
    const isParticipantChangeRequest =
      approval.toolName === APP_PARTICIPANTS_REQUEST_CHANGE_TOOL &&
      (Boolean(chatParticipantChangeRequest(approval as ChatAppToolApproval)) ||
        Boolean(chatRoleParticipantChangeRequest(approval as ChatAppToolApproval)) ||
        Boolean(chatParticipantRemovalRequest(approval as ChatAppToolApproval)));
    const isParticipantRequest =
      approval.toolName === APP_CHAT_REQUEST_PARTICIPANTS_TOOL &&
      Boolean(chatParticipantRequestApprovalRequest(approval as ChatAppToolApproval));
    const isSelfCompactionRequest =
      approval.toolName === APP_CHAT_REQUEST_COMPACTION_TOOL &&
      Boolean(chatSelfCompactionRequest(approval as ChatAppToolApproval));
    const isCodexApprovalRequest =
      approval.toolName === CODEX_APPROVAL_TOOL_NAME &&
      Boolean(chatCodexApprovalRequest(approval as ChatAppToolApproval));
    // A CLI's own questions (Codex's, Grok's) and the app's question tool,
    // answered as the member's next message (src/shared/userQuestions.ts).
    const isQuestionCard = (approval.toolName === CODEX_APPROVAL_TOOL_NAME || approval.toolName === APP_CHAT_ASK_USER_TOOL) &&
      chatUserQuestionSet(request) !== undefined;
    const isScriptRequest = Boolean(chatScriptChangeRequest(approval as ChatAppToolApproval));
    const isConnectorSignIn = Boolean(chatConnectorSignInRequest(approval as ChatAppToolApproval));
    const isEnvironmentSave = Boolean(chatEnvironmentSaveRequest(approval as ChatAppToolApproval));
    return (
      typeof approval.id === "string" &&
      typeof approval.requesterHandle === "string" &&
      typeof approval.summary === "string" &&
      (approval.status === "pending" || approval.status === "approved" || approval.status === "denied" || approval.status === "cancelled" || approval.status === "expired" || approval.status === "auto-applied") &&
      (isRosterRequest || isRoleRequest || isParticipantChangeRequest || isPermissionRequest || isToolPermissionRequest || isParticipantRequest || isSelfCompactionRequest ||
        isCodexApprovalRequest || isQuestionCard || isScriptRequest || isConnectorSignIn || isEnvironmentSave)
    );
  });
}

export function chatSelfCompactionRequest(approval: ChatAppToolApproval): ChatSelfCompactionRequest | undefined {
  return selfCompactionRequestOf(approval);
}

export function chatRoleChangeRequest(approval: ChatAppToolApproval): ChatRoleChangeRequest | undefined {
  if (approval.toolName !== APP_ROLES_REQUEST_CHANGE_TOOL) {
    return undefined;
  }
  const request = approval.request as Partial<ChatRoleChangeRequest>;
  return Array.isArray(request.operations) &&
    request.operations.every((operation) =>
      operation?.type === "create_role" || operation?.type === "edit_role" || operation?.type === "archive_role"
    )
    ? {
        reason: typeof request.reason === "string" ? request.reason : undefined,
        operations: request.operations
      }
    : undefined;
}

export function chatParticipantChangeRequest(approval: ChatAppToolApproval): ChatParticipantChangeRequest | undefined {
  if (approval.toolName !== APP_PARTICIPANTS_REQUEST_CHANGE_TOOL) {
    return undefined;
  }
  if ((approval.request as Partial<ChatRoleParticipantChangeRequest>).kind === "role_participant_change") {
    return undefined;
  }
  const request = approval.request as Partial<ChatParticipantChangeRequest>;
  return Array.isArray(request.operations) &&
    request.operations.every((operation) =>
      operation?.type === "add_new_participant_to_chat" || operation?.type === "add_existing_participant_to_chat"
    )
    ? {
        reason: typeof request.reason === "string" ? request.reason : undefined,
        operations: request.operations,
        // The main session's delegation, or its new chat, waiting on the card: its place is hers to change.
        ...(request.delegation ? { delegation: request.delegation } : {}),
        ...(request.newChat ? { newChat: request.newChat } : {})
      }
    : undefined;
}

/** A member's request to remove other members from the chat, when this approval is one. */
export function chatParticipantRemovalRequest(approval: ChatAppToolApproval): ChatParticipantRemovalRequest | undefined {
  if (approval.toolName !== APP_PARTICIPANTS_REQUEST_CHANGE_TOOL) {
    return undefined;
  }
  const request = approval.request as Partial<ChatParticipantRemovalRequest>;
  return request.kind === "participant_removal" &&
    Array.isArray(request.operations) &&
    request.operations.length > 0 &&
    request.operations.every((operation) =>
      operation?.type === "remove_participant_from_chat" &&
      typeof operation.participantId === "string" &&
      typeof operation.handle === "string"
    )
    ? {
        kind: "participant_removal",
        reason: typeof request.reason === "string" ? request.reason : undefined,
        operations: request.operations
      }
    : undefined;
}

export function chatRoleParticipantChangeRequest(approval: ChatAppToolApproval): ChatRoleParticipantChangeRequest | undefined {
  if (approval.toolName !== APP_PARTICIPANTS_REQUEST_CHANGE_TOOL) {
    return undefined;
  }
  const request = approval.request as Partial<ChatRoleParticipantChangeRequest>;
  const roleRequest = request.roleRequest as Partial<ChatRoleChangeRequest> | undefined;
  const participantRequest = request.participantRequest as Partial<ChatParticipantChangeRequest> | undefined;
  return request.kind === "role_participant_change" &&
    Array.isArray(roleRequest?.operations) &&
    roleRequest.operations.every((operation) => operation?.type === "create_role" || operation?.type === "edit_role") &&
    Array.isArray(participantRequest?.operations) &&
    participantRequest.operations.every((operation) =>
      operation?.type === "add_new_participant_to_chat" || operation?.type === "add_existing_participant_to_chat"
    )
    ? {
        kind: "role_participant_change",
        reason: typeof request.reason === "string" ? request.reason : undefined,
        roleRequest: {
          reason: typeof roleRequest.reason === "string" ? roleRequest.reason : undefined,
          operations: roleRequest.operations
        },
        participantRequest: {
          reason: typeof participantRequest.reason === "string" ? participantRequest.reason : undefined,
          operations: participantRequest.operations
        }
      }
    : undefined;
}

export function chatParticipantRequestApprovalRequest(approval: ChatAppToolApproval): ChatParticipantRequestApprovalRequest | undefined {
  if (approval.toolName !== APP_CHAT_REQUEST_PARTICIPANTS_TOOL) {
    return undefined;
  }
  const request = approval.request as Partial<ChatParticipantRequestApprovalRequest>;
  return Array.isArray(request.requests) &&
    request.requests.every((item) => (
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      typeof (item as { target?: unknown }).target === "string" &&
      typeof (item as { prompt?: unknown }).prompt === "string"
    ))
    ? {
        reason: typeof request.reason === "string" ? request.reason : undefined,
        requests: request.requests,
        resumeRequester: request.resumeRequester,
        source: request.source,
        requestMessageId: request.requestMessageId,
        batchId: request.batchId
      }
    : undefined;
}

export function chatPermissionChangeRequest(approval: ChatAppToolApproval): ChatPermissionChangeRequest | undefined {
  if (approval.toolName !== APP_PERMISSIONS_REQUEST_CHANGE_TOOL) {
    return undefined;
  }
  const request = approval.request as unknown as Record<string, unknown>;
  const reason = typeof request.reason === "string" ? request.reason : undefined;
  if ((request.kind === "portable" || request.kind === undefined) && Array.isArray(request.permissions)) {
    const permissions = request.permissions.filter((permission): permission is ChatPermissionGrant =>
      permission === "workspaceWrite" || permission === "webAccess" || permission === "repoRead"
    );
    return permissions.length === request.permissions.length && permissions.length > 0
      ? { kind: "portable", reason, permissions }
      : undefined;
  }
  if (request.kind === "shellRules" && Array.isArray(request.rules)) {
    const rules = request.rules.flatMap((item): ChatShellPermissionRule[] => {
      const rule = item as Partial<ChatShellPermissionRule>;
      if (
        !item ||
        typeof item !== "object" ||
        Array.isArray(item) ||
        (rule.action !== "allow" && rule.action !== "ask" && rule.action !== "deny") ||
        (rule.match !== "exact" && rule.match !== "prefix") ||
        typeof rule.pattern !== "string"
      ) {
        return [];
      }
      const pattern = rule.pattern.trim();
      return pattern ? [{ action: rule.action, match: rule.match, pattern }] : [];
    });
    return rules.length === request.rules.length && rules.length > 0
      ? { kind: "shellRules", reason, rules }
      : undefined;
  }
  if (request.kind === "providerNative" && request.provider === "claude-code" && Array.isArray(request.allowedTools)) {
    const allowedTools = request.allowedTools
      .map((token) => (typeof token === "string" ? token.trim() : ""))
      .filter((token) => token.length > 0);
    return allowedTools.length === request.allowedTools.length && allowedTools.length > 0
      ? { kind: "providerNative", reason, provider: "claude-code", allowedTools }
      : undefined;
  }
  if (request.kind === "githubApp" && Array.isArray(request.permissions)) {
    const repositoryFullName = typeof request.repository_full_name === "string" ? request.repository_full_name.trim() : "";
    const permissions = request.permissions
      .map((token) => (typeof token === "string" ? token.trim() : ""))
      .filter((token) => token.length > 0);
    return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repositoryFullName) &&
      permissions.length === request.permissions.length &&
      permissions.length > 0
      ? { kind: "githubApp", reason, repository_full_name: repositoryFullName, permissions }
      : undefined;
  }
  return undefined;
}

export function chatToolPermissionRequest(
  approval: ChatAppToolApproval,
  fallbackAgentMode?: ChatAgentMode
): ChatToolPermissionRequest | undefined {
  if (approval.toolName !== APP_TOOL_PERMISSION_TOOL) {
    return undefined;
  }
  const request = approval.request as Partial<ChatToolPermissionRequest>;
  const toolName = typeof request.toolName === "string" ? request.toolName.trim() : "";
  if (request.kind !== "toolPermission" || !toolName) {
    return undefined;
  }
  return {
    kind: "toolPermission",
    agentMode: request.agentMode === "auto" || request.agentMode === "default" || request.agentMode === "plan"
      ? request.agentMode
      : fallbackAgentMode,
    reason: typeof request.reason === "string" ? request.reason : undefined,
    toolName,
    toolInput: request.toolInput,
    ...(normalizeChatToolPermissionScope(request.chatScope) ? { chatScope: normalizeChatToolPermissionScope(request.chatScope) } : {})
  };
}

/** Whether the card offers "for this chat": not in Claude's Auto mode, and
 *  for Bash, WebFetch and file edits only with the scope Claude Code's
 *  "don't ask again" would have (src/shared/toolPermissionScope.ts). */
export function chatToolPermissionAllowsChatScope(request: ChatToolPermissionRequest): boolean {
  return request.agentMode !== "auto" && (!chatToolPermissionIsScoped(request.toolName) || Boolean(request.chatScope));
}

export function chatPermissionGrantLabel(permission: ChatPermissionGrant): AppText {
  if (permission === "repoRead") {
    return "Repository read";
  }
  return permission === "workspaceWrite" ? "File editing" : "Web access";
}

export function chatPermissionGrantDescription(permission: ChatPermissionGrant): AppText {
  if (permission === "repoRead") {
    return "Allow read-only inspection of files in the selected repository.";
  }
  return permission === "workspaceWrite"
    ? "Allow file edits in the selected repository."
    : "Allow web search and fetch when the CLI supports it.";
}

export function participantRequestStatusLabel(batch: ChatParticipantRequestBatch): AppText {
  const targets = batch.items.map((item) => chatParticipantReference(item.targetHandle)).join(", ");
  if (batch.status === "pending_approval") {
    return appSentence(`Approval needed for ${targets}`);
  }
  if (batch.status === "running") {
    return appSentence(`Running ${targets}`);
  }
  if (batch.status === "answered") {
    return appSentence(`Answered by ${targets}`);
  }
  if (batch.status === "resuming_requester") {
    return appSentence(`Returning to ${chatParticipantReference(batch.requesterHandle)}`);
  }
  if (batch.status === "completed") {
    return "Completed";
  }
  if (batch.status === "denied") {
    return "Denied";
  }
  if (batch.status === "failed") {
    return "Failed";
  }
  return "Interrupted";
}
