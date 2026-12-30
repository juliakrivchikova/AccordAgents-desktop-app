import type React from "react";
import { t, useLocale, type AppText, appSentence } from "@/renderer/lib/i18n";
import type { MemberRestartInProgress } from "../../../shared/memberRestart";
import { chatReasoningEffortLabel } from "../../../shared/reasoningEffort";
import type {
  AgentHealth,
  AppSettings,
  ChatParticipant,
  ChatParticipantConfig,
  ChatParticipantWatcherState
} from "../../../shared/types";
import { Avatar } from "../avatar/avatar";
import { chatParticipantDisplayName } from "../conversation/conversation-display";
import {
  avatarForChatAvatarOption,
  avatarForChatParticipant
} from "./chat-avatars";
import { chatRoleLabel } from "./chat-conversation-data";
import { ChatMemberMark } from "./chat-member-mark";
import { ChatParticipantDraftRow } from "./chat-participant-draft-row";
import { ChatParticipantMenuView } from "./chat-participant-menu-view";
import type { ChatParticipantRosterStatus } from "./chat-roster-status";
import type { ChatParticipantDraft } from "./chat-participant-drafts";
import {
  addableSavedParticipantConfigs,
  activeChatRoleConfigs,
  chatParticipantPermissionSummary,
  labelForProviderKind,
  normalizedChatDrafts,
  validateChatCliAgents,
  validateChatParticipantDrafts
} from "./chat-participant-drafts";

export type { ChatParticipantMenuViewProps } from "./chat-participant-menu-view";
export type { ChatParticipantRosterStatus } from "./chat-roster-status";
export { RosterStatusIndicator } from "./chat-roster-status";

export function ChatParticipantMenu(props: {
  participants: ChatParticipant[];
  participantHasRunById: ReadonlyMap<string, boolean>;
  settings: AppSettings;
  agents: AgentHealth[];
  draft: string;
  addParticipantDraft: ChatParticipantDraft;
  busyParticipantIds: ReadonlySet<string>;
  participantStatusById: ReadonlyMap<string, ChatParticipantRosterStatus>;
  participantWatchers?: Record<string, ChatParticipantWatcherState>;
  onDraftChange: (value: string) => void;
  onAddParticipantDraftChange: (draft: ChatParticipantDraft) => void;
  onAddParticipant: () => void;
  onAddSavedParticipant: (participant: ChatParticipantConfig) => void;
  onUpdateParticipantRuntime: (
    participantId: string,
    patch: Pick<ChatParticipant, "model" | "reasoningEffort" | "agentMode" | "permissions" | "remoteExecution" | "skipToolchainPreflight" | "autoWatch">
  ) => void;
  onCompactParticipant: (participantId: string) => void;
  onRestartParticipant: (participantId: string, stopBackgroundTasks: boolean) => Promise<boolean>;
  /** Stops waiting for a restart (its run id). */
  onStopRestart: (runId: string) => void;
  /** Members whose restart has not ended. */
  restartingById?: ReadonlyMap<string, MemberRestartInProgress>;
  onRemoveParticipant: (participantId: string) => void;
  /** Fork to new chat: a new chat whose main session is a copy of the member. */
  onForkToNewChat?: (participantId: string) => void;
  /** Why a member cannot be forked to a new chat now. */
  forkToNewChatReason?: (participant: ChatParticipant) => AppText | undefined;
  onJumpToParticipantLastMessage: (participantId: string) => void;
  /** One member's settings only, opened by this trigger (a gear by default). */
  memberId?: string;
  trigger?: React.ReactNode;
}): JSX.Element {
  useLocale();
  const existingHandles = new Set(props.participants.map((participant) => participant.handle.toLowerCase()));
  const addDraft = normalizedChatDrafts([props.addParticipantDraft]);
  const addValidation = validateChatParticipantDrafts(
    addDraft,
    activeChatRoleConfigs(props.settings),
    existingHandles,
    props.settings.chatBehaviorRules
  ) ?? validateChatCliAgents(addDraft, props.agents, props.settings.providers, props.settings.cliProviderHosts);
  const savedParticipants = addableSavedParticipantConfigs(props.settings, props.agents, existingHandles);
  const activeWatcher = props.participants.find((participant) => participant.autoWatch === true);
  const autoWatchConflictReason = activeWatcher
    ? appSentence(`Only one member can watch a chat. Turn off @${activeWatcher.handle} first.`)
    : undefined;

  return (
    <ChatParticipantMenuView
      participants={props.participants}
      participantHasRunById={props.participantHasRunById}
      draft={props.draft}
      addValidation={addValidation}
      busyParticipantIds={props.busyParticipantIds}
      participantStatusById={props.participantStatusById}
      participantWatchers={props.participantWatchers}
      savedParticipants={savedParticipants}
      hasSavedParticipantConfigs={props.settings.chatParticipantConfigs.length > 0}
      renderParticipantAvatar={(participant) => (
        <ChatMemberMark className="mini-avatar" markClassName="is-mini" avatar={avatarForChatParticipant(participant, chatParticipantDisplayName(participant))} member={participant} />
      )}
      renderSavedParticipantAvatar={(participant) => (
        <ChatMemberMark className="mini-avatar" markClassName="is-mini" avatar={avatarForChatParticipant(participant)} member={participant} />
      )}
      participantRoleLabel={(participant) => chatRoleLabel(props.settings.chatRoleConfigs, participant)}
      participantRoleArchived={(participant) => Boolean(
        props.settings.chatRoleConfigs.find((role) => role.id === participant.roleConfigId)?.archivedAt
      )}
      participantRoleDefaults={(participant) =>
        props.settings.chatRoleConfigs.find((role) => role.id === participant.roleConfigId)?.participantDefaults
      }
      savedParticipantRoleLabel={(participant) => chatRoleLabel(props.settings.chatRoleConfigs, participant)}
      savedParticipantSummary={(participant) => savedParticipantSummary(props.settings, participant, autoWatchConflictReason)}
      addParticipantEditor={(
        <ChatParticipantDraftRow
          draft={props.addParticipantDraft}
          settings={props.settings}
          agents={props.agents}
          autoWatchDisabledReason={props.addParticipantDraft.autoWatch ? autoWatchConflictReason : undefined}
          renderAvatarOption={(option) => <Avatar className="avatar-choice-preview" spec={avatarForChatAvatarOption(option)} />}
          onChange={props.onAddParticipantDraftChange}
        />
      )}
      onDraftChange={props.onDraftChange}
      onAddParticipant={props.onAddParticipant}
      onAddSavedParticipant={props.onAddSavedParticipant}
      onUpdateParticipantRuntime={props.onUpdateParticipantRuntime}
      onCompactParticipant={props.onCompactParticipant}
      onRestartParticipant={props.onRestartParticipant}
      onStopRestart={props.onStopRestart}
      restartingById={props.restartingById}
      onRemoveParticipant={props.onRemoveParticipant}
      onForkToNewChat={props.onForkToNewChat}
      forkToNewChatReason={props.forkToNewChatReason}
      onJumpToParticipantLastMessage={props.onJumpToParticipantLastMessage}
      memberId={props.memberId}
      trigger={props.trigger}
    />
  );
}

function savedParticipantSummary(settings: AppSettings, participant: ChatParticipantConfig, autoWatchConflictReason?: string): string {
  return [
    labelForProviderKind(settings.providers, participant.kind),

    participant.model,
    participant.reasoningEffort ? t("reasoning {effort}", { effort: t(chatReasoningEffortLabel(participant.reasoningEffort)) }) : "",
    participant.autoWatchEnabled ? (autoWatchConflictReason ? t("auto-watch off: watcher already set") : t("auto-watch")) : "",
    chatParticipantPermissionSummary(participant)
  ].filter(Boolean).join(" · ");
}
