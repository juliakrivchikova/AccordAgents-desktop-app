import type { ChatUserQuestionSet } from "./cards";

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
  | "antigravity/session/request_permission"
  /** Codex's own question tool (request_user_input, Plan mode). */
  | "item/tool/requestUserInput"
  /** Grok Build's own question tool (its `ask_user_question`). */
  | "grok/ask_user_question"
  /** Codex asks to run a tool of an MCP server. */
  | "mcpServer/elicitation/request";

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
  action: "command" | "fileChange" | "permissions" | "network" | "mcpToolCall" | "plan" | "question";
  /** The CLI's own line for the action (Grok: its tool call's title). */
  title?: string;
  /** Grok's plan, for its plan approval. */
  plan?: string;
  /** The CLI's own question tool: its questions, as a question card
   *  (src/shared/userQuestions.ts). */
  userQuestion?: ChatUserQuestionSet;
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
  /** What the MCP tool is called with, a `name: value` line each. */
  mcpArguments?: string;
  guardianRiskLevel?: string;
  guardianUserAuthorization?: string;
  guardianDecisionSource?: string;
  options: ChatCodexApprovalOption[];
}
