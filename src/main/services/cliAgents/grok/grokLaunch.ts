import type { ChatShellPermissionRule, ConversationKind } from "../../../../shared/types";
import { chatAgentModeForKind, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { agentModeForRun, permissionsForRun } from "../runs/runEnvironment";
import type { CliAgentAppMcpOptions, CliAgentRunOptions } from "../types";

/** The app's MCP server as Grok names it: its tools are `accord_agents__<tool>`
 *  in Grok's permission rules (`MCPTool(server__tool)`). */
export const GROK_APP_MCP_SERVER = "accord_agents";

/**
 * How a member's Grok Build process is started, its mode and rights in Grok's
 * own flags (grok 1.0.92). Grok has no ACP mode switch: the permission mode is
 * a launch flag, so a member whose mode or rights change gets a new process
 * that resumes the same session (the flags are part of its warm key).
 *
 * - In Grok's own mode (the sessions view's access, `cliApprovals`): Normal is
 *   `--permission-mode default`, Plan `plan`, Auto-review `auto`,
 *   Always-approve `agent --always-approve` (T3 Code's launch, MIT). What the
 *   mode would ask about comes to the User as an approval card (ACP
 *   `session/request_permission`), as Grok asks in its terminal. Deny rules
 *   stay hard stops.
 * - Without it (the app's rights): Default runs Grok's `dontAsk`, which
 *   refuses what no rule allows, with the member's rights as allow rules
 *   (Claude Code without its own mode refuses what is not granted the same
 *   way); Plan, Auto and Full Access run Grok's plan, auto and always-approve.
 */
export function grokLaunchArgs(kind: ConversationKind, options: CliAgentRunOptions): string[] {
  const agentMode = chatAgentModeForKind("grok-cli", agentModeForRun(kind, options));
  const ownMode = kind === "chat" && normalizeChatAgentPermissions(options.permissions).cliApprovals === true;
  const permissions = ownMode
    ? normalizeChatAgentPermissions(options.permissions)
    : permissionsForRun("grok-cli", agentMode, options);
  const top: string[] = [];
  const allow: string[] = [];
  const deny: string[] = [];
  let alwaysApprove = false;
  if (agentMode === "full-access") {
    alwaysApprove = true;
  } else if (agentMode === "plan") {
    top.push("--permission-mode", "plan");
  } else if (agentMode === "auto") {
    top.push("--permission-mode", "auto");
  } else {
    top.push("--permission-mode", ownMode ? "default" : "dontAsk");
  }
  const classicDefault = !ownMode && agentMode === "default";
  if (classicDefault) {
    if (permissions.workspaceWrite) allow.push("Edit", "Write");
    if (permissions.webAccess) allow.push("WebFetch");
  }
  if (!permissions.webAccess && !ownMode && agentMode !== "auto" && agentMode !== "full-access") {
    top.push("--disable-web-search");
  }
  for (const rule of permissions.shell.rules) {
    if (rule.action === "deny") deny.push(grokBashPermissionRule(rule));
    else if (rule.action === "allow" && (ownMode || classicDefault) && permissions.shell.enabled) allow.push(grokBashPermissionRule(rule));
  }
  if (classicDefault && permissions.shell.enabled && !permissions.shell.rules.some((rule) => rule.action === "allow")) {
    allow.push("Bash");
  }
  for (const toolName of grokPreauthorizedAppTools(options.appMcp, ownMode)) {
    allow.push(`MCPTool(${GROK_APP_MCP_SERVER}__${toolName})`);
  }
  const ruleArgs = [
    ...[...new Set(allow)].flatMap((rule) => ["--allow", rule]),
    ...[...new Set(deny)].flatMap((rule) => ["--deny", rule])
  ];
  return alwaysApprove
    ? [...top, ...ruleArgs, "agent", "--always-approve", "stdio"]
    : [...top, ...ruleArgs, "agent", "stdio"];
}

/** The app tools Grok runs without asking: in its own modes only those
 *  pre-authorized for an Auto classifier (the rest asks through a card, as
 *  Claude Code's own modes do); with the app's rights every tool it has. */
function grokPreauthorizedAppTools(appMcp: CliAgentAppMcpOptions | undefined, ownMode: boolean): string[] {
  if (!appMcp) return [];
  if (!ownMode) return appMcp.toolNames;
  const preauthorized = new Set(appMcp.autoPreauthorizedToolNames ?? []);
  return appMcp.toolNames.filter((name) => preauthorized.has(name));
}

/** A shell rule in Grok's syntax. Grok matches a `Bash(...)` pattern as a
 *  prefix or a whole-command glob; `:*` is its prefix form too. */
export function grokBashPermissionRule(rule: ChatShellPermissionRule): string {
  const pattern = rule.pattern.trim().replace(/\)/g, "\\)");
  return rule.match === "prefix" ? `Bash(${pattern}:*)` : `Bash(${pattern})`;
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

/** The launch flags that decide how the member runs (part of its warm key). */
export function grokLaunchKey(kind: ConversationKind, options: CliAgentRunOptions): string {
  return grokLaunchArgs(kind, options).join(" ");
}
