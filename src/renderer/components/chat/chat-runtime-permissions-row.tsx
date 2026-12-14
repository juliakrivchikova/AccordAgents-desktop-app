import { FileTextIcon, GlobeIcon, PencilSimpleIcon, TerminalIcon } from "@phosphor-icons/react";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";

import { normalizeChatAgentPermissions } from "../../../shared/agentPermissions";
import { withClassicChatPermissions } from "../../../shared/chatAccessModes";
import type { ChatAgentPermissions, ChatParticipant } from "../../../shared/types";

export function PermissionsToggleRow(props: {
  participant: ChatParticipant;
  disabled: boolean;
  onChange: (permissions: ChatAgentPermissions) => void;
}): JSX.Element {
  const permissions = normalizeChatAgentPermissions(props.participant.permissions);
  // Classic toggles mean what they say: a CLI mode chosen in the picker ends.
  function set(patch: Partial<ChatAgentPermissions>): void {
    props.onChange(withClassicChatPermissions(permissions, patch, props.participant.kind));
  }
  const toggles: Array<{ label: string; icon: PhosphorIcon; checked: boolean; onChange: (value: boolean) => void }> = [
    { label: "Read Files", icon: FileTextIcon, checked: permissions.repoRead, onChange: (value) => set({ repoRead: value }) },
    { label: "Edit Files", icon: PencilSimpleIcon, checked: permissions.workspaceWrite, onChange: (value) => set({ workspaceWrite: value }) },
    { label: "Run Shell", icon: TerminalIcon, checked: permissions.shell.enabled, onChange: (value) => set({ shell: { ...permissions.shell, enabled: value } }) },
    { label: "Access Web", icon: GlobeIcon, checked: permissions.webAccess, onChange: (value) => set({ webAccess: value }) }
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
          key={toggle.label}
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
