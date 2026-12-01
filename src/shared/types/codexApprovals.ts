export type ChatCodexApprovalMethod =
  | "item/commandExecution/requestApproval"
  | "item/fileChange/requestApproval"
  | "item/permissions/requestApproval"
  | "item/autoApprovalReview/denied"
  | "item/autoApprovalReview/timedOut"
  | "applyPatchApproval"
  | "execCommandApproval"
  /** Grok Build's permission prompt (ACP `session/request_permission`), with
   *  Grok's own choices. */
  | "grok/session/request_permission"
  /** Grok Build's plan approval (its `exit_plan_mode`). */
  | "grok/exit_plan_mode"
  /** Antigravity's permission prompt (`agy acp`'s `session/request_permission`),
   *  with agy's own choices. */
  | "antigravity/session/request_permission";

export interface ChatCodexApprovalOption {
  id: string;
  label: string;
  detail?: string;
  outcome: "approve" | "deny" | "cancel";
}

export interface ChatCodexCommandActionSummary {
  type: "read" | "listFiles" | "search" | "unknown";
  command: string;
  name?: string;
  path?: string;
  query?: string;
}

export interface ChatCodexPermissionSummary {
  network?: boolean;
  readPaths?: string[];
  writePaths?: string[];
}

export interface ChatCodexFileChangeSummary {
  path: string;
  change: "add" | "delete" | "update" | "unknown";
}

export interface ChatCodexApprovalRequest {
  kind: "codexApproval";
  method: ChatCodexApprovalMethod;
  requestId: string | number;
  threadId?: string;
  turnId?: string;
  itemId?: string;
  approvalId?: string;
  action: "command" | "fileChange" | "permissions" | "network" | "mcpToolCall" | "plan";
  /** The CLI's own line for the action (Grok: its tool call's title). */
  title?: string;
  /** Grok's plan, for its plan approval. */
  plan?: string;
  command?: string;
  commandActions?: ChatCodexCommandActionSummary[];
  cwd?: string;
  reason?: string;
  grantRoot?: string;
  fileChanges?: ChatCodexFileChangeSummary[];
  permissions?: ChatCodexPermissionSummary;
  networkTarget?: string;
  networkProtocol?: string;
  mcpServer?: string;
  mcpToolName?: string;
  guardianRiskLevel?: string;
  guardianUserAuthorization?: string;
  guardianDecisionSource?: string;
  options: ChatCodexApprovalOption[];
}
