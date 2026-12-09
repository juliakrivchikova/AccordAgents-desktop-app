import type { ConversationKind } from "../../../../shared/types";
import { chatAgentModeForKind, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { agentModeForRun, permissionsForRun } from "../runs/runEnvironment";
import type { CliAgentRunOptions } from "../types";
import { acpAutoAnswer, acpPreauthorizedAppTools, type AcpAutoAnswer, type AcpPermissionPolicy, type AcpToolCallFacts } from "../acp/acpRights";

/** The app's MCP server as Grok names it: its tools are `accord_agents__<tool>`. */
export const GROK_APP_MCP_SERVER = "accord_agents";

/**
 * The mode a member's Grok session runs in (grok 1.0.92). `grok agent` takes
 * no permission flags: the TUI's `--permission-mode`, `--allow` and `--deny`
 * do not reach it (checked: `--deny Bash` let a shell command run). Its modes
 * come with the session instead: Always-approve is `_meta.yoloMode`,
 * Auto-review `_meta.autoMode` (on `session/new`, `session/load` and
 * `session/resume`), Plan is `session/set_mode plan`, and Normal is the ask
 * mode a session starts in. The User's Shift+Tab cycle in Grok's terminal is
 * the same four.
 */
export interface GrokSessionMode {
  permission: "ask" | "auto" | "always-approve";
  plan: boolean;
}

export function grokSessionMode(kind: ConversationKind, options: CliAgentRunOptions): GrokSessionMode {
  const agentMode = chatAgentModeForKind("grok-cli", agentModeForRun(kind, options));
  if (agentMode === "full-access") return { permission: "always-approve", plan: false };
  if (agentMode === "auto") return { permission: "auto", plan: false };
  return { permission: "ask", plan: agentMode === "plan" };
}

/** The session `_meta` that puts it in its mode. Every resume names both, so
 *  a session left in another mode by an earlier process comes back in this one. */
export function grokSessionMeta(mode: GrokSessionMode): Record<string, boolean> {
  return { yoloMode: mode.permission === "always-approve", autoMode: mode.permission === "auto" };
}

/** What Grok's prompts are answered with by the member's rights (acpRights). */
export function grokPermissionPolicy(kind: ConversationKind, options: CliAgentRunOptions): AcpPermissionPolicy {
  const agentMode = chatAgentModeForKind("grok-cli", agentModeForRun(kind, options));
  const ownMode = kind === "chat" && normalizeChatAgentPermissions(options.permissions).cliApprovals === true;
  const permissions = ownMode
    ? normalizeChatAgentPermissions(options.permissions)
    : permissionsForRun("grok-cli", agentMode, options);
  const mode = grokSessionMode(kind, options);
  return {
    ownMode,
    rightsAnswer: !ownMode && mode.permission === "ask",
    permissions,
    appTools: new Set(acpPreauthorizedAppTools(options.appMcp, ownMode))
  };
}

/** `grok agent stdio`: one long-lived process per member (T3 Code's
 *  launch), with its skills from members' memory as a plugin of its own. */
export function grokLaunchArgs(memberSkillsDir?: string): string[] {
  return ["agent", ...(memberSkillsDir ? ["--plugin-dir", memberSkillsDir] : []), "stdio"];
}

/** What decides how the member's process runs (part of its warm key): a
 *  change of mode or rights starts a new process that resumes the session. */
export function grokLaunchKey(kind: ConversationKind, options: CliAgentRunOptions): string {
  const policy = grokPermissionPolicy(kind, options);
  return JSON.stringify({
    mode: grokSessionMode(kind, options),
    ownMode: policy.ownMode,
    permissions: policy.permissions,
    appTools: [...policy.appTools].sort()
  });
}

/**
 * The app's own answer to one of Grok's prompts, or none when it goes to the
 * User. Grok names the tool in its request: an MCP tool as `server__tool`
 * (through its `use_tool`), an edit as kind `edit`/`delete`/`move`, a shell
 * command as kind `execute` with its `command`, a fetch as kind `fetch`.
 */
export function grokAutoAnswer(params: Record<string, unknown>, policy: AcpPermissionPolicy): AcpAutoAnswer | undefined {
  return acpAutoAnswer(grokToolCallFacts(params), policy);
}

function grokToolCallFacts(params: Record<string, unknown>): AcpToolCallFacts {
  const toolCall = record(params.toolCall) ?? {};
  const raw = record(toolCall.rawInput) ?? {};
  const mcpName = grokMcpToolName(toolCall);
  const prefix = `${GROK_APP_MCP_SERVER}__`;
  return {
    kind: typeof toolCall.kind === "string" ? toolCall.kind : "",
    ...(mcpName ? { mcpName, ...(mcpName.startsWith(prefix) ? { appTool: mcpName.slice(prefix.length) } : {}) } : {}),
    ...(typeof raw.command === "string" ? { command: raw.command } : {}),
    ...(typeof toolCall.title === "string" ? { title: toolCall.title } : {}),
    ...(typeof raw.url === "string" ? { url: raw.url } : {})
  };
}

/** The `server__tool` name of an MCP tool Grok asks to run, if it is one. */
export function grokMcpToolName(toolCall: Record<string, unknown>): string | undefined {
  const raw = record(toolCall.rawInput) ?? {};
  const meta = record(record(toolCall._meta)?.["x.ai/tool"]) ?? {};
  if (meta.name === "use_tool" || raw.variant === "UseTool") {
    return typeof raw.tool_name === "string" && raw.tool_name ? raw.tool_name : undefined;
  }
  const namespace = typeof meta.namespace === "string" ? meta.namespace : undefined;
  if (namespace && namespace !== "grok_build" && typeof meta.name === "string") return `${namespace}__${meta.name}`;
  return undefined;
}

/** The app's MCP server for ACP `session/new` / `session/resume`. */
export function grokMcpServers(options: CliAgentRunOptions): Array<Record<string, unknown>> {
  if (!options.appMcp || options.isolated) return [];
  return [{
    type: "http",
    name: GROK_APP_MCP_SERVER,
    url: options.appMcp.url,
    headers: [{ name: "Authorization", value: `Bearer ${options.appMcp.token}` }]
  }];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
