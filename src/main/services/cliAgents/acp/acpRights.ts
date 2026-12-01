import type { ChatAgentPermissions, ChatShellPermissionRule } from "../../../../shared/types";
import type { CliAgentAppMcpOptions } from "../types";

/**
 * What the app answers by itself when an ACP agent asks (`session/request_permission`),
 * since the member's rules cannot be handed to the CLI: what the member may do
 * runs as an allow rule would let it, the rest comes to the User as the CLI's
 * own prompt on a card.
 *
 * - In the CLI's own mode (the sessions view's access, `cliApprovals`): only
 *   the app tools pre-authorized for an Auto classifier run unasked (the rest
 *   asks, as Claude Code's own modes do); a shell deny rule refuses where the
 *   CLI asks.
 * - Without it (the app's rights): what the rights grant runs unasked, every
 *   app tool too; what they do not grant is refused, never asked about, as
 *   Claude Code without its own mode refuses it.
 */
export interface AcpPermissionPolicy {
  ownMode: boolean;
  /** The rights answer edits, commands and fetches: the app's rights in an
   *  asking session. Under a CLI's own auto review its classifier owns each
   *  call it sends back, so the User decides those. */
  rightsAnswer: boolean;
  permissions: ChatAgentPermissions;
  /** App tools (without the server prefix) that run without asking. */
  appTools: ReadonlySet<string>;
}

/** One call the CLI asks about, as the rights read it. */
export interface AcpToolCallFacts {
  /** ACP's kind: `edit`, `delete`, `move`, `execute`, `fetch`, `other`. */
  kind: string;
  /** The MCP tool, as the CLI names it, when the call is one. */
  mcpName?: string;
  /** The app's own tool (no server prefix) when the MCP tool is one. */
  appTool?: string;
  command?: string;
  title?: string;
  url?: string;
}

export type AcpAutoAnswer =
  | { decision: "allow"; what: string }
  | { decision: "refuse"; what: string; reason: string };

/** The app's own answer to one of the CLI's prompts, or none when it goes to the User. */
export function acpAutoAnswer(call: AcpToolCallFacts, policy: AcpPermissionPolicy): AcpAutoAnswer | undefined {
  if (call.mcpName) {
    return call.appTool && policy.appTools.has(call.appTool) ? { decision: "allow", what: call.mcpName } : undefined;
  }
  const { permissions, rightsAnswer } = policy;
  if (call.kind === "execute") {
    const command = call.command?.trim() ?? "";
    const what = command || call.title?.trim() || "a command";
    // Each command of a chain, a pipe or a list is matched on its own.
    const parts = shellCommands(command);
    const denied = permissions.shell.rules.find((rule) => rule.action === "deny" && parts.some((part) => shellRuleMatches(rule, part)));
    if (denied) return { decision: "refuse", what, reason: `a deny rule (${denied.pattern}) refuses it` };
    if (!rightsAnswer) return undefined;
    if (!permissions.shell.enabled) return { decision: "refuse", what, reason: "this member may not run shell commands" };
    // No command line a rule could match, or a substitution or redirection
    // no rule matches: the User decides.
    if (!command || /`|\$\(|[<>]/.test(command)) return undefined;
    if (permissions.shell.rules.some((rule) => rule.action === "ask" && parts.some((part) => shellRuleMatches(rule, part)))) return undefined;
    const allowRules = permissions.shell.rules.filter((rule) => rule.action === "allow");
    if (allowRules.length === 0) return { decision: "allow", what: command };
    if (parts.every((part) => allowRules.some((rule) => shellRuleMatches(rule, part)))) return { decision: "allow", what: command };
    return { decision: "refuse", what: command, reason: "no shell rule of this member allows it" };
  }
  if (!rightsAnswer) return undefined;
  if (call.kind === "edit" || call.kind === "delete" || call.kind === "move") {
    const what = call.title ?? "a file change";
    return permissions.workspaceWrite
      ? { decision: "allow", what }
      : { decision: "refuse", what, reason: "this member may not edit files" };
  }
  if (call.kind === "fetch") {
    const what = call.url ?? "a web page";
    return permissions.webAccess
      ? { decision: "allow", what }
      : { decision: "refuse", what, reason: "this member has no web access" };
  }
  return undefined;
}

/** The app tools that run without asking: in the CLI's own modes only those
 *  pre-authorized for an Auto classifier; with the app's rights every one. */
export function acpPreauthorizedAppTools(appMcp: CliAgentAppMcpOptions | undefined, ownMode: boolean): string[] {
  if (!appMcp) return [];
  if (!ownMode) return appMcp.toolNames;
  const preauthorized = new Set(appMcp.autoPreauthorizedToolNames ?? []);
  return appMcp.toolNames.filter((name) => preauthorized.has(name));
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
