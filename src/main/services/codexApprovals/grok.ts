import type { ChatCodexApprovalOption } from "../../../shared/types";
import { GROK_PERMISSION_APPROVAL_METHOD, GROK_PLAN_APPROVAL_METHOD } from "../../../shared/codexApproval";
import { MAX_DISPLAY_PATH, MAX_DISPLAY_TEXT } from "./constants";
import { displayString } from "./display";
import { record } from "./fields";
import { prepared } from "./preparedApproval";
import { grokMcpToolName } from "../cliAgents/grok/grokLaunch";
import { prepareAcpPermissionApproval } from "./acpPermission";
import type { PreparedCodexApproval } from "./types";

/** The plan's text kept on the card (Grok writes it to its session's plan.md). */
const MAX_PLAN_CHARS = 20_000;

/**
 * Grok Build's permission prompt as an approval card: its own choices, in
 * its own words and order (grok 1.0.92, ACP `session/request_permission`):
 * for an edit "Yes, allow edits in <folder> for this session", "Yes", "No,
 * and tell Grok what to do differently". The answer is the chosen option.
 */
export function prepareGrokPermissionApproval(id: string | number, value: unknown): PreparedCodexApproval {
  return prepareAcpPermissionApproval(id, value, GROK_PERMISSION_APPROVAL_METHOD, "Grok", (toolCall) => {
    const raw = record(toolCall.rawInput) ?? {};
    // An MCP tool comes through Grok's `use_tool` as `server__tool`.
    const mcpTool = grokMcpToolName(toolCall);
    const mcpSplit = mcpTool ? mcpTool.indexOf("__") : -1;
    return {
      ...(mcpTool ? { mcpServer: mcpSplit > 0 ? mcpTool.slice(0, mcpSplit) : undefined, mcpTool: mcpSplit > 0 ? mcpTool.slice(mcpSplit + 2) : mcpTool } : {}),
      command: typeof raw.command === "string" ? raw.command : undefined,
      cwd: typeof raw.current_dir === "string" ? raw.current_dir : undefined,
      reason: typeof raw.description === "string" ? raw.description : undefined,
      path: typeof raw.file_path === "string" ? raw.file_path : typeof raw.path === "string" ? raw.path : undefined,
      url: typeof raw.url === "string" ? raw.url : undefined
    };
  });
}

/**
 * Grok's plan approval as a card, with its dialog's choices (grok 1.0.92):
 * Approve ("leave plan mode and start implementing"), Request changes ("send
 * the agent back to planning") and Quit ("abandon and turn plan mode off").
 * The typed revision notes of its Request changes are not offered here.
 */
export function prepareGrokPlanApproval(id: string | number, value: unknown): PreparedCodexApproval {
  const params = record(value) ?? {};
  const plan = typeof params.planContent === "string" && params.planContent.trim()
    ? params.planContent.trim().slice(0, MAX_PLAN_CHARS)
    : "No plan written yet\nThe agent exited plan mode without writing a plan.";
  const options: Array<{ option: ChatCodexApprovalOption; response: unknown }> = [
    { option: { id: "approve", label: "Approve", detail: "Leave plan mode and start implementing", outcome: "approve" }, response: { outcome: "approved" } },
    { option: { id: "request_changes", label: "Request changes", detail: "Send the agent back to planning", outcome: "deny" }, response: { outcome: "request_changes" } },
    { option: { id: "abandon", label: "Quit", detail: "Abandon and turn plan mode off", outcome: "cancel" }, response: { outcome: "abandoned" } }
  ];
  return prepared({
    kind: "codexApproval",
    method: GROK_PLAN_APPROVAL_METHOD,
    requestId: id,
    itemId: displayString(params.toolCallId, MAX_DISPLAY_PATH),
    action: "plan",
    plan,
    options: options.map((item) => item.option)
  }, options);
}
