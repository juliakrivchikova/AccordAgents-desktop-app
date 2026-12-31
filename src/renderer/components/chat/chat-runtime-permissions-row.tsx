import { FileTextIcon, GlobeIcon, PencilSimpleIcon, TerminalIcon } from "@phosphor-icons/react";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";

import { normalizeChatAgentPermissions } from "../../../shared/agentPermissions";
import { t, useLocale } from "@/renderer/lib/i18n";
import { withClassicChatPermissions } from "../../../shared/chatAccessModes";
import type { ChatAgentPermissions, ChatParticipant } from "../../../shared/types";

export function PermissionsToggleRow(props: {
  participant: ChatParticipant;
  disabled: boolean;
  onChange: (permissions: ChatAgentPermissions) => void;
}): JSX.Element {
  useLocale();
  const permissions = normalizeChatAgentPermissions(props.participant.permissions);
  // Classic toggles mean what they say: a CLI mode chosen in the picker ends.
  function set(patch: Partial<ChatAgentPermissions>): void {
    props.onChange(withClassicChatPermissions(permissions, patch, props.participant.kind));
  }
  const toggles: Array<{ key: string; label: string; icon: PhosphorIcon; checked: boolean; onChange: (value: boolean) => void }> = [
    { key: "read", label: t("Read Files"), icon: FileTextIcon, checked: permissions.repoRead, onChange: (value) => set({ repoRead: value }) },
    { key: "edit", label: t("Edit Files"), icon: PencilSimpleIcon, checked: permissions.workspaceWrite, onChange: (value) => set({ workspaceWrite: value }) },
    { key: "shell", label: t("Run Shell"), icon: TerminalIcon, checked: permissions.shell.enabled, onChange: (value) => set({ shell: { ...permissions.shell, enabled: value } }) },
    { key: "web", label: t("Access Web"), icon: GlobeIcon, checked: permissions.webAccess, onChange: (value) => set({ webAccess: value }) }
  ];
  return (
    <div className="chat-rt-perms">
      {toggles.map((toggle) => {
        const Icon = toggle.icon;
        return (
        <button
          type="button"
          className={`chat-rt-perm-chip${toggle.checked ? " is-on" : ""}`}
          aria-pressed={toggle.checked}
          disabled={props.disabled}
          key={toggle.key}
          onClick={() => toggle.onChange(!toggle.checked)}
        >
          <Icon size={13} aria-hidden />
          <span>{toggle.label}</span>
        </button>
        );
      })}
    </div>
  );
}
