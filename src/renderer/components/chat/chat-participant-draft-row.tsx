import { useState } from "react";
import type React from "react";
import { SparkleIcon, XIcon } from "@phosphor-icons/react";

import { Input } from "@/components/ui/input";
import { t, tc, useLocale, type AppText } from "@/renderer/lib/i18n";
import {
  AppSelect,
  FormRow,
  IconButton
} from "../primitives";
import type {
  AgentHealth,
  AppSettings,
  ChatAgentMode,
  ChatProviderKind,
  ProviderKind
} from "../../../shared/types";
import { customAvatarId } from "../../../shared/avatarStudio";
import { Avatar } from "../avatar/avatar";
import { AvatarStudioDialog } from "../avatar/avatar-studio-dialog";
import { useCustomAvatarLibrary } from "../avatar/custom-avatars";
import { avatarForChatParticipant } from "./chat-avatars";
import type { ChatAvatarOption } from "./chat-avatars";
import {
  chatAvatarOptionsForKind,
  normalizedChatAvatarId
} from "./chat-avatars";
import {
  ChatModelPicker,
  ChatReasoningEffortPicker
} from "./chat-model-reasoning-pickers";
import {
  ChatParticipantInlinePermissionsRow,
  ChatParticipantInlineManageRolesParticipantsRow,
  ChatParticipantInlineRequestParticipantsRow
} from "./chat-participant-config-panel";
import type { ChatParticipantDraft } from "./chat-participant-drafts";
import {
  CHAT_AGENT_MODE_OPTIONS,
  WORKFLOW_MANAGER_ROLE_ID,
  activeChatRoleConfigs,
  chatParticipantHost,
  chatProviderOptionId,
  chatProviderOptionPatch,
  chatProviderOptions,
  updateChatParticipantDraft
} from "./chat-participant-drafts";

const AUTO_WATCH_GENERIC_DESCRIPTION = "Let this member watch new chat messages and decide whether to act.";
const AUTO_WATCH_MANAGER_DESCRIPTION = "Workflow Manager defaults to watching new chat messages.";

export function ChatParticipantDraftRow(props: {
  draft: ChatParticipantDraft;
  settings: AppSettings;
  agents: AgentHealth[];
  removable?: boolean;
  renderAvatarOption: (option: ChatAvatarOption) => React.ReactNode;
  autoWatchDisabledReason?: AppText;
  onChange: (draft: ChatParticipantDraft) => void;
  onRemove?: () => void;
}): JSX.Element {
  useLocale();
  const cliProviders = props.settings.providers.filter((provider) => isCliProviderKind(provider.kind));
  const hosts = props.settings.cliProviderHosts ?? [];
  const draftHost = chatParticipantHost(props.draft, hosts);
  const roleOptions = activeChatRoleConfigs(props.settings).map((role) => ({ value: role.id, label: role.label }));
  const avatarId = normalizedChatAvatarId(props.draft.kind, props.draft.avatarId, props.draft.handle);
  const avatarOptions = chatAvatarOptionsForKind(props.draft.kind);
  const customAvatars = props.settings.chatCustomAvatars ?? [];
  useCustomAvatarLibrary(customAvatars);
  const [studioOpen, setStudioOpen] = useState(false);
  const isWorkflowManager = props.draft.roleConfigId === WORKFLOW_MANAGER_ROLE_ID;
  const autoWatchDisabled = isWorkflowManager || Boolean(props.autoWatchDisabledReason);
  const autoWatchChecked = props.autoWatchDisabledReason ? false : props.draft.autoWatch;
  const autoWatchDescription = t(props.autoWatchDisabledReason
    ?? (isWorkflowManager ? AUTO_WATCH_MANAGER_DESCRIPTION : AUTO_WATCH_GENERIC_DESCRIPTION));
  const selectedRole = props.settings.chatRoleConfigs.find((role) => role.id === props.draft.roleConfigId);

  function toggleBehaviorRule(ruleId: string, checked: boolean): void {
    const selected = new Set(props.draft.behaviorRuleIds);
    if (checked) {
      selected.add(ruleId);
    } else {
      selected.delete(ruleId);
    }
    const behaviorRuleIds = props.settings.chatBehaviorRules.map((rule) => rule.id).filter((id) => selected.has(id));
    props.onChange(updateChatParticipantDraft(props.draft, props.settings, { behaviorRuleIds }));
  }

  return (
    <div className="chat-participant-row">
      <FormRow label={t("Name")}>
        <Input
          value={props.draft.handle}
          onChange={(event) => props.onChange({ ...props.draft, handle: event.target.value })}
          placeholder="eng1"
        />
      </FormRow>
      <FormRow label={t("Role")}>
        <AppSelect
          value={props.draft.roleConfigId}
          placeholder={t("Select role")}
          ariaLabel={t("Member role")}
          options={roleOptions}
          onValueChange={(value) => props.onChange(updateChatParticipantDraft(props.draft, props.settings, { roleConfigId: value }))}
        />
      </FormRow>
      <FormRow label={t("CLI")}>
        <AppSelect
          value={chatProviderOptionId(props.draft.kind, draftHost?.id)}
          placeholder={t("Select CLI")}
          ariaLabel={t("Member CLI")}
          options={chatProviderOptions(cliProviders.map((provider) => provider.kind).filter(isCliProviderKind), hosts).map((option) => {
            const provider = cliProviders.find((item) => item.kind === option.kind);
            const health = props.agents.find((agent) => agent.kind === option.kind);
            const label = option.host ? option.label : provider?.label ?? option.label;
            const missingKey = option.host ? !option.host.hasApiKey : false;
            const optionLabel = !health?.installed && missingKey
              ? t("{label} (missing) (no API key)", { label })
              : !health?.installed
                ? t("{label} (missing)", { label })
                : missingKey
                  ? t("{label} (no API key)", { label })
                  : label;
            return {
              value: option.id,
              label: optionLabel,
              disabled: !health?.installed
            };
          })}
          onValueChange={(value) => props.onChange(updateChatParticipantDraft(props.draft, props.settings, chatProviderOptionPatch(value, props.draft, hosts)))}
        />
      </FormRow>
      <FormRow label={t("Model")}>
        <ChatModelPicker
          kind={props.draft.kind}
          host={draftHost}
          model={props.draft.model}
          onChange={(model) => props.onChange({ ...props.draft, model })}
        />
      </FormRow>
      <FormRow label={tc("setting", "Reasoning")}>
        <ChatReasoningEffortPicker
          kind={props.draft.kind}
          host={draftHost}
          model={props.draft.model}
          reasoningEffort={props.draft.reasoningEffort}
          onChange={(reasoningEffort) => props.onChange(updateChatParticipantDraft(props.draft, props.settings, { reasoningEffort }))}
        />
      </FormRow>
      <FormRow label={t("Mode")}>
        <AppSelect
          value={props.draft.agentMode}
          placeholder={t("Select mode")}
          ariaLabel={t("Member agent mode")}
          options={CHAT_AGENT_MODE_OPTIONS.map((option) => ({ ...option, label: option.label }))}
          onValueChange={(value) => props.onChange(updateChatParticipantDraft(props.draft, props.settings, { agentMode: value as ChatAgentMode }))}
        />
      </FormRow>
      {props.draft.agentMode === "default" && (
        <ChatParticipantInlinePermissionsRow
          participant={props.draft}
          onChange={(permissions) => props.onChange(updateChatParticipantDraft(props.draft, props.settings, { permissions }))}
        />
      )}
      <FormRow label={t("Auto-watch")}>
        <label
          className={`chat-behavior-rule-option${autoWatchDisabled ? " is-disabled" : ""}`}
          title={autoWatchDescription}
        >
          <input
            type="checkbox"
            checked={autoWatchChecked}
            disabled={autoWatchDisabled}
            onChange={(event) => props.onChange(updateChatParticipantDraft(props.draft, props.settings, { autoWatch: event.target.checked }))}
          />
          <span>{t("Watch new chat activity")}</span>
        </label>
        <div className="text-xs text-muted-foreground">
          {autoWatchDescription}
        </div>
      </FormRow>
      <ChatParticipantInlineRequestParticipantsRow
        participant={props.draft}
        onChange={(permissions) => props.onChange(updateChatParticipantDraft(props.draft, props.settings, { permissions }))}
      />
      <ChatParticipantInlineManageRolesParticipantsRow
        participant={props.draft}
        roleDefaults={selectedRole?.participantDefaults}
        onChange={(permissions) => props.onChange(updateChatParticipantDraft(props.draft, props.settings, { permissions }))}
      />
      <FormRow label={t("Behavior rules")} className="behavior-rules-field">
        {props.settings.chatBehaviorRules.length === 0 ? (
          <div className="text-xs text-muted-foreground">{t("No behavior rules created.")}</div>
        ) : (
          <div className="chat-behavior-rule-list">
            {props.settings.chatBehaviorRules.map((rule) => (
              <label className="chat-behavior-rule-option" key={rule.id}>
                <input
                  type="checkbox"
                  checked={props.draft.behaviorRuleIds.includes(rule.id)}
                  onChange={(event) => toggleBehaviorRule(rule.id, event.target.checked)}
                />
                <span>{rule.label}</span>
              </label>
            ))}
          </div>
        )}
      </FormRow>
      <FormRow label={t("Avatar")} className="avatar-picker-field">
        <div className="avatar-choice-grid" role="radiogroup" aria-label={t("Member avatar")}>
          <button
            type="button"
            className="avatar-choice is-create"
            data-testid="avatar-create-tile"
            title={t("Draw an avatar")}
            aria-label={t("Draw an avatar")}
            onClick={() => setStudioOpen(true)}
          >
            <SparkleIcon size={16} aria-hidden />
            <span>{t("Create")}</span>
          </button>
          {customAvatars.map((custom) => {
            const id = customAvatarId(custom.id);
            const selected = id === avatarId;
            return (
              <button
                type="button"
                key={id}
                className={`avatar-choice ${selected ? "selected" : ""}`}
                title={custom.label}
                aria-label={custom.label}
                aria-pressed={selected}
                onClick={() => props.onChange(updateChatParticipantDraft(props.draft, props.settings, { avatarId: id }))}
              >
                <Avatar
                  className="avatar-choice-preview"
                  spec={avatarForChatParticipant({ id: custom.id, handle: props.draft.handle, kind: props.draft.kind, avatarId: id }, custom.label)}
                />
              </button>
            );
          })}
          {avatarOptions.map((option) => {
            const selected = option.id === avatarId;
            return (
              <button
                type="button"
                className={`avatar-choice ${selected ? "selected" : ""}`}
                title={option.label}
                aria-label={option.label}
                aria-pressed={selected}
                onClick={() => props.onChange(updateChatParticipantDraft(props.draft, props.settings, { avatarId: option.id }))}
                key={option.id}
              >
                {props.renderAvatarOption(option)}
              </button>
            );
          })}
        </div>
      </FormRow>
      <AvatarStudioDialog
        open={studioOpen}
        member={{ handle: props.draft.handle, roleLabel: roleOptions.find((role) => role.value === props.draft.roleConfigId)?.label, kind: props.draft.kind }}
        settings={props.settings}
        agents={props.agents}
        onOpenChange={setStudioOpen}
        onUseAvatar={(avatarId) => props.onChange(updateChatParticipantDraft(props.draft, props.settings, { avatarId }))}
      />
      {props.removable && (
        <IconButton
          size="xs"
          icon={XIcon}
          label={t("Remove member")}
          tooltip={t("Remove member")}
          onClick={props.onRemove}
          className="chat-row-remove"
        />
      )}
    </div>
  );
}

function isCliProviderKind(kind: ProviderKind): kind is ChatProviderKind {
  return kind === "codex-cli" || kind === "claude-code" || kind === "gemini-cli" || kind === "grok-cli";
}
