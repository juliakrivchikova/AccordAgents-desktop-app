import { MAIN_SESSION_ROLE_ID, MAIN_SESSION_ROLE_MISSING_MESSAGE } from "../../../shared/mainSession";
import type { AgentHealth, ChatBehaviorRuleConfig, ChatRoleConfig, CliProviderHost, ProviderSettings } from "../../../shared/types";
import { isChatShellPermissionPatternSafe, normalizeChatAgentMode, normalizeChatAgentPermissions } from "../../../shared/agentPermissions";
import { normalizeChatReasoningEffort } from "../../../shared/reasoningEffort";
import { NO_READY_CLI_MESSAGE, readyProviderKinds } from "../../../shared/cliReadiness";
import { validateChatCliAgents } from "./chat-cli-readiness";
import { isChatAvatarIdForKind, normalizedChatAvatarId } from "./chat-avatars";
import type { ChatParticipantDraft } from "./chat-participant-draft-types";
import { type AppText, appSentence } from "../../lib/i18n";

export function normalizedChatDrafts(drafts: ChatParticipantDraft[]): ChatParticipantDraft[] {
  return drafts.map((draft) => ({
    participantConfigId: draft.participantConfigId?.trim() || undefined,
    handle: draft.handle.trim().replace(/^@/, ""),
    roleConfigId: draft.roleConfigId,
    behaviorRuleIds: normalizeBehaviorRuleIds(draft.behaviorRuleIds),
    kind: draft.kind,
    model: draft.model?.trim() || undefined,
    reasoningEffort: normalizeChatReasoningEffort(draft.reasoningEffort, draft.kind),
    avatarId: normalizedChatAvatarId(draft.kind, draft.avatarId, draft.handle),
    hostId: draft.hostId?.trim() || undefined,
    agentMode: normalizeChatAgentMode(draft.agentMode),
    permissions: normalizeChatAgentPermissions(draft.permissions),
    remoteExecution: draft.remoteExecution,
    homeMachineId: draft.homeMachineId?.trim() || undefined,
    cloudRun: draft.cloudRun,
    skipToolchainPreflight: draft.skipToolchainPreflight === true,
    autoWatch: draft.autoWatch === true
  }));
}

export function validateChatParticipantDrafts(
  drafts: ChatParticipantDraft[],
  roles: ChatRoleConfig[],
  existingHandles: Set<string> = new Set(),
  behaviorRules: ChatBehaviorRuleConfig[] = []
): AppText | undefined {
  if (drafts.length === 0) {
    return "Add at least one member.";
  }
  const handles = new Set(existingHandles);
  for (const draft of drafts) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(draft.handle)) {
      return "Member names may use letters, numbers, underscores, and hyphens only.";
    }
    const normalized = draft.handle.toLowerCase();
    if (handles.has(normalized)) {
      return appSentence(`Duplicate member name: @${draft.handle}.`);
    }
    handles.add(normalized);
    if (!roles.some((role) => role.id === draft.roleConfigId)) {
      return "Select a role for every member.";
    }
    const availableRuleIds = new Set(behaviorRules.map((rule) => rule.id));
    if (draft.behaviorRuleIds.some((id) => !availableRuleIds.has(id))) {
      return "Select valid behavior rules for every member.";
    }
    if (draft.kind !== "codex-cli" && draft.kind !== "claude-code" && draft.kind !== "gemini-cli" && draft.kind !== "grok-cli") {
      return "Chat supports local CLI members only.";
    }
    if (draft.avatarId && !isChatAvatarIdForKind(draft.avatarId, draft.kind)) {
      return "Select an avatar that matches the member CLI.";
    }
    const shellRules = draft.permissions.shell.enabled ? draft.permissions.shell.rules : [];
    for (const rule of shellRules) {
      if (!rule.pattern.trim()) {
        return "Shell permission rules need a command pattern.";
      }
      if (!isChatShellPermissionPatternSafe(rule.pattern)) {
        return "Shell permission rules cannot include commas, parentheses, or newlines.";
      }
    }
  }
  return undefined;
}

export function validateChatStartupDrafts(
  drafts: ChatParticipantDraft[],
  roles: ChatRoleConfig[],
  agents: AgentHealth[],
  behaviorRules: ChatBehaviorRuleConfig[] = [],
  providers: Array<Pick<ProviderSettings, "kind" | "enabled">> = [],
  hosts: ReadonlyArray<CliProviderHost> = []
): AppText | undefined {
  if (drafts.length === 0) {
    if (!roles.some((role) => role.id === MAIN_SESSION_ROLE_ID)) {
      return MAIN_SESSION_ROLE_MISSING_MESSAGE;
    }
    if (readyProviderKinds(agents, providers).length === 0) {
      return NO_READY_CLI_MESSAGE;
    }
    return undefined;
  }
  return validateChatParticipantDrafts(drafts, roles, new Set(), behaviorRules) ?? validateChatCliAgents(drafts, agents, providers, hosts);
}

export function normalizeBehaviorRuleIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const id = item.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function behaviorRuleIdsEqual(left: unknown, right: unknown): boolean {
  const leftIds = normalizeBehaviorRuleIds(left);
  const rightIds = normalizeBehaviorRuleIds(right);
  return leftIds.length === rightIds.length && leftIds.every((id, index) => id === rightIds[index]);
}
