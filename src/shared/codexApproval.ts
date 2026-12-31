import type { ChatCodexApprovalMethod, ChatCodexApprovalRequest } from "./types";
import type { AppText } from "./i18n/appText";

/** How much of one text of a CLI's request its approval keeps. */
export const APPROVAL_TEXT_CHARS = 2_000;

export const CODEX_GUARDIAN_DENIED_APPROVAL_METHOD = "item/autoApprovalReview/denied";
export const CODEX_GUARDIAN_TIMED_OUT_APPROVAL_METHOD = "item/autoApprovalReview/timedOut";
export const CHAT_CODEX_APPROVAL_CANCEL_DECISION_ID = "__chat_cancel__";

export function isCodexGuardianDeniedApprovalMethod(
  method: ChatCodexApprovalMethod | string | undefined
): method is typeof CODEX_GUARDIAN_DENIED_APPROVAL_METHOD {
  return method === CODEX_GUARDIAN_DENIED_APPROVAL_METHOD;
}

export function isCodexGuardianTimedOutApprovalMethod(
  method: ChatCodexApprovalMethod | string | undefined
): method is typeof CODEX_GUARDIAN_TIMED_OUT_APPROVAL_METHOD {
  return method === CODEX_GUARDIAN_TIMED_OUT_APPROVAL_METHOD;
}

export const GROK_PERMISSION_APPROVAL_METHOD = "grok/session/request_permission";
export const GROK_PLAN_APPROVAL_METHOD = "grok/exit_plan_mode";
export const ANTIGRAVITY_PERMISSION_APPROVAL_METHOD = "antigravity/session/request_permission";
/** Codex's own question tool, request_user_input (its app-server method). */
export const CODEX_USER_INPUT_METHOD = "item/tool/requestUserInput";
/** Grok Build's own question tool, ask_user_question. */
export const GROK_USER_QUESTION_METHOD = "grok/ask_user_question";
/** What an MCP server asks through Codex's app-server; Codex's own approval of
 *  an MCP tool call comes as one too, and only that is asked on a card. */
export const CODEX_MCP_REQUEST_METHOD = "mcpServer/elicitation/request";

/** The ACP CLI a card asked for (Grok Build's permission prompt or plan
 *  approval, Antigravity's permission prompt), by the name the User knows it
 *  by; none for Codex's own approvals. */
export function acpApprovalCli(method: ChatCodexApprovalMethod | string | undefined): "Grok" | "Antigravity" | undefined {
  if (method === GROK_PERMISSION_APPROVAL_METHOD || method === GROK_PLAN_APPROVAL_METHOD || method === GROK_USER_QUESTION_METHOD) return "Grok";
  if (method === ANTIGRAVITY_PERMISSION_APPROVAL_METHOD) return "Antigravity";
  return undefined;
}

/** What a Codex, Grok or Antigravity approval card says about its action, in
 *  the desktop card's labels (its working directory, reason, the access it
 *  asks for): every device's card shows the same facts. */
export function codexApprovalFacts(request: ChatCodexApprovalRequest): Array<{ label: AppText; value: string }> {
  const permissions = request.permissions;
  // Codex's line about an MCP call names them already.
  const unsaid = (name: string | undefined): string | undefined => name && request.title?.includes(name) ? undefined : name;
  const facts: Array<[AppText, string | undefined]> = [
    ["Working directory", request.cwd],
    ["Requested write root", request.grantRoot !== request.cwd ? request.grantRoot : undefined],
    ["Reason", request.reason],
    ["Risk", request.guardianRiskLevel],
    ["User authorization", request.guardianUserAuthorization],
    ["Decision source", request.guardianDecisionSource],
    ["Network target", request.networkTarget],
    ["Protocol", request.networkProtocol],
    ["MCP server", unsaid(request.mcpServer)],
    ["MCP tool", unsaid(request.mcpToolName)],
    ["Network", permissions?.network ? "Additional network access requested" : undefined],
    ["Read access", permissions?.readPaths?.length ? permissions.readPaths.join(", ") : undefined],
    ["Write access", permissions?.writePaths?.length ? permissions.writePaths.join(", ") : undefined]
  ];
  return facts.flatMap(([label, value]) => value ? [{ label, value }] : []);
}
