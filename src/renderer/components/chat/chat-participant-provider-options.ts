import { t } from "@/renderer/lib/i18n";
import type { ChatAgentMode, ChatProviderKind, ChatShellPermissionAction, ChatShellPermissionMatch, CliProviderHost } from "../../../shared/types";
import { normalizeChatAgentMode } from "../../../shared/agentPermissions";
import { chatProviderKind } from "../../../shared/chatProviders";
import { cliProviderHostDefaultModelLabel, cliProviderHostForParticipant } from "../../../shared/cliProviderHosts";
import { isCloudCliKind } from "../../../shared/cloudRunPreparation";
import { chatAccessModeSet } from "../../../shared/chatAccessModes";
import type { ChatParticipantDraft } from "./chat-participant-draft-types";

export function chatAgentModeLabel(mode: ChatAgentMode | undefined, kind?: ChatProviderKind): string {
  switch (normalizeChatAgentMode(mode)) {
    case "plan":
      return t("Plan only");
    case "auto":
      return t("Auto-run");
    case "full-access":
      // Set from the sessions view's menu (Codex's Full Access, Claude Code's
      // Bypass permissions, Grok's Always-approve, agy's Skip permissions);
      // the classic controls do not offer it.
      return t((kind && chatAccessModeSet(kind).options.find((option) => option.agentMode === "full-access")?.label) ?? "Full Access");
    case "default":
    default:
      return t("Custom access");
  }
}

/** `hostLabel` is the added provider's name when the member runs through one. */
export function chatCliProviderLabel(kind: ChatProviderKind | undefined, hostLabel?: string): string {
  if (hostLabel?.trim()) {
    return hostLabel.trim();
  }
  if (kind === "claude-code") {
    return "Claude Code";
  }
  if (kind === "codex-cli") {
    return "Codex CLI";
  }
  if (kind === "gemini-cli") {
    return "Antigravity";
  }
  if (kind === "grok-cli") {
    return "Grok";
  }
  return "CLI";
}

/** Label of the "leave it to the CLI" choice for a setting the CLI owns
 *  (reasoning effort, or the model of a plain member). */
export function chatInheritedCliSettingLabel(kind: ChatProviderKind | undefined): string {
  return t("{cli} setting", { cli: chatCliProviderLabel(kind) });
}

/** Label of the model picker's default entry: the CLI's own setting for a
 *  built-in member, the vendor's fixed default for a member on an added
 *  provider (first-party vendors have no fixed default and keep the CLI's). */
export function chatModelDefaultLabel(kind: ChatProviderKind | undefined, host?: Pick<CliProviderHost, "vendor" | "cli">): string {
  const hostDefault = kind && host && host.cli === kind ? cliProviderHostDefaultModelLabel(host) : undefined;
  return hostDefault ? t("{model} (default)", { model: hostDefault }) : chatInheritedCliSettingLabel(kind);
}

/** The added provider a draft / member runs through, if it still exists and
 *  runs through the member's CLI. */
export function chatParticipantHost(
  participant: { kind: ChatProviderKind; hostId?: string },
  hosts: ReadonlyArray<CliProviderHost>
): CliProviderHost | undefined {
  return cliProviderHostForParticipant(participant.kind, participant.hostId, hosts);
}

export const REMOVED_PROVIDER_LABEL = "Removed provider";

/** Provider label for a saved preset / draft: the added provider's name, a
 *  "removed" marker when its binding no longer resolves, else the CLI. */
export function chatConfigProviderLabel(
  participant: { kind: ChatProviderKind; hostId?: string },
  hosts: ReadonlyArray<CliProviderHost>
): string {
  const host = chatParticipantHost(participant, hosts);
  if (host) {
    return host.label;
  }
  return participant.hostId?.trim() ? t(REMOVED_PROVIDER_LABEL) : chatCliProviderLabel(participant.kind);
}

/** Composite id for the Provider / CLI picker: an added provider is its own
 *  entry next to Claude Code / Codex / Antigravity. */
const HOST_OPTION_PREFIX = "host:";
export type ChatProviderOptionId = ChatProviderKind | `host:${string}`;

export function chatProviderOptionId(kind: ChatProviderKind, hostId: string | undefined): ChatProviderOptionId {
  return hostId ? `${HOST_OPTION_PREFIX}${hostId}` : kind;
}

export interface ChatProviderOption {
  id: ChatProviderOptionId;
  kind: ChatProviderKind;
  host?: CliProviderHost;
  label: string;
}

/** Picker entries: the built-in CLIs given, then every added provider whose CLI
 *  is among them. */
export function chatProviderOptions(kinds: ChatProviderKind[], hosts: ReadonlyArray<CliProviderHost> = []): ChatProviderOption[] {
  return [
    ...kinds.map((kind): ChatProviderOption => ({ id: kind, kind, label: chatCliProviderLabel(kind) })),
    ...hosts
      .filter((host) => kinds.includes(host.cli))
      .map((host): ChatProviderOption => ({ id: chatProviderOptionId(host.cli, host.id), kind: host.cli, host, label: host.label }))
  ];
}

/** Draft patch for a picker choice. An unknown host id falls back to the
 *  current kind without a binding. */
export function chatProviderOptionPatch(
  optionId: string,
  current: Pick<ChatParticipantDraft, "kind">,
  hosts: ReadonlyArray<CliProviderHost> = []
): Pick<ChatParticipantDraft, "kind" | "hostId"> {
  if (optionId.startsWith(HOST_OPTION_PREFIX)) {
    const host = hosts.find((item) => item.id === optionId.slice(HOST_OPTION_PREFIX.length));
    return host ? { kind: host.cli, hostId: host.id } : { kind: current.kind, hostId: undefined };
  }
  return { kind: chatProviderKind(optionId, current.kind), hostId: undefined };
}

/** The access modes the classic controls offer, in the language shown now. */
export function chatAgentModeOptions(): Array<{ value: ChatAgentMode; label: string }> {
  return (["default", "plan", "auto"] as const).map((value) => ({ value, label: chatAgentModeLabel(value) }));
}

export function chatProviderSupportsCloudRun(kind: ChatProviderKind | undefined): boolean {
  return isCloudCliKind(kind);
}

export const CHAT_SHELL_ACTION_OPTIONS: Array<{ value: ChatShellPermissionAction; label: string }> = [
  { value: "allow", label: "Allow" },
  { value: "ask", label: "Ask" },
  { value: "deny", label: "Deny" }
];

export const CHAT_SHELL_MATCH_OPTIONS: Array<{ value: ChatShellPermissionMatch; label: string }> = [
  { value: "exact", label: "Exact" },
  { value: "prefix", label: "Prefix" }
];
