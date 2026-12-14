import type { ChatAppToolApproval, ChatCodexApprovalRequest } from "../../../shared/types";
import {
  isCodexGuardianDeniedApprovalMethod,
  isCodexGuardianTimedOutApprovalMethod
} from "../../../shared/codexApproval";

export const CODEX_APPROVAL_TOOL_NAME = "codex_auto_review_approval";

export function chatApprovalShowsGenericSkip(codexRequest: ChatCodexApprovalRequest | undefined): boolean {
  return codexRequest === undefined;
}

export function chatCodexApprovalShowsCancel(codexRequest: ChatCodexApprovalRequest | undefined): boolean {
  return isCodexGuardianDeniedApprovalMethod(codexRequest?.method);
}

export function chatCodexApprovalShowsCompactResult(approval: ChatAppToolApproval): boolean {
  return approval.status !== "pending" && chatCodexApprovalRequest(approval) !== undefined;
}

export type ChatApprovalKeyboardAction = { type: "select"; index: number } | { type: "submit" };

export function chatApprovalKeyboardAction(
  key: string,
  selectedIndex: number,
  optionCount: number
): ChatApprovalKeyboardAction | undefined {
  if (key === "Enter") return optionCount > 0 ? { type: "submit" } : undefined;
  if (key === "ArrowDown") return optionCount > 0
    ? { type: "select", index: Math.min(optionCount - 1, selectedIndex + 1) }
    : undefined;
  if (key === "ArrowUp") return optionCount > 0
    ? { type: "select", index: Math.max(0, selectedIndex - 1) }
    : undefined;
  if (/^[1-9]$/.test(key)) {
    const index = Number(key) - 1;
    return index < optionCount ? { type: "select", index } : undefined;
  }
  return undefined;
}

export function chatCodexApprovalRequest(approval: ChatAppToolApproval): ChatCodexApprovalRequest | undefined {
  if (approval.toolName !== CODEX_APPROVAL_TOOL_NAME) return undefined;
  const request = approval.request as Partial<ChatCodexApprovalRequest>;
  return request.kind === "codexApproval" &&
    (typeof request.requestId === "string" || typeof request.requestId === "number") &&
    (
      request.action === "command" ||
      request.action === "fileChange" ||
      request.action === "permissions" ||
      request.action === "network" ||
      request.action === "mcpToolCall" ||
      request.action === "plan"
    ) &&
    Array.isArray(request.options) &&
    (isCodexGuardianTimedOutApprovalMethod(request.method) ? request.options.length === 0 : request.options.length > 0) &&
    request.options.every((option) =>
      typeof option?.id === "string" &&
      typeof option.label === "string" &&
      (option.detail === undefined || typeof option.detail === "string") &&
      (option.outcome === "approve" || option.outcome === "deny" || option.outcome === "cancel")
    )
    ? request as ChatCodexApprovalRequest
    : undefined;
}
