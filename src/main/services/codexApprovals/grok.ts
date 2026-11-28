import type { ChatCodexApprovalOption, ChatCodexApprovalRequest } from "../../../shared/types";
import { GROK_PERMISSION_APPROVAL_METHOD, GROK_PLAN_APPROVAL_METHOD } from "../../../shared/codexApproval";
import { MAX_DISPLAY_PATH, MAX_DISPLAY_TEXT } from "./constants";
import { displayString } from "./display";
import { record } from "./fields";
import { prepared } from "./preparedApproval";
import { grokMcpToolName } from "../cliAgents/grok/grokLaunch";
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
  const params = record(value);
  if (!params) throw new Error("Grok's permission request had no parameters.");
  const toolCall = record(params.toolCall) ?? {};
  const raw = record(toolCall.rawInput) ?? {};
  const acpKind = typeof toolCall.kind === "string" ? toolCall.kind : undefined;
  // An MCP tool comes through Grok's `use_tool` as `server__tool`.
  const mcpTool = grokMcpToolName(toolCall);
  const action: ChatCodexApprovalRequest["action"] = acpKind === "edit" || acpKind === "delete" || acpKind === "move"
    ? "fileChange"
    : acpKind === "fetch"
      ? "network"
      : mcpTool
        ? "mcpToolCall"
        : "command";
  const mcpSplit = mcpTool ? mcpTool.indexOf("__") : -1;
  const path = displayString(raw.file_path ?? raw.path, MAX_DISPLAY_PATH);
  // Its title already names the file ("Write `a.txt`"): the change is listed
  // only when Grok's diff says what it is.
  const fileChange = grokFileChange(acpKind, toolCall.content);
  const responses: Array<{ option: ChatCodexApprovalOption; response: unknown }> = [];
  for (const item of Array.isArray(params.options) ? params.options : []) {
    const option = record(item);
    const optionId = typeof option?.optionId === "string" ? option.optionId : undefined;
    const label = displayString(option?.name, MAX_DISPLAY_TEXT);
    if (!option || !optionId || !label) continue;
    const kind = typeof option.kind === "string" ? option.kind : "";
    responses.push({
      option: { id: optionId, label, outcome: kind.startsWith("allow") ? "approve" : "deny" },
      response: { outcome: { outcome: "selected", optionId } }
    });
  }
  if (responses.length === 0) throw new Error("Grok's permission request offered no choices.");
  const request: ChatCodexApprovalRequest = {
    kind: "codexApproval",
    method: GROK_PERMISSION_APPROVAL_METHOD,
    requestId: id,
    itemId: displayString(toolCall.toolCallId, MAX_DISPLAY_PATH),
    action,
    title: displayString(toolCall.title, MAX_DISPLAY_TEXT),
    command: action === "command" ? displayString(raw.command, MAX_DISPLAY_TEXT) : undefined,
    cwd: displayString(raw.current_dir, MAX_DISPLAY_PATH),
    reason: action === "command" ? displayString(raw.description, MAX_DISPLAY_TEXT) : undefined,
    fileChanges: action === "fileChange" && path && fileChange !== "unknown" ? [{ path, change: fileChange }] : undefined,
    networkTarget: action === "network" ? displayString(raw.url, MAX_DISPLAY_TEXT) : undefined,
    mcpServer: mcpTool && mcpSplit > 0 ? displayString(mcpTool.slice(0, mcpSplit), MAX_DISPLAY_TEXT) : undefined,
    mcpToolName: mcpTool ? displayString(mcpSplit > 0 ? mcpTool.slice(mcpSplit + 2) : mcpTool, MAX_DISPLAY_TEXT) : undefined,
    options: responses.map((item) => item.option)
  };
  return prepared(request, responses);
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

/** What an edit does to its file: Grok's diff tells a new file (no old text)
 *  from a change; without one only a delete is known. */
function grokFileChange(acpKind: string | undefined, content: unknown): "add" | "delete" | "update" | "unknown" {
  if (acpKind === "delete") return "delete";
  const diff = Array.isArray(content) ? content.map(record).find((block) => block?.type === "diff") : undefined;
  if (!diff) return "unknown";
  return typeof diff.oldText === "string" ? "update" : "add";
}
