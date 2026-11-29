import type { ChatAgentPermissions, ChatShellPermissionRule, ConversationKind } from "../../../../shared/types";
import { chatAgentModeForKind, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { agentModeForRun, permissionsForRun } from "../runs/runEnvironment";
import type { CliAgentAppMcpOptions, CliAgentRunOptions } from "../types";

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

/**
 * What the app answers by itself when Grok asks (ACP
 * `session/request_permission`), since rules cannot be handed to `grok
 * agent`: what the member may do runs as an allow rule would let it, the rest
 * comes to the User as Grok's own prompt on a card.
 *
 * - In Grok's own mode (the sessions view's access, `cliApprovals`): only the
 *   app tools pre-authorized for an Auto classifier run unasked (the rest asks,
 *   as Claude Code's own modes do); a shell deny rule refuses where Grok asks.
 * - Without it (the app's rights, Default): what the rights grant runs
 *   unasked, every app tool too; what they do not grant is refused, never
 *   asked about, as Claude Code without its own mode refuses it.
 */
export interface GrokPermissionPolicy {
  ownMode: boolean;
  /** The rights answer edits, commands and fetches: the app's rights in an
   *  asking session. Under Auto-review its classifier owns each call it sends
   *  back (agentPermissions), so the User decides those. */
  rightsAnswer: boolean;
  permissions: ChatAgentPermissions;
  /** App tools (without the server prefix) that run without asking. */
  appTools: ReadonlySet<string>;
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

export function grokPermissionPolicy(kind: ConversationKind, options: CliAgentRunOptions): GrokPermissionPolicy {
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
    appTools: new Set(grokPreauthorizedAppTools(options.appMcp, ownMode))
  };
}

/** `grok agent stdio`: one long-lived process per member (T3 Code's launch). */
export function grokLaunchArgs(): string[] {
  return ["agent", "stdio"];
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

/** The app tools Grok runs without asking: in its own modes only those
 *  pre-authorized for an Auto classifier; with the app's rights every one. */
function grokPreauthorizedAppTools(appMcp: CliAgentAppMcpOptions | undefined, ownMode: boolean): string[] {
  if (!appMcp) return [];
  if (!ownMode) return appMcp.toolNames;
  const preauthorized = new Set(appMcp.autoPreauthorizedToolNames ?? []);
  return appMcp.toolNames.filter((name) => preauthorized.has(name));
}

export type GrokAutoAnswer =
  | { decision: "allow"; what: string }
  | { decision: "refuse"; what: string; reason: string };

/**
 * The app's own answer to one of Grok's prompts, or none when it goes to the
 * User. Grok names the tool in its request: an MCP tool as `server__tool`
 * (through its `use_tool`), an edit as kind `edit`/`delete`/`move`, a shell
 * command as kind `execute` with its `command`, a fetch as kind `fetch`.
 */
export function grokAutoAnswer(params: Record<string, unknown>, policy: GrokPermissionPolicy): GrokAutoAnswer | undefined {
  const toolCall = record(params.toolCall) ?? {};
  const raw = record(toolCall.rawInput) ?? {};
  const kind = typeof toolCall.kind === "string" ? toolCall.kind : "";
  const mcpTool = grokMcpToolName(toolCall);
  if (mcpTool) {
    const prefix = `${GROK_APP_MCP_SERVER}__`;
    if (mcpTool.startsWith(prefix) && policy.appTools.has(mcpTool.slice(prefix.length))) {
      return { decision: "allow", what: mcpTool };
    }
    return undefined;
  }
  const { permissions, rightsAnswer } = policy;
  if (kind === "execute") {
    const command = typeof raw.command === "string" ? raw.command.trim() : "";
    // Each command of a chain, a pipe or a list is matched on its own.
    const parts = shellCommands(command);
    const denied = permissions.shell.rules.find((rule) => rule.action === "deny" && parts.some((part) => shellRuleMatches(rule, part)));
    if (denied) return { decision: "refuse", what: command, reason: `a deny rule (${denied.pattern}) refuses it` };
    if (!rightsAnswer) return undefined;
    if (!permissions.shell.enabled) return { decision: "refuse", what: command, reason: "this member may not run shell commands" };
    // A substitution or redirection is not matched by any rule: the User decides.
    if (/`|\$\(|[<>]/.test(command)) return undefined;
    if (permissions.shell.rules.some((rule) => rule.action === "ask" && parts.some((part) => shellRuleMatches(rule, part)))) return undefined;
    const allowRules = permissions.shell.rules.filter((rule) => rule.action === "allow");
    if (allowRules.length === 0) return { decision: "allow", what: command };
    if (parts.every((part) => allowRules.some((rule) => shellRuleMatches(rule, part)))) return { decision: "allow", what: command };
    return { decision: "refuse", what: command, reason: "no shell rule of this member allows it" };
  }
  if (!rightsAnswer) return undefined;
  if (kind === "edit" || kind === "delete" || kind === "move") {
    const what = typeof toolCall.title === "string" ? toolCall.title : "a file change";
    return permissions.workspaceWrite
      ? { decision: "allow", what }
      : { decision: "refuse", what, reason: "this member may not edit files" };
  }
  if (kind === "fetch") {
    const what = typeof raw.url === "string" ? raw.url : "a web page";
    return permissions.webAccess
      ? { decision: "allow", what }
      : { decision: "refuse", what, reason: "this member has no web access" };
  }
  return undefined;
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

/** A prefix rule matches whole words, as Claude Code's `Bash(git:*)`: `git`
 *  is `git status`, not `gitleaks`. */
function shellRuleMatches(rule: ChatShellPermissionRule, command: string): boolean {
  const pattern = rule.pattern.trim();
  if (!pattern) return false;
  if (rule.match !== "prefix") return command === pattern;
  if (command === pattern) return true;
  if (!command.startsWith(pattern)) return false;
  return /\s/.test(command.charAt(pattern.length));
}

/** The commands of a chain, pipe or list (`&&`, `||`, `;`, `|`, `&`, new lines). */
function shellCommands(command: string): string[] {
  return command.split(/&&|\|\||[;|&\n]/).map((part) => part.trim()).filter(Boolean);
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
