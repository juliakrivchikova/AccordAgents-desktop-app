import { runsOnThisComputerOnly } from "../../../shared/chatParticipantHome";
import { WORKFLOW_MANAGER_ROLE_ID } from "../../../shared/mainSession";
import type { AppSettings, ChatAgentPermissions, ChatRoleConfig } from "../../../shared/types";
import {
  defaultChatAgentPermissions,
  normalizeChatAgentPermissions,
  normalizeChatRoleManagementPermission
} from "../../../shared/agentPermissions";
import { normalizeChatReasoningEffort } from "../../../shared/reasoningEffort";
import { cliProviderHostDefaultModel } from "../../../shared/cliProviderHosts";
import { defaultChatAvatarId, isChatAvatarIdForKind, normalizedChatAvatarId } from "./chat-avatars";
import { generatedChatHandle, isGeneratedChatHandle } from "./chat-participant-draft-handles";
import type { ChatParticipantDraft } from "./chat-participant-draft-types";
import { chatParticipantHost, chatProviderSupportsCloudRun } from "./chat-participant-provider-options";

export function updateChatParticipantDraft(
  draft: ChatParticipantDraft,
  settings: AppSettings,
  patch: Partial<Pick<ChatParticipantDraft, "roleConfigId" | "behaviorRuleIds" | "kind" | "model" | "reasoningEffort" | "avatarId" | "hostId" | "agentMode" | "permissions" | "remoteExecution" | "cloudRun" | "homeMachineId" | "skipToolchainPreflight" | "autoWatch">>
): ChatParticipantDraft {
  let next = { ...draft, ...patch };
  const kindChanged = patch.kind !== undefined && patch.kind !== draft.kind;
  const hosts = settings.cliProviderHosts ?? [];
  // A binding only holds for a provider that runs through the draft's CLI. A
  // dangling binding (provider removed) is kept as long as the user has not
  // touched provider or CLI, so the editor can show it and ask for a new one.
  const nextHost = chatParticipantHost(next, hosts);
  if (kindChanged || patch.hostId !== undefined) {
    next = { ...next, hostId: nextHost?.id };
  }
  const hostChanged = (next.hostId ?? undefined) !== (draft.hostId ?? undefined);
  // A model id is only meaningful on the side it came from (glm-* vs first-party
  // aliases), so switching provider or binding resets it to that side's default.
  if ((kindChanged || hostChanged) && patch.model === undefined) {
    next = {
      ...next,
      model: cliProviderHostDefaultModel(nextHost) ?? settings.providers.find((provider) => provider.kind === next.kind)?.model
    };
  }
  if (kindChanged && patch.reasoningEffort === undefined) {
    next = {
      ...next,
      reasoningEffort: normalizeChatReasoningEffort(next.reasoningEffort, next.kind)
    };
  }
  if (kindChanged && !chatProviderSupportsCloudRun(next.kind)) {
    next = {
      ...next,
      remoteExecution: "local",
      cloudRun: undefined
    };
  }
  if (runsOnThisComputerOnly(next)) {
    next = { ...next, remoteExecution: "local", cloudRun: undefined, homeMachineId: undefined };
  }
  if (!isChatAvatarIdForKind(next.avatarId, next.kind)) {
    next = { ...next, avatarId: defaultChatAvatarId(next.kind, next.handle || next.roleConfigId) };
  }
  const roleChanged = patch.roleConfigId !== undefined && patch.roleConfigId !== draft.roleConfigId;
  const previousDefaults = participantDefaultsForRole(settings, draft.roleConfigId);
  const nextDefaults = participantDefaultsForRole(settings, next.roleConfigId);
  if (roleChanged && patch.permissions === undefined) {
    let permissions = normalizeChatAgentPermissions(next.permissions);
    if (previousDefaults.requestParticipants && permissions.requestParticipants === previousDefaults.requestParticipants) {
      permissions = { ...permissions, requestParticipants: defaultChatAgentPermissions().requestParticipants };
    }
    if (nextDefaults.requestParticipants) {
      permissions = { ...permissions, requestParticipants: nextDefaults.requestParticipants };
    }
    if (previousDefaults.requestCompaction && permissions.requestCompaction === previousDefaults.requestCompaction) {
      permissions = { ...permissions, requestCompaction: defaultChatAgentPermissions().requestCompaction };
    }
    if (nextDefaults.requestCompaction) {
      permissions = { ...permissions, requestCompaction: nextDefaults.requestCompaction };
    }
    const previousManage = normalizeChatRoleManagementPermission(previousDefaults.manageRolesParticipants);
    if (
      normalizeChatRoleManagementPermission(permissions.manageRolesParticipants) === previousManage ||
      permissions.manageRolesParticipants === undefined
    ) {
      permissions = {
        ...permissions,
        manageRolesParticipants: normalizeChatRoleManagementPermission(nextDefaults.manageRolesParticipants)
      };
    }
    next = { ...next, permissions };
  }
  if (roleChanged && patch.autoWatch === undefined) {
    if (previousDefaults.autoWatch === true && next.autoWatch === true) {
      next = { ...next, autoWatch: false };
    }
    if (typeof nextDefaults.autoWatch === "boolean") {
      next = { ...next, autoWatch: nextDefaults.autoWatch };
    }
  }
  if (isAutoWatchLockedRole(next.roleConfigId)) {
    next = {
      ...next,
      autoWatch: true
    };
  }
  if (!draft.handle.trim() || ((roleChanged || kindChanged || hostChanged) && isGeneratedChatHandle(draft.handle))) {
    const handle = generatedChatHandle(settings, next.kind, next.roleConfigId, new Set(), nextHost);
    return {
      ...next,
      handle,
      avatarId: normalizedChatAvatarId(next.kind, next.avatarId, handle)
    };
  }
  return next;
}

export function participantDefaultsForRole(settings: Pick<AppSettings, "chatRoleConfigs">, roleConfigId: string): NonNullable<ChatRoleConfig["participantDefaults"]> {
  return settings.chatRoleConfigs.find((role) => role.id === roleConfigId)?.participantDefaults ?? {};
}

export function isAutoWatchLockedRole(roleConfigId: string): boolean {
  return roleConfigId === WORKFLOW_MANAGER_ROLE_ID;
}

export function defaultChatParticipantPermissionsForRole(
  settings: Pick<AppSettings, "chatRoleConfigs">,
  roleConfigId: string,
  permissions = defaultChatAgentPermissions()
): ChatAgentPermissions {
  const normalized = normalizeChatAgentPermissions(permissions);
  const defaults = participantDefaultsForRole(settings, roleConfigId);
  return {
    ...normalized,
    ...(defaults.requestParticipants ? { requestParticipants: defaults.requestParticipants } : {}),
    ...(defaults.requestCompaction ? { requestCompaction: defaults.requestCompaction } : {}),
    manageRolesParticipants: normalizeChatRoleManagementPermission(defaults.manageRolesParticipants)
  };
}
