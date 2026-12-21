import { WarningIcon } from "@phosphor-icons/react";
import {
  chatParticipantRequestPermissionExceeds,
  normalizeChatAgentMode,
  normalizeChatAgentPermissions,
  resolveChatManageRolesParticipantsPermission
} from "../../../shared/agentPermissions";
import { chatReasoningEffortLabel, normalizeChatReasoningEffort, reasoningEffortOptionsForProvider } from "../../../shared/reasoningEffort";
import type { ChatAgentMode, ChatExistingParticipantOverrides, ChatParticipantChangeRequest, ChatParticipantConfig, ChatRoleConfig, ChatRosterChangeParticipantInput, CliProviderHost } from "../../../shared/types";
import { avatarForParticipant } from "../avatar/avatar";
import { chatParticipantDisplayName, chatParticipantReference } from "../conversation/conversation-display";
import { avatarForChatParticipant, mapChatAvatarIdToKind } from "./chat-avatars";
import { ChatMemberMark, ChatProviderMark, useChatSessionsPresentation } from "./chat-member-mark";
import { CHAT_AGENT_MODE_OPTIONS, chatAgentModeLabel, chatProviderOptionId, chatProviderOptionPatch, chatProviderOptions } from "./chat-participant-drafts";
import { cliProviderHostDefaultModel, cliProviderHostForParticipant } from "../../../shared/cliProviderHosts";
import { isRoleOfferedForNewMembers } from "../../../shared/mainSession";
import {
  ChatParticipantAvatarField as ChatAppToolAvatarField,
  ChatParticipantInlineAutoWatchRow as ChatAppToolInlineAutoWatchRow,
  ChatParticipantInlineManageRolesParticipantsRow as ChatAppToolInlineManageRolesParticipantsRow,
  ChatParticipantInlineModelRow as ChatAppToolInlineModelRow,
  ChatParticipantInlinePermissionsRow as ChatAppToolInlinePermissionsRow,
  ChatParticipantInlineRequestCompactionRow as ChatAppToolInlineRequestCompactionRow,
  ChatParticipantInlineRequestParticipantsRow as ChatAppToolInlineRequestParticipantsRow,
  ChatParticipantInlineSelectRow as ChatAppToolInlineSelectRow,
  participantRequestPermissionLabel,
  rosterPermissionGrantLabels
} from "./chat-participant-config-panel";
import { participantProviderLabel } from "./chat-conversation-data";
import { displayChatRoleLabel } from "./chat-role-labels";
import { ChatAppToolHandleField } from "./chat-app-tool-handle-field";

export function ChatAppToolParticipantChangeOperation(props: {
  request: ChatParticipantChangeRequest;
  roles: ChatRoleConfig[];
  savedParticipants: ChatParticipantConfig[];
  cliProviderHosts?: CliProviderHost[];
  onChange: (request: ChatParticipantChangeRequest) => void;
}): JSX.Element {
  const hosts = props.cliProviderHosts ?? [];
  // The sessions view has no handles and no avatars: a member added here is
  // its provider's logo and its role; its handle is still made underneath.
  const sessions = useChatSessionsPresentation();
  function updateNewParticipant(
    index: number,
    patch: { saveAsPreset?: boolean; participant?: Partial<ChatRosterChangeParticipantInput> }
  ): void {
    props.onChange({
      ...props.request,
      operations: props.request.operations.map((operation, operationIndex): ChatParticipantChangeRequest["operations"][number] => {
        if (operationIndex !== index || operation.type !== "add_new_participant_to_chat") {
          return operation;
        }
        return {
          type: "add_new_participant_to_chat",
          saveAsPreset: patch.saveAsPreset ?? operation.saveAsPreset,
          participant: {
            ...operation.participant,
            ...(patch.participant ?? {})
          }
        };
      })
    });
  }

  // Chat-level override for a saved member. The preset's current values seed the
  // override on first edit so its presence becomes authoritative without mutating the preset.
  function updateExistingOverride(index: number, patch: Partial<ChatExistingParticipantOverrides>): void {
    props.onChange({
      ...props.request,
      operations: props.request.operations.map((operation, operationIndex): ChatParticipantChangeRequest["operations"][number] => {
        if (operationIndex !== index || operation.type !== "add_existing_participant_to_chat") {
          return operation;
        }
        const preset = props.savedParticipants.find((participant) => participant.id === operation.participantConfigId);
        const baseline: ChatExistingParticipantOverrides = operation.overrides ?? {
          model: preset?.model,
          reasoningEffort: preset?.reasoningEffort,
          agentMode: preset?.agentMode,
          permissions: preset?.permissions,
          remoteExecution: preset?.remoteExecution,
          autoWatch: preset?.autoWatchEnabled === true
        };
        return {
          type: "add_existing_participant_to_chat",
          participantConfigId: operation.participantConfigId,
          overrides: { ...baseline, ...patch }
        };
      })
    });
  }

  return (
    <div className="chat-app-tool-review-stack">
      {props.request.operations.map((operation, index) => {
        if (operation.type === "add_existing_participant_to_chat") {
          const savedParticipant = props.savedParticipants.find((participant) => participant.id === operation.participantConfigId);
          const savedRole = savedParticipant ? props.roles.find((role) => role.id === savedParticipant.roleConfigId) : undefined;
          const savedAvatar = savedParticipant
            ? avatarForChatParticipant(savedParticipant, chatParticipantDisplayName(savedParticipant))
            : avatarForParticipant(operation.participantConfigId, operation.participantConfigId);
          return (
            <div className="chat-app-tool-review-block is-participant-review" key={`${operation.type}-${operation.participantConfigId}`}>
              <div className="chat-app-tool-review-participant-head">
                <ChatMemberMark className="chat-app-tool-review-avatar" markClassName="is-large" avatar={savedAvatar} member={savedParticipant} />
                <div>
                  {!sessions && <strong>{savedParticipant ? chatParticipantReference(savedParticipant.handle) : operation.participantConfigId}</strong>}
                  <span>{displayChatRoleLabel(savedRole, savedParticipant?.roleConfigId ?? "Saved member preset")}</span>
                </div>
              </div>
              <div className="chat-app-tool-review-spec">
                <div className="chat-app-tool-review-spec-row">
                  <span>Status</span>
                  <strong>Already saved member preset</strong>
                </div>
                {savedParticipant && (
              <ChatAppToolExistingParticipantSpec
                preset={savedParticipant}
                host={cliProviderHostForParticipant(savedParticipant.kind, savedParticipant.hostId, hosts)}
                role={savedRole}
                overrides={operation.overrides}
                onOverride={(patch) => updateExistingOverride(index, patch)}
              />
                )}
              </div>
            </div>
          );
        }
        const participant = operation.participant;
        const role = props.roles.find((item) => item.id === participant.roleConfigId);
        const participantHost = cliProviderHostForParticipant(participant.kind, participant.hostId, hosts);
        // An added provider runs on this computer only (runsOnThisComputerOnly).
        const offeredHosts = participant.homeMachineId || participant.cloudRun ? [] : hosts;
        const rawPermissionLabels = rosterPermissionGrantLabels(participant);
        const customAccess = normalizeChatAgentMode(participant.agentMode) === "default";
        const broaderThanDefault = customAccess && rawPermissionLabels.some((label) => label !== "repo read");
        function patchParticipant(next: Partial<ChatRosterChangeParticipantInput>): void {
          updateNewParticipant(index, { participant: next });
        }
        return (
          <div className="chat-app-tool-review-block is-participant-review" key={`${operation.type}-${operation.participant.handle}-${index}`}>
            <div className="chat-app-tool-review-participant-head">
              {sessions ? <ChatProviderMark className="is-large" member={participant} /> : (
                <ChatAppToolAvatarField
                  kind={participant.kind}
                  handle={participant.handle}
                  avatarId={participant.avatarId}
                  onSelect={(avatarId) => patchParticipant({ avatarId })}
                />
              )}
              <div>
                {!sessions && <ChatAppToolHandleField handle={participant.handle} onChange={(handle) => patchParticipant({ handle })} />}
                <span>{displayChatRoleLabel(role, participant.roleConfigId)}</span>
              </div>
            </div>
            <div className="chat-app-tool-review-spec">
              <ChatAppToolInlineSelectRow
                label="Role"
                value={displayChatRoleLabel(role, participant.roleConfigId)}
                current={participant.roleConfigId}
                options={props.roles
                  .filter((item) => (!item.archivedAt && isRoleOfferedForNewMembers(item.id)) || item.id === participant.roleConfigId)
                  .map((item) => ({ value: item.id, label: item.archivedAt ? `${displayChatRoleLabel(item)} (deleted)` : displayChatRoleLabel(item) }))}
                searchable
                searchPlaceholder="Filter roles"
                emptyLabel="No roles found"
                onSelect={(value) => patchParticipant({ roleConfigId: value })}
              />
              <ChatAppToolInlineSelectRow
                label="Provider / CLI"
                value={participantProviderLabel(participant.kind, participantHost?.label)}
                current={chatProviderOptionId(participant.kind, participantHost?.id)}
                options={chatProviderOptions(["codex-cli", "claude-code", "gemini-cli", "grok-cli"], offeredHosts).map((option) => ({ value: option.id, label: option.label }))}
                onSelect={(value) => {
                  if (value === chatProviderOptionId(participant.kind, participantHost?.id)) {
                    return;
                  }
                  const { kind: nextKind, hostId } = chatProviderOptionPatch(value, participant, hosts);
                  const nextHost = cliProviderHostForParticipant(nextKind, hostId, hosts);
                  // Model is provider-specific (e.g. gpt-5.5 is Codex-only, glm-* is
                  // vendor-only), so reset it on a provider switch; the model picker
                  // re-fetches the new catalog.
                  const next: Partial<ChatRosterChangeParticipantInput> = {
                    kind: nextKind,
                    hostId,
                    model: cliProviderHostDefaultModel(nextHost)
                  };
                  if (participant.avatarId) {
                    next.avatarId = mapChatAvatarIdToKind(nextKind, participant.avatarId, participant.handle);
                  }
                  patchParticipant(next);
                }}
              />
              <ChatAppToolInlineModelRow
                kind={participant.kind}
                host={participantHost}
                model={participant.model}
                onSelect={(model) => patchParticipant({ model })}
              />
              <ChatAppToolInlineSelectRow
                label="Reasoning"
                value={participant.reasoningEffort ? chatReasoningEffortLabel(participant.reasoningEffort) : "CLI default"}
                current={participant.reasoningEffort ?? ""}
                options={[
                  { value: "", label: "CLI default" },
                  ...reasoningEffortOptionsForProvider(participant.kind).map((item) => ({ value: item.id, label: item.label }))
                ]}
                onSelect={(value) => patchParticipant({ reasoningEffort: value ? normalizeChatReasoningEffort(value, participant.kind) : undefined })}
              />
              <ChatAppToolInlineSelectRow
                label="Mode"
                value={chatAgentModeLabel(participant.agentMode, participant.kind)}
                current={normalizeChatAgentMode(participant.agentMode)}
                options={CHAT_AGENT_MODE_OPTIONS.map((item) => ({ value: item.value, label: item.label }))}
                onSelect={(value) => patchParticipant({ agentMode: value as ChatAgentMode })}
              />
              {customAccess && (
                <ChatAppToolInlinePermissionsRow
                  participant={participant}
                  onChange={(permissions) => patchParticipant({ permissions })}
                />
              )}
              <ChatAppToolInlineAutoWatchRow
                checked={participant.autoWatch === true}
                onChange={(autoWatch) => patchParticipant({ autoWatch })}
              />
              <ChatAppToolInlineRequestParticipantsRow
                participant={participant}
                onChange={(permissions) => patchParticipant({ permissions })}
              />
              <ChatAppToolInlineRequestCompactionRow
                participant={participant}
                onChange={(permissions) => patchParticipant({ permissions })}
              />
              <ChatAppToolInlineManageRolesParticipantsRow
                participant={participant}
                roleDefaults={role?.participantDefaults}
                onChange={(permissions) => patchParticipant({ permissions })}
              />
              <ParticipantManagementReview
                role={role}
                permissions={participant.permissions}
              />
            </div>
            {broaderThanDefault && (
              <div className="chat-app-tool-review-warning">
                <WarningIcon size={14} aria-hidden />
                <span>Permissions are broader than the read-only default.</span>
              </div>
            )}
            <label className="chat-app-tool-review-toggle">
              <input
                type="checkbox"
                checked={operation.saveAsPreset !== false}
                onChange={(event) => updateNewParticipant(index, { saveAsPreset: event.currentTarget.checked })}
              />
              <span className={`chat-app-tool-review-switch ${operation.saveAsPreset !== false ? "on" : ""}`} aria-hidden>
                <span />
              </span>
              <span className="chat-app-tool-review-toggle-text">
                <strong>Save as member preset</strong>
                <span>{operation.saveAsPreset !== false ? "Saved to your presets - reusable in any chat." : "Off - this stays a chat-only member."}</span>
              </span>
            </label>
          </div>
        );
      })}
    </div>
  );
}

// Saved member in an add-member approval. The role/provider come from the
// preset (read-only), while Model / Reasoning / Mode / Permissions are editable as
// chat-level overrides — they apply only to this chat and never touch the saved preset.
export function ChatAppToolExistingParticipantSpec(props: {
  preset: ChatParticipantConfig;
  host?: CliProviderHost;
  role?: ChatRoleConfig;
  overrides?: ChatExistingParticipantOverrides;
  onOverride: (patch: Partial<ChatExistingParticipantOverrides>) => void;
}): JSX.Element {
  const preset = props.preset;
  const overrides = props.overrides;
  const model = overrides && "model" in overrides ? overrides.model : preset.model;
  const reasoning = overrides && "reasoningEffort" in overrides ? overrides.reasoningEffort : preset.reasoningEffort;
  const mode = normalizeChatAgentMode(overrides && "agentMode" in overrides ? overrides.agentMode : preset.agentMode);
  const permissions = overrides && "permissions" in overrides ? overrides.permissions : preset.permissions;
  const autoWatch = overrides && "autoWatch" in overrides
    ? overrides.autoWatch === true
    : preset.autoWatchEnabled === true;
  const permissionParticipant: ChatRosterChangeParticipantInput = {
    handle: preset.handle,
    roleConfigId: preset.roleConfigId,
    behaviorRuleIds: preset.behaviorRuleIds,
    kind: preset.kind,
    agentMode: mode,
    permissions
  };
  return (
    <>
      <div className="chat-app-tool-review-spec-row">
        <span>Provider / CLI</span>
        <strong>{participantProviderLabel(preset.kind, props.host?.label)}</strong>
      </div>
      <ChatAppToolInlineModelRow
        kind={preset.kind}
        host={props.host}
        model={model}
        onSelect={(next) => props.onOverride({ model: next })}
      />
      <ChatAppToolInlineSelectRow
        label="Reasoning"
        value={reasoning ? chatReasoningEffortLabel(reasoning) : "CLI default"}
        current={reasoning ?? ""}
        options={[
          { value: "", label: "CLI default" },
          ...reasoningEffortOptionsForProvider(preset.kind).map((item) => ({ value: item.id, label: item.label }))
        ]}
        onSelect={(value) => props.onOverride({ reasoningEffort: value ? normalizeChatReasoningEffort(value, preset.kind) : undefined })}
      />
      <ChatAppToolInlineSelectRow
        label="Mode"
        value={chatAgentModeLabel(mode)}
        current={mode}
        options={CHAT_AGENT_MODE_OPTIONS.map((item) => ({ value: item.value, label: item.label }))}
        onSelect={(value) => props.onOverride({ agentMode: value as ChatAgentMode })}
      />
      {mode === "default" && (
        <ChatAppToolInlinePermissionsRow
          participant={permissionParticipant}
          onChange={(next) => props.onOverride({ permissions: next })}
        />
      )}
      <ChatAppToolInlineAutoWatchRow
        checked={autoWatch}
        onChange={(next) => props.onOverride({ autoWatch: next })}
      />
      <ChatAppToolInlineRequestParticipantsRow
        participant={permissionParticipant}
        onChange={(next) => props.onOverride({ permissions: next })}
      />
      <ChatAppToolInlineRequestCompactionRow
        participant={permissionParticipant}
        onChange={(next) => props.onOverride({ permissions: next })}
      />
      <ChatAppToolInlineManageRolesParticipantsRow
        participant={permissionParticipant}
        roleDefaults={props.role?.participantDefaults}
        onChange={(next) => props.onOverride({ permissions: next })}
      />
      <ParticipantManagementReview
        role={props.role}
        permissions={permissions}
        previousPermissions={preset.permissions}
      />
    </>
  );
}

function ParticipantManagementReview(props: {
  role?: ChatRoleConfig;
  permissions?: ChatRosterChangeParticipantInput["permissions"];
  previousPermissions?: ChatRosterChangeParticipantInput["permissions"];
}): JSX.Element {
  const resolution = resolveChatManageRolesParticipantsPermission(
    props.role?.participantDefaults?.manageRolesParticipants,
    normalizeChatAgentPermissions(props.permissions).manageRolesParticipants
  );
  const previous = props.previousPermissions === undefined
    ? undefined
    : resolveChatManageRolesParticipantsPermission(
        props.role?.participantDefaults?.manageRolesParticipants,
        normalizeChatAgentPermissions(props.previousPermissions).manageRolesParticipants
      );
  const raisesPrevious = previous
    ? chatParticipantRequestPermissionExceeds(resolution.effective, previous.effective)
    : false;
  const showWarning = resolution.exceedsRoleDefault || raisesPrevious;
  return (
    <>
      <div className="chat-app-tool-review-spec-row">
        <span>Management effective</span>
        <strong>{participantRequestPermissionLabel(resolution.effective)}</strong>
      </div>
      {showWarning && (
        <div className="chat-app-tool-review-warning">
          <WarningIcon size={14} aria-hidden />
          <span>
            Management escalation: role default {participantRequestPermissionLabel(resolution.roleDefault)}
            {resolution.participantExplicit ? `, member override ${participantRequestPermissionLabel(resolution.participantExplicit)}` : ""}
            {previous && raisesPrevious ? `, previous ${participantRequestPermissionLabel(previous.effective)}` : ""}.
          </span>
        </div>
      )}
    </>
  );
}
