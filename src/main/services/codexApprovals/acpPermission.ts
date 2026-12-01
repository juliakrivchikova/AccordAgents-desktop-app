import type { ChatCodexApprovalMethod, ChatCodexApprovalOption, ChatCodexApprovalRequest } from "../../../shared/types";
import { MAX_DISPLAY_PATH, MAX_DISPLAY_TEXT } from "./constants";
import { displayString } from "./display";
import { record } from "./fields";
import { prepared } from "./preparedApproval";
import type { PreparedCodexApproval } from "./types";

/** One call an ACP CLI asks about, in what its card shows. */
export interface AcpPermissionCall {
  /** The MCP server and tool, when the call is one (server unknown: tool only). */
  mcpServer?: string;
  mcpTool?: string;
  command?: string;
  cwd?: string;
  /** Why the command runs, in the CLI's or the model's words. */
  reason?: string;
  path?: string;
  url?: string;
}

/**
 * An ACP permission prompt (`session/request_permission`) as an approval
 * card: the CLI's own choices, in its own words and order; the answer is the
 * chosen option. `describe` reads the CLI's tool call.
 */
export function prepareAcpPermissionApproval(
  id: string | number,
  value: unknown,
  method: ChatCodexApprovalMethod,
  cli: string,
  describe: (toolCall: Record<string, unknown>) => AcpPermissionCall
): PreparedCodexApproval {
  const params = record(value);
  if (!params) throw new Error(`${cli}'s permission request had no parameters.`);
  const toolCall = record(params.toolCall) ?? {};
  const call = describe(toolCall);
  const acpKind = typeof toolCall.kind === "string" ? toolCall.kind : undefined;
  const action: ChatCodexApprovalRequest["action"] = acpKind === "edit" || acpKind === "delete" || acpKind === "move"
    ? "fileChange"
    : acpKind === "fetch"
      ? "network"
      : call.mcpTool
        ? "mcpToolCall"
        : "command";
  const path = displayString(call.path, MAX_DISPLAY_PATH);
  // Its title already names the file: the change is listed only when the
  // CLI's diff says what it is.
  const fileChange = acpFileChange(acpKind, toolCall.content);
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
  if (responses.length === 0) throw new Error(`${cli}'s permission request offered no choices.`);
  const request: ChatCodexApprovalRequest = {
    kind: "codexApproval",
    method,
    requestId: id,
    itemId: displayString(toolCall.toolCallId, MAX_DISPLAY_PATH),
    action,
    title: displayString(toolCall.title, MAX_DISPLAY_TEXT),
    command: action === "command" ? displayString(call.command, MAX_DISPLAY_TEXT) : undefined,
    cwd: displayString(call.cwd, MAX_DISPLAY_PATH),
    reason: action === "command" ? displayString(call.reason, MAX_DISPLAY_TEXT) : undefined,
    fileChanges: action === "fileChange" && path && fileChange !== "unknown" ? [{ path, change: fileChange }] : undefined,
    networkTarget: action === "network" ? displayString(call.url, MAX_DISPLAY_TEXT) : undefined,
    mcpServer: call.mcpTool ? displayString(call.mcpServer, MAX_DISPLAY_TEXT) : undefined,
    mcpToolName: call.mcpTool ? displayString(call.mcpTool, MAX_DISPLAY_TEXT) : undefined,
    options: responses.map((item) => item.option)
  };
  return prepared(request, responses);
}

/** What an edit does to its file: the CLI's diff tells a new file (no old
 *  text) from a change; without one only a delete is known. */
function acpFileChange(acpKind: string | undefined, content: unknown): "add" | "delete" | "update" | "unknown" {
  if (acpKind === "delete") return "delete";
  const diff = Array.isArray(content) ? content.map(record).find((block) => block?.type === "diff") : undefined;
  if (!diff) return "unknown";
  return typeof diff.oldText === "string" ? "update" : "add";
}
