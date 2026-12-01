import { ANTIGRAVITY_PERMISSION_APPROVAL_METHOD } from "../../../shared/codexApproval";
import { antigravityToolCallFacts } from "../cliAgents/gemini/antigravityAcp";
import { record } from "./fields";
import { prepareAcpPermissionApproval } from "./acpPermission";
import type { PreparedCodexApproval } from "./types";

/**
 * Antigravity's permission prompt as an approval card, with agy's own
 * choices ("Allow", "Deny" in agy 1.5.21, ACP `session/request_permission`).
 * agy names its tool (`write_file`, `run_command`, an MCP tool as
 * `mcp_<server>_<tool>`) and gives its arguments as written: `CommandLine`,
 * `Cwd`, `Path`, with the model's `toolSummary` of why.
 */
export function prepareAntigravityPermissionApproval(id: string | number, value: unknown): PreparedCodexApproval {
  return prepareAcpPermissionApproval(id, value, ANTIGRAVITY_PERMISSION_APPROVAL_METHOD, "Antigravity", (toolCall) => {
    const facts = antigravityToolCallFacts({ toolCall });
    const args = record(toolCall.rawInput) ?? record(toolCall.args) ?? {};
    const text = (key: string): string | undefined => typeof args[key] === "string" ? args[key] as string : undefined;
    const locations = Array.isArray(toolCall.locations) ? toolCall.locations.map(record) : [];
    return {
      // The app's own server is known by name; another server's tool keeps agy's whole name.
      ...(facts.appTool ? { mcpServer: "accord_agents", mcpTool: facts.appTool } : facts.mcpName ? { mcpTool: facts.mcpName.slice("mcp_".length) } : {}),
      command: facts.command,
      cwd: text("Cwd"),
      reason: text("toolSummary"),
      path: text("Path") ?? text("TargetFile") ?? (typeof locations[0]?.path === "string" ? locations[0].path : undefined),
      url: facts.url
    };
  });
}
