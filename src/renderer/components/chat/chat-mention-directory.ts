import { formatContextUsageLabel } from "../../../shared/agentContext";
import { t } from "@/renderer/lib/i18n";
import { chatReasoningEffortLabel } from "../../../shared/reasoningEffort";
import type {
  AgentContextUsage,
  ChatParticipant,
  ChatParticipantSession,
  ChatProviderKind,
  ChatRoleConfig
} from "../../../shared/types";
import type { ParticipantProfile } from "../content/participant-hover-card";
import { chatParticipantDisplayName } from "../conversation/conversation-display";
import { avatarForChatParticipant } from "./chat-avatars";
import { chatParticipantPermissionSummary } from "./chat-participant-drafts";
import type { ChatCompactionRight } from "./chat-compaction-right";
import { displayChatRoleLabel } from "./chat-role-labels";

export function chatRoleLabel(roles: ChatRoleConfig[], participant: Pick<ChatParticipant, "roleConfigId">): string {
  return displayChatRoleLabel(
    roles.find((role) => role.id === participant.roleConfigId),
    participant.roleConfigId
  );
}

export function chatMentionDirectory(
  participants: ChatParticipant[],
  roles: ChatRoleConfig[],
  sessions: Map<string, ChatParticipantSession>,
  contextUsage: Map<string, AgentContextUsage>,
  /** The chat's switch and her card answers: a member's Mode says when her
   *  answer on its own card stands over the switch (the User, 2026-12-03). */
  compaction?: ChatCompactionRight
): Map<string, ParticipantProfile> {
  const directory = new Map<string, ParticipantProfile>();
  for (const participant of participants) {
    const providerValue = [
      participantProviderLabel(participant.kind, participant.hostLabel),
      participant.model,
      participant.reasoningEffort ? t("reasoning {effort}", { effort: t(chatReasoningEffortLabel(participant.reasoningEffort)) }) : ""
    ].filter(Boolean).join(" · ");
    const rows: ParticipantProfile["rows"] = [
      { label: t("Role"), value: chatRoleLabel(roles, participant) },
      { label: t("Provider"), value: providerValue },
      { label: t("Mode"), value: t(chatParticipantPermissionSummary(participant, compaction)) }
    ];
    const usage = contextUsage.get(participant.id);
    if (usage) {
      rows.push({ label: t("Context"), value: t(formatContextUsageLabel(usage)) });
    }
    directory.set(participant.handle.toLowerCase(), {
      participantId: participant.id,
      handle: chatParticipantDisplayName(participant),
      rows,
      sessionId: sessions.get(participant.id)?.sessionId,
      avatar: avatarForChatParticipant(participant),
      provider: { kind: participant.kind, hostLabel: participant.hostLabel }
    });
  }
  return directory;
}

export function providerLabel(providerKind: ChatProviderKind): string {
  return providerKind === "codex-cli" ? "Codex" : providerKind === "gemini-cli" ? "Gemini" : providerKind === "grok-cli" ? "Grok" : "Claude";
}

/** `hostLabel` is the added provider's name when the member runs through one. */
export function participantProviderLabel(providerKind: ChatProviderKind, hostLabel?: string): string {
  if (hostLabel?.trim()) {
    return hostLabel.trim();
  }
  if (providerKind === "codex-cli") {
    return "Codex CLI";
  }
  if (providerKind === "gemini-cli") {
    return "Gemini CLI";
  }
  if (providerKind === "grok-cli") {
    return "Grok Build";
  }
  return "Claude Code";
}
