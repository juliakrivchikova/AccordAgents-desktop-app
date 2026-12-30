import { t, tc, useLocale, type AppText } from "@/renderer/lib/i18n";
import {
  normalizeChatAgentMode,
  normalizeChatAgentPermissions,
  normalizeChatRoleManagementPermission,
  normalizeOptionalChatParticipantRequestPermission
} from "../../../shared/agentPermissions";
import { reasoningEffortOptionsForProvider } from "../../../shared/reasoningEffort";
import { isCliProviderHostCli } from "../../../shared/cliProviderHosts";
import type {
  ChatAgentMode,
  ChatParticipant,
  ChatParticipantRequestPermission,
  ChatRoleParticipantDefaults,
  ChatParticipantWatcherPausedReason,
  ChatReasoningEffort
} from "../../../shared/types";
import { chatParticipantDisplayName } from "../conversation/conversation-display";
import {
  CHAT_AGENT_MODE_OPTIONS,
  chatAgentModeLabel,
  chatCliProviderLabel,
  chatInheritedCliSettingLabel,
  chatModelDefaultLabel
} from "./chat-participant-drafts";
import { chatParticipantHomeIsUnassigned } from "../../../shared/chatParticipantHome";
import { ParticipantRunLocation } from "./participant-run-location";
import { GhostModelSelect, GhostSelect, PopoverSwitch } from "./chat-runtime-ghost-controls";
import { PermissionsToggleRow } from "./chat-runtime-permissions-row";

const REASONING_DEFAULT_VALUE = "__default__";
const AUTO_WATCH_PAUSED_TOOLTIPS: Record<ChatParticipantWatcherPausedReason, AppText> = {
  "wake-limit": "Paused after too many automatic runs. Turn off and on to resume.",
  error: "Paused after an auto-watch error. Turn off and on to resume."
};
const PARTICIPANT_REQUEST_PERMISSION_OPTIONS: ReadonlyArray<{ value: string; label: AppText }> = [
  { value: "ask", label: "Always ask" },
  { value: "allow", label: "Auto-allow" },
  { value: "deny", label: "Deny" }
];

export function ParticipantRuntimeControls(props: {
  participant: ChatParticipant;
  disabled: boolean;
  readOnly?: boolean;
  autoWatchDisabledReason?: AppText;
  autoWatchPausedReason?: ChatParticipantWatcherPausedReason;
  roleParticipantDefaults?: ChatRoleParticipantDefaults;
  runLocationLocked: boolean;
  /** Changing where it runs moves it with its session. */
  runLocationMoves?: boolean;
  onUpdate: (
    participantId: string,
    patch: Pick<ChatParticipant, "model" | "reasoningEffort" | "agentMode" | "permissions" | "remoteExecution" | "cloudRun" | "homeMachineId" | "skipToolchainPreflight" | "autoWatch">
  ) => unknown;
}): JSX.Element {
  useLocale();
  const participant = props.participant;
  const mode = normalizeChatAgentMode(participant.agentMode);
  const reasoningValue = participant.reasoningEffort ?? REASONING_DEFAULT_VALUE;
  // The member carries a vendor snapshot of its added provider for the labels;
  // the id lets an Antigravity member's model list be read with its provider's
  // key (a removed provider then lists nothing and says so).
  const host = participant.hostId && participant.hostVendor && isCliProviderHostCli(participant.kind)
    ? { id: participant.hostId, vendor: participant.hostVendor, cli: participant.kind }
    : undefined;
  const cliSettingLabel = chatInheritedCliSettingLabel(participant.kind);
  const modelDefaultLabel = chatModelDefaultLabel(participant.kind, host);
  const providerLabel = chatCliProviderLabel(participant.kind, participant.hostId ? participant.hostLabel : undefined);
  const controlsDisabled = props.disabled || props.readOnly === true;

  // Build the patch by key presence so an intentional reset (model: "") is forwarded
  // rather than collapsing back to the current value.
  function update(patch: Partial<Pick<ChatParticipant, "model" | "reasoningEffort" | "agentMode" | "permissions" | "remoteExecution" | "cloudRun" | "homeMachineId" | "skipToolchainPreflight" | "autoWatch">>): unknown {
    return props.onUpdate(participant.id, {
      model: "model" in patch ? patch.model : participant.model,
      reasoningEffort: "reasoningEffort" in patch ? patch.reasoningEffort : participant.reasoningEffort,
      agentMode: "agentMode" in patch ? patch.agentMode : participant.agentMode,
      permissions: "permissions" in patch ? patch.permissions : participant.permissions,
      remoteExecution: "remoteExecution" in patch ? patch.remoteExecution : participant.remoteExecution,
      homeMachineId: "homeMachineId" in patch ? patch.homeMachineId : participant.homeMachineId,
      cloudRun: "cloudRun" in patch ? patch.cloudRun : participant.cloudRun,
      skipToolchainPreflight: "skipToolchainPreflight" in patch ? patch.skipToolchainPreflight : participant.skipToolchainPreflight,
      autoWatch: "autoWatch" in patch ? patch.autoWatch : participant.autoWatch
    });
  }

  const isCustomAccess = mode === "default";
  const normalizedPermissions = normalizeChatAgentPermissions(participant.permissions);
  // requestParticipants is independent of agent mode, so it gets its own
  // always-visible control below rather than living only in the Custom-access panel.
  const requestPermission = normalizedPermissions.requestParticipants;
  const permissionOptions = PARTICIPANT_REQUEST_PERMISSION_OPTIONS.map((option) => ({ ...option, label: t(option.label) }));
  const requestPermissionLabel = permissionOptions.find((option) => option.value === requestPermission)?.label ?? t("Always ask");
  const roleManageDefault = normalizeChatRoleManagementPermission(props.roleParticipantDefaults?.manageRolesParticipants);
  const explicitManagePermission = normalizeOptionalChatParticipantRequestPermission(normalizedPermissions.manageRolesParticipants);
  const managePermission = explicitManagePermission ?? roleManageDefault;
  const managePermissionLabel = permissionOptions.find((option) => option.value === managePermission)?.label ?? t("Deny");
  const autoWatchOn = participant.autoWatch === true;
  const autoWatchPausedTooltip = props.autoWatchPausedReason ? AUTO_WATCH_PAUSED_TOOLTIPS[props.autoWatchPausedReason] : undefined;
  const autoWatchTooltip = props.autoWatchDisabledReason
    ?? autoWatchPausedTooltip
    ?? (autoWatchOn ? "Auto-watch is enabled for this member." : "Let this member watch new chat messages and decide whether to act.");
  const autoWatchDisabled = props.disabled || Boolean(props.autoWatchDisabledReason);

  return (
    <div className="chat-runtime-controls" aria-label={t("Runtime controls for {name}", { name: chatParticipantDisplayName(participant) })}>
      <ParticipantRunLocation kind={participant.kind} hostId={participant.hostId} homeMachineId={participant.homeMachineId} cloudRun={participant.cloudRun}
        unassigned={chatParticipantHomeIsUnassigned(participant)} disabled={controlsDisabled}
        locked={props.runLocationLocked} moves={props.runLocationMoves} handle={participant.handle} onChange={update} />

      <div className="chat-rt-group">
        <div className="chat-rt-group-title">{t("Model & permissions")}</div>
        <div className="chat-rt-meta">
          <GhostSelect
            ariaLabel={t("Provider")}
            value={participant.kind}
            disabled={controlsDisabled}
            options={[{ value: participant.kind, label: providerLabel }]}
            onChange={() => undefined}
          />
          <span className="chat-rt-dot" aria-hidden />
          <GhostModelSelect
            kind={participant.kind}
            host={host}
            model={participant.model}
            defaultLabel={modelDefaultLabel}
            disabled={controlsDisabled}
            onChange={(model) => update({ model })}
          />
          <span className="chat-rt-dot" aria-hidden />
          <GhostSelect
            ariaLabel={tc("setting", "Reasoning")}
            value={reasoningValue}
            muted={reasoningValue === REASONING_DEFAULT_VALUE}
            disabled={controlsDisabled}
            options={[
              { value: REASONING_DEFAULT_VALUE, label: cliSettingLabel },
              ...reasoningEffortOptionsForProvider(participant.kind).map((option) => ({ value: option.id, label: t(option.label) }))
            ]}
            onChange={(value) => update({
              reasoningEffort: value === REASONING_DEFAULT_VALUE ? undefined : value as ChatReasoningEffort
            })}
          />
          <span className="chat-rt-dot" aria-hidden />
          <GhostSelect
            ariaLabel={t("Mode")}
            value={mode}
            disabled={controlsDisabled}
            // A never-asking mode, set from the sessions view, is shown as it is.
            options={(CHAT_AGENT_MODE_OPTIONS.some((option) => option.value === mode)
              ? CHAT_AGENT_MODE_OPTIONS
              : [...CHAT_AGENT_MODE_OPTIONS, { value: mode, label: chatAgentModeLabel(mode, participant.kind) }]).map((option) => ({ ...option, label: option.label }))}
            onChange={(value) => update({ agentMode: value as ChatAgentMode })}
          />
        </div>
        {isCustomAccess && (
          <PermissionsToggleRow
            participant={participant}
            disabled={controlsDisabled}
            onChange={(permissions) => update({ permissions })}
          />
        )}
      </div>

      <div className="chat-rt-group">
        <div className="chat-rt-group-title">{t("Chat behavior")}</div>
        <div className="chat-rt-meta">
          <GhostSelect
            ariaLabel={t("Request members permission")}
            value={requestPermission}
            prefix={t("Request other members:")}
            displayLabel={requestPermissionLabel}
            tooltip={t("Controls whether this member can ask other chat members for help.")}
            muted={requestPermission === "ask"}
            disabled={controlsDisabled}
            options={permissionOptions}
            onChange={(value) => update({
              permissions: { ...normalizedPermissions, requestParticipants: value as ChatParticipantRequestPermission }
            })}
          />
          <span className="chat-rt-dot" aria-hidden />
          <GhostSelect
            ariaLabel={t("Manage roles and members permission")}
            value={managePermission}
            prefix={t("Manage members:")}
            displayLabel={managePermissionLabel}
            tooltip={t("Controls whether this member can add, remove or change roles and chat members.")}
            muted={managePermission === "deny"}
            disabled={controlsDisabled}
            options={permissionOptions}
            onChange={(value) => {
              update({
                permissions: {
                  ...normalizedPermissions,
                  manageRolesParticipants: value as ChatParticipantRequestPermission
                }
              });
            }}
          />
          <span className="chat-rt-dot" aria-hidden />
          <span className="chat-rt-toggleinline">
            <span className="chat-rt-toggle-label">{t("Auto-watch:")}</span>
            <PopoverSwitch
              checked={autoWatchOn}
              disabled={autoWatchDisabled || props.readOnly === true}
              paused={Boolean(props.autoWatchPausedReason)}
              ariaLabel={t("Auto-watch")}
              tooltip={autoWatchTooltip}
              onChange={(checked) => update({ autoWatch: checked })}
            />
          </span>
        </div>
      </div>
    </div>
  );
}
