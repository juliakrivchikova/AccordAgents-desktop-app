import { ShieldCheckIcon } from "@phosphor-icons/react";
import type { ChatAppToolApproval, ChatRoleConfig, ChatRosterChangeOperation, ChatRosterChangeParticipantInput } from "../../../shared/types";
import { t, useLocale } from "@/renderer/lib/i18n";
import { chatParticipantDisplayName, chatParticipantReference } from "../conversation/conversation-display";
import { chatReasoningEffortLabel } from "../../../shared/reasoningEffort";
import { avatarForChatParticipant } from "./chat-avatars";
import { ChatMemberMark, useChatSessionsPresentation } from "./chat-member-mark";
import { participantProviderLabel } from "./chat-conversation-data";
import { rosterPermissionGrantLabels } from "./chat-participant-config-panel";
import { displayChatRoleLabel } from "./chat-role-labels";
import { useSessionsViewLabel, useSessionsViewText } from "./chat-sessions-links";

export function rosterApprovalQuestion(approval: ChatAppToolApproval, added: ChatRosterChangeOperation[]): string {
  const requester = chatParticipantReference(approval.requesterHandle);
  return added.length === 1
    ? t("{requester} wants to add a member to this chat", { requester })
    : t("{requester} wants to add members to this chat", { requester });
}

export function RosterApprovalTitle({ requesterHandle, added }: { requesterHandle: string; added: ChatRosterChangeOperation[] }): JSX.Element {
  useLocale();
  const appText = useSessionsViewText();
  const requester = useSessionsViewLabel()(chatParticipantReference(requesterHandle));
  const rest = added.length === 1 ? t("wants to add a member to this chat") : t("wants to add members to this chat");
  // The sessions view names the main session by nothing: the sentence has
  // no subject then.
  if (!requester) return <>{appText(`@${requesterHandle.replace(/^@/, "")} ${rest}`)}</>;
  return (
    <>
      <span className="chat-app-tool-approval-title-handle">{requester}</span>{" "}
      {rest}
    </>
  );
}

export function ChatAppToolRosterOperation({ operation, roles }: { operation: ChatRosterChangeOperation; roles: ChatRoleConfig[] }): JSX.Element {
  useLocale();
  const participant = operation.participant;
  const label = chatParticipantDisplayName(participant);
  // The sessions view names no handles: a member being added (it has no task
  // yet) is its role, else its provider.
  const sessions = useChatSessionsPresentation();
  const shownLabel = sessions ? roleLabelForRosterParticipant(participant, roles) || participantProviderLabel(participant.kind) : label;
  const details = [
    participantProviderLabel(participant.kind),
    participant.model,
    participant.reasoningEffort ? t("reasoning {effort}", { effort: t(chatReasoningEffortLabel(participant.reasoningEffort)) }) : "",
    roleLabelForRosterParticipant(participant, roles)
  ].filter(Boolean);
  const avatar = avatarForChatParticipant(
    {
      id: participant.handle,
      handle: participant.handle,
      kind: participant.kind,
      avatarId: participant.avatarId
    },
    label
  );

  return (
    <div className="chat-app-tool-roster-participant">
      <ChatMemberMark className="chat-app-tool-roster-avatar" markClassName="is-large" avatar={avatar} member={participant} />
      <div className="chat-app-tool-roster-participant-info">
        <strong>{shownLabel}</strong>
        <span>{(sessions ? details.filter((detail) => detail !== shownLabel) : details).join(" · ")}</span>
      </div>
    </div>
  );
}

export function ChatAppToolRosterPermissionEnvelope({ operations }: { operations: ChatRosterChangeOperation[] }): JSX.Element | null {
  useLocale();
  const labels = uniqueLabels(operations.flatMap((operation) => rosterPermissionGrantLabels(operation.participant)));
  if (labels.length === 0) {
    return null;
  }
  return (
    <div className="chat-app-tool-roster-envelope">
      <span className="chat-app-tool-roster-envelope-label">{t("Permission envelope on join")}</span>
      <div className="chat-app-tool-roster-grants">
        {labels.map((label) => (
          <span className="chat-app-tool-roster-grant" key={label}>
            <ShieldCheckIcon size={12} aria-hidden />
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function roleLabelForRosterParticipant(participant: ChatRosterChangeParticipantInput, roles: ChatRoleConfig[]): string {
  return displayChatRoleLabel(
    roles.find((role) => role.id === participant.roleConfigId),
    participant.roleConfigId
  );
}

export function uniqueLabels<Label extends string>(labels: Label[]): Label[] {
  const seen = new Set<string>();
  return labels.filter((label) => {
    if (seen.has(label)) {
      return false;
    }
    seen.add(label);
    return true;
  });
}

export function wordCount(value: string): number {
  return value.trim().split(/\s+/).filter(Boolean).length;
}
