import { ShieldCheckIcon } from "@phosphor-icons/react";

import { type AppText, t, useLocale } from "@/renderer/lib/i18n";
import {
  effectiveChatAgentPermissionsForProvider,
  normalizeChatAgentMode,
  normalizeChatAgentPermissions,
  normalizeChatParticipantRequestPermission,
  normalizeChatRoleManagementPermission,
  normalizeOptionalChatParticipantRequestPermission,
  resolveChatManageRolesParticipantsPermission
} from "../../../shared/agentPermissions";
import type {
  ChatAgentPermissions,
  ChatParticipantRequestPermission,
  ChatRoleParticipantDefaults,
  ChatRosterChangeParticipantInput
} from "../../../shared/types";
import { withClassicChatPermissions } from "../../../shared/chatAccessModes";
import { chatAgentModeLabel } from "./chat-participant-drafts";
import { COMPACTION_RIGHT_OPTIONS, compactionRightLabel, compactionRightOption, compactionRightSummary, useChatCompactionRight } from "./chat-compaction-right";
import { ChatParticipantInlineSelectRow, ChatParticipantSpecRow } from "./chat-participant-inline-pickers";

const PARTICIPANT_REQUEST_PERMISSION_OPTIONS: Array<{ value: ChatParticipantRequestPermission; label: AppText }> = [
  { value: "ask", label: "Always ask approval" },
  { value: "allow", label: "Allow without approval" },
  { value: "deny", label: "Deny" }
];

export function ChatParticipantInlinePermissionsRow(props: {
  participant: ChatRosterChangeParticipantInput;
  onChange: (permissions: ChatAgentPermissions) => void;
}): JSX.Element {
  useLocale();
  const mode = normalizeChatAgentMode(props.participant.agentMode);
  const permissions = normalizeChatAgentPermissions(props.participant.permissions);
  const basePermissionsLocked = mode !== "default";
  const lockedTitle = t("{mode} manages runtime access. Switch to Custom access to edit these permissions.", {
    mode: chatAgentModeLabel(mode)
  });
  const toggles: Array<{
    key: string;
    label: string;
    checked: boolean;
    next: (value: boolean) => ChatAgentPermissions;
  }> = [
    // Classic toggles mean what they say: a CLI mode chosen in the picker ends.
    { key: "repoRead", label: t("repo read"), checked: permissions.repoRead, next: (value) => withClassicChatPermissions(permissions, { repoRead: value }, props.participant.kind) },
    { key: "workspaceWrite", label: t("file editing"), checked: permissions.workspaceWrite, next: (value) => withClassicChatPermissions(permissions, { workspaceWrite: value }, props.participant.kind) },
    { key: "webAccess", label: t("web access"), checked: permissions.webAccess, next: (value) => withClassicChatPermissions(permissions, { webAccess: value }, props.participant.kind) },
    { key: "shell", label: t("shell access"), checked: permissions.shell.enabled, next: (value) => withClassicChatPermissions(permissions, { shell: { ...permissions.shell, enabled: value } }, props.participant.kind) }
  ];
  return (
    <ChatParticipantSpecRow label={t("Permissions")}>
      <div className="chat-app-tool-permission-panel">
        <div className="chat-app-tool-permission-pills" aria-label={t("Base permissions")}>
          {toggles.map((toggle) => {
            const className = [
              "chat-app-tool-permission-pill",
              !basePermissionsLocked && toggle.checked ? "is-selected" : "",
              basePermissionsLocked ? "is-locked" : ""
            ].filter(Boolean).join(" ");
            return (
              <button
                type="button"
                key={toggle.key}
                className={className}
                aria-pressed={basePermissionsLocked ? undefined : toggle.checked}
                disabled={basePermissionsLocked}
                title={basePermissionsLocked ? lockedTitle : undefined}
                onClick={() => props.onChange(toggle.next(!toggle.checked))}
              >
                <ShieldCheckIcon className="chat-app-tool-permission-pill-icon" size={12} aria-hidden />
                {toggle.label}
              </button>
            );
          })}
        </div>
      </div>
    </ChatParticipantSpecRow>
  );
}

export function ChatParticipantInlineRequestParticipantsRow(props: {
  participant: Pick<ChatRosterChangeParticipantInput, "permissions">;
  onChange: (permissions: ChatAgentPermissions) => void;
}): JSX.Element {
  useLocale();
  const permissions = normalizeChatAgentPermissions(props.participant.permissions);
  const current = permissions.requestParticipants;
  const value = participantRequestPermissionLabel(current);
  return (
    <ChatParticipantInlineSelectRow
      label={t("Request members")}
      value={value}
      current={current}
      options={PARTICIPANT_REQUEST_PERMISSION_OPTIONS.map(({ value: id, label }) => ({ value: id, label: t(label) }))}
      onSelect={(requestParticipants) => props.onChange({ ...permissions, requestParticipants: requestParticipants as ChatParticipantRequestPermission })}
    />
  );
}

export function ChatParticipantInlineRequestCompactionRow(props: {
  participant: Pick<ChatRosterChangeParticipantInput, "permissions">;
  onChange: (permissions: ChatAgentPermissions) => void;
}): JSX.Element {
  useLocale();
  // As in Settings or Deny, for a member being added (chat-compaction-right.ts).
  const stored = normalizeChatParticipantRequestPermission(normalizeChatAgentPermissions(props.participant.permissions).requestCompaction);
  const right = useChatCompactionRight();
  return (
    <ChatParticipantInlineSelectRow
      label={t("Request compaction")}
      value={compactionRightLabel(stored, undefined, right)}
      current={compactionRightOption(stored)}
      options={COMPACTION_RIGHT_OPTIONS.map(({ value, label }) => ({ value, label: t(label) }))}
      onSelect={(requestCompaction) => props.onChange({
        ...normalizeChatAgentPermissions(props.participant.permissions),
        requestCompaction: requestCompaction as ChatParticipantRequestPermission
      })}
    />
  );
}

export function ChatParticipantInlineManageRolesParticipantsRow(props: {
  participant: Pick<ChatRosterChangeParticipantInput, "permissions">;
  roleDefaults?: ChatRoleParticipantDefaults;
  onChange: (permissions: ChatAgentPermissions) => void;
}): JSX.Element {
  useLocale();
  const permissions = normalizeChatAgentPermissions(props.participant.permissions);
  const explicit = normalizeOptionalChatParticipantRequestPermission(permissions.manageRolesParticipants);
  const roleDefault = normalizeChatRoleManagementPermission(props.roleDefaults?.manageRolesParticipants);
  const resolution = resolveChatManageRolesParticipantsPermission(roleDefault, explicit);
  const current = resolution.effective;
  return (
    <ChatParticipantInlineSelectRow
      label={t("Manage roles & members")}
      value={participantRequestPermissionLabel(resolution.effective)}
      current={current}
      options={PARTICIPANT_REQUEST_PERMISSION_OPTIONS.map(({ value: id, label }) => ({ value: id, label: t(label) }))}
      onSelect={(manageRolesParticipants) =>
        props.onChange({
          ...permissions,
          manageRolesParticipants: manageRolesParticipants as ChatParticipantRequestPermission
        })
      }
    />
  );
}

export function rosterPermissionGrantLabels(participant: ChatRosterChangeParticipantInput): string[] {
  const permissions = effectiveChatAgentPermissionsForProvider(
    participant.kind,
    normalizeChatAgentMode(participant.agentMode),
    normalizeChatAgentPermissions(participant.permissions)
  );
  const labels: string[] = [];
  if (permissions.repoRead) {
    labels.push(t("repo read"));
  }
  if (permissions.workspaceWrite) {
    labels.push(t("file editing"));
  }
  if (permissions.webAccess) {
    labels.push(t("web access"));
  }
  if (permissions.shell.enabled) {
    labels.push(t(permissions.shell.rules.length > 0 ? "shell rules" : "shell access"));
  }
  if (permissions.requestParticipants === "allow") {
    labels.push(t("request members"));
  } else if (permissions.requestParticipants === "deny") {
    labels.push(t("member requests denied"));
  }
  if (permissions.requestCompaction === "deny") labels.push(compactionRightSummary("deny", undefined, undefined));
  if (permissions.manageRolesParticipants === "allow") {
    labels.push(t("manage members"));
  } else if (permissions.manageRolesParticipants === "ask") {
    labels.push(t("manage asks"));
  } else if (permissions.manageRolesParticipants === "deny") {
    labels.push(t("management denied"));
  }
  const claudeToolCount = permissions.providerNative?.["claude-code"]?.allowedTools.length ?? 0;
  if (claudeToolCount > 0) {
    labels.push(claudeToolCount === 1 ? t("Claude tool") : t("{count} Claude tools", { count: claudeToolCount }));
  }
  return labels;
}

export function participantPermissionSummaryLabels(participant: ChatRosterChangeParticipantInput): string[] {
  const labels = rosterPermissionGrantLabels(participant);
  return labels.length > 0 ? labels : [t("No extra permissions")];
}

export function participantRequestPermissionLabel(value: ChatParticipantRequestPermission): string {
  if (value === "allow") {
    return t("Allow without approval");
  }
  if (value === "deny") {
    return t("Deny");
  }
  return t("Always ask approval");
}
