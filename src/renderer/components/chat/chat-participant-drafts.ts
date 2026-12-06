import { WORKFLOW_MANAGER_ROLE_ID, isRoleOfferedForNewMembers } from "../../../shared/mainSession";
import type {
  AgentHealth,
  AppSettings,
  ChatParticipant,
  ChatParticipantConfig,
  ChatProviderKind,
  ChatRoleConfig,
  ProviderKind,
  ProviderSettings
} from "../../../shared/types";
import {
  chatAgentPermissionsEqual,
  effectiveChatAgentPermissions,
  effectiveChatAgentPermissionsForProvider,
  normalizeChatAgentMode,
  normalizeChatAgentPermissions,
  normalizeChatParticipantRequestPermission
} from "../../../shared/agentPermissions";
import { compactionRightSummary, type ChatCompactionRight } from "./chat-compaction-right";
import { normalizeChatReasoningEffort } from "../../../shared/reasoningEffort";
import { chatProviderKind, preferredChatProviderSetting } from "../../../shared/chatProviders";
import { cliProviderHostDefaultModel } from "../../../shared/cliProviderHosts";
import { participantOptionInvalidReason, validateChatCliAgents } from "./chat-cli-readiness";
export { validateChatCliAgents } from "./chat-cli-readiness";
import { defaultChatAvatarId, normalizedChatAvatarId } from "./chat-avatars";
import { generatedChatHandle } from "./chat-participant-draft-handles";
import { isChatAssistantHandle, isChatAssistantParticipant } from "../conversation/conversation-display";
import type { AddableSavedParticipantConfig, ChatParticipantDraft, ChatParticipantRuntimeOverride } from "./chat-participant-draft-types";
import { chatAgentModeLabel, chatParticipantHost } from "./chat-participant-provider-options";
import {
  defaultChatParticipantPermissionsForRole,
  isAutoWatchLockedRole,
  participantDefaultsForRole
} from "./chat-participant-draft-update";
import {
  behaviorRuleIdsEqual,
  normalizeBehaviorRuleIds,
  validateChatParticipantDrafts
} from "./chat-participant-draft-validation";

// The drafts' types, provider options, update rules and validation live in their own files;
// this module stays the one place the rest of the app imports them from.
export type { AddableSavedParticipantConfig, ChatParticipantDraft, ChatParticipantRuntimeOverride } from "./chat-participant-draft-types";
export {
  CHAT_AGENT_MODE_OPTIONS,
  CHAT_SHELL_ACTION_OPTIONS,
  CHAT_SHELL_MATCH_OPTIONS,
  REMOVED_PROVIDER_LABEL,
  chatAgentModeLabel,
  chatCliProviderLabel,
  chatConfigProviderLabel,
  chatInheritedCliSettingLabel,
  chatModelDefaultLabel,
  chatParticipantHost,
  chatProviderOptionId,
  chatProviderOptionPatch,
  chatProviderOptions,
  chatProviderSupportsCloudRun
} from "./chat-participant-provider-options";
export type { ChatProviderOption, ChatProviderOptionId } from "./chat-participant-provider-options";
export { defaultChatParticipantPermissionsForRole, updateChatParticipantDraft } from "./chat-participant-draft-update";
export { normalizedChatDrafts, validateChatParticipantDrafts, validateChatStartupDrafts } from "./chat-participant-draft-validation";
export { WORKFLOW_MANAGER_ROLE_ID };

export function activeChatRoleConfigs(settings: Pick<AppSettings, "chatRoleConfigs">): ChatRoleConfig[] {
  return settings.chatRoleConfigs.filter((role) => !role.archivedAt && isRoleOfferedForNewMembers(role.id));
}

export function defaultChatParticipantDraft(settings: AppSettings, existingHandles: Set<string> = new Set()): ChatParticipantDraft {
  const provider = preferredChatProviderSetting(settings.providers);
  const roleConfigId = activeChatRoleConfigs(settings)[0]?.id ?? "";
  const kind = chatProviderKind(provider?.kind);
  const handle = roleConfigId ? generatedChatHandle(settings, kind, roleConfigId, existingHandles) : "";
  const roleDefaults = participantDefaultsForRole(settings, roleConfigId);
  return {
    handle,
    roleConfigId,
    behaviorRuleIds: [],
    kind,
    model: provider?.model,
    avatarId: defaultChatAvatarId(kind, handle || roleConfigId),
    agentMode: "default",
    permissions: defaultChatParticipantPermissionsForRole(settings, roleConfigId),
    remoteExecution: "local",
    skipToolchainPreflight: false,
    autoWatch: roleDefaults.autoWatch === true
  };
}

export function chatParticipantConfigToDraft(
  participant: ChatParticipantConfig
): ChatParticipantDraft {
  return {
    participantConfigId: participant.id,
    handle: participant.handle,
    roleConfigId: participant.roleConfigId,
    behaviorRuleIds: normalizeBehaviorRuleIds(participant.behaviorRuleIds),
    kind: participant.kind,
    model: participant.model,
    reasoningEffort: normalizeChatReasoningEffort(participant.reasoningEffort, participant.kind),
    avatarId: normalizedChatAvatarId(participant.kind, participant.avatarId, participant.id || participant.handle),
    hostId: participant.hostId?.trim() || undefined,
    agentMode: normalizeChatAgentMode(participant.agentMode),
    permissions: normalizeChatAgentPermissions(participant.permissions),
    remoteExecution: participant.remoteExecution,
    homeMachineId: participant.homeMachineId || undefined,
    cloudRun: participant.cloudRun,
    skipToolchainPreflight: participant.skipToolchainPreflight === true,
    autoWatch: participant.roleConfigId === WORKFLOW_MANAGER_ROLE_ID || participant.autoWatchEnabled === true
  };
}

export function selectedChatParticipantDrafts(
  participants: ChatParticipantConfig[],
  selectedIds: Set<string>,
  runtimeOverridesByConfigId: Record<string, ChatParticipantRuntimeOverride> = {}
): ChatParticipantDraft[] {
  return participants
    .filter((participant) => selectedIds.has(participant.id))
    .map((participant) => chatParticipantConfigToDraftWithRuntimeOverrides(participant, runtimeOverridesByConfigId));
}

export function selectedOrMentionedChatParticipantDrafts(
  participants: ChatParticipantConfig[],
  selectedIds: Set<string>,
  content: string,
  runtimeOverridesByConfigId: Record<string, ChatParticipantRuntimeOverride> = {}
): ChatParticipantDraft[] {
  const nextSelectedIds = new Set(selectedIds);
  for (const participant of participants) {
    if (isChatAssistantParticipant(participant) || isChatAssistantHandle(participant.handle)) {
      continue;
    }
    if (new RegExp(`@${escapeRegExp(participant.handle)}(?![A-Za-z0-9_-])`, "i").test(content)) {
      nextSelectedIds.add(participant.id);
    }
  }
  return selectedChatParticipantDrafts(
    participants.filter((participant) => !isChatAssistantParticipant(participant)),
    nextSelectedIds,
    runtimeOverridesByConfigId
  );
}

export function addableSavedParticipantConfigs(
  settings: AppSettings,
  agents: AgentHealth[],
  existingHandles: Set<string>
): AddableSavedParticipantConfig[] {
  const normalizedExistingHandles = new Set(Array.from(existingHandles, (handle) => handle.toLowerCase()));
  return settings.chatParticipantConfigs
    .filter((participant) => !normalizedExistingHandles.has(participant.handle.toLowerCase()))
    .map((config) => {
      const draft = chatParticipantConfigToDraft(config);
      const cliReason = validateChatCliAgents([{ kind: draft.kind, hostId: draft.hostId }], agents, settings.providers, settings.cliProviderHosts);
      // A member on an added provider runs on this computer only, so its
      // provider's problems hold wherever it is set to run.
      const configReason = validateChatParticipantDrafts([draft], settings.chatRoleConfigs, new Set(), settings.chatBehaviorRules)
        ?? (draft.hostId ? cliReason : undefined);
      const localCliReason = draft.hostId ? undefined : cliReason;
      return {
        config,
        invalidReason: participantOptionInvalidReason({ config, configReason, localCliReason }),
        configReason,
        localCliReason
      };
    });
}

export function sameParticipantDraft(draft: ChatParticipantDraft, participant: ChatParticipantConfig): boolean {
  return (
    draft.handle === participant.handle &&
    draft.roleConfigId === participant.roleConfigId &&
    behaviorRuleIdsEqual(draft.behaviorRuleIds, participant.behaviorRuleIds) &&
    draft.kind === participant.kind &&
    (draft.model ?? "") === (participant.model ?? "") &&
    (draft.reasoningEffort ?? "") === (participant.reasoningEffort ?? "") &&
    normalizedChatAvatarId(draft.kind, draft.avatarId, draft.handle) === normalizedChatAvatarId(participant.kind, participant.avatarId, participant.id || participant.handle) &&
    (draft.hostId?.trim() || "") === (participant.hostId?.trim() || "") &&
    normalizeChatAgentMode(draft.agentMode) === normalizeChatAgentMode(participant.agentMode) &&
    chatAgentPermissionsEqual(draft.permissions, participant.permissions) &&
    (draft.homeMachineId || undefined) === (participant.homeMachineId || undefined) &&
    JSON.stringify(draft.cloudRun) === JSON.stringify(participant.cloudRun) &&
    (draft.remoteExecution ?? "local") === (participant.remoteExecution ?? "local") &&
    draft.skipToolchainPreflight === (participant.skipToolchainPreflight === true) &&
    draft.autoWatch === (participant.autoWatchEnabled === true)
  );
}


export function labelForProviderKind(providers: ProviderSettings[], kind: ProviderKind): string {
  return providers.find((provider) => provider.kind === kind)?.label ?? kind;
}

export function chatParticipantPermissionSummary(participant: Pick<ChatParticipant, "agentMode" | "permissions"> & { kind?: ChatProviderKind; id?: string }, compaction?: ChatCompactionRight): string {
  const mode = normalizeChatAgentMode(participant.agentMode);
  const permissions = participant.kind
    ? effectiveChatAgentPermissionsForProvider(participant.kind, mode, normalizeChatAgentPermissions(participant.permissions))
    : effectiveChatAgentPermissions(mode, normalizeChatAgentPermissions(participant.permissions));
  const enabled = [
    permissions.repoRead ? "repo read" : "",
    permissions.shell.enabled ? "shell" : "",
    permissions.workspaceWrite ? "edit" : "",
    permissions.webAccess ? "web" : "",
    permissions.requestParticipants === "allow" ? "request allow" : "",
    permissions.requestParticipants === "deny" ? "request deny" : "",
    compactionRightSummary(normalizeChatParticipantRequestPermission(permissions.requestCompaction), participant.id, compaction),
    permissions.manageRolesParticipants === "allow" ? "manage allow" : "",
    permissions.manageRolesParticipants === "ask" ? "manage ask" : "",
    permissions.manageRolesParticipants === "deny" ? "manage deny" : "",
    (permissions.providerNative?.["claude-code"]?.allowedTools.length ?? 0) > 0 ? "native tools" : ""
  ].filter(Boolean);
  return `${chatAgentModeLabel(mode)}${enabled.length > 0 ? ` · ${enabled.join(", ")}` : ""}`;
}

export function normalizeChatParticipantDraftForSettings(draft: ChatParticipantDraft, settings: AppSettings): ChatParticipantDraft {
  const fallback = defaultChatParticipantDraft(settings);
  const activeRoles = activeChatRoleConfigs(settings);
  const roleConfigId = activeRoles.some((role) => role.id === draft.roleConfigId)
    ? draft.roleConfigId
    : fallback.roleConfigId;
  const provider = settings.providers.find((item) => item.kind === draft.kind) ?? settings.providers.find((item) => item.kind === fallback.kind);
  const kind = chatProviderKind(provider?.kind, fallback.kind);
  const host = chatParticipantHost({ kind, hostId: draft.hostId }, settings.cliProviderHosts ?? []);
  const handle = draft.handle.trim() || (roleConfigId ? generatedChatHandle(settings, kind, roleConfigId, new Set(), host) : "");
  const selectedRuleIds = new Set(normalizeBehaviorRuleIds(draft.behaviorRuleIds));
  return {
    ...draft,
    handle,
    roleConfigId,
    behaviorRuleIds: settings.chatBehaviorRules
      .map((rule) => rule.id)
      .filter((id) => selectedRuleIds.has(id)),
    kind,
    model: draft.model ?? cliProviderHostDefaultModel(host) ?? provider?.model,
    reasoningEffort: normalizeChatReasoningEffort(draft.reasoningEffort, kind),
    avatarId: normalizedChatAvatarId(kind, draft.avatarId, handle || roleConfigId),
    hostId: host?.id,
    agentMode: normalizeChatAgentMode(draft.agentMode),
    permissions: normalizeChatAgentPermissions(draft.permissions),
    remoteExecution: draft.remoteExecution,
    homeMachineId: draft.homeMachineId?.trim() || undefined,
    cloudRun: draft.cloudRun,
    skipToolchainPreflight: draft.skipToolchainPreflight === true,
    autoWatch: isAutoWatchLockedRole(roleConfigId) || draft.autoWatch === true
  };
}


export function chatParticipantConfigToDraftWithRuntimeOverrides(
  participant: ChatParticipantConfig,
  runtimeOverridesByConfigId: Record<string, ChatParticipantRuntimeOverride>
): ChatParticipantDraft {
  const draft = chatParticipantConfigToDraft(participant);
  const runtimeOverride = runtimeOverridesByConfigId[participant.id];
  return runtimeOverride ? { ...draft, ...runtimeOverride } : draft;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
