import type { ChatParticipant } from "../../shared/types";
import { ChatParticipantMenu } from "../components/chat/chat-participant-menu";
import { defaultChatParticipantDraft } from "../components/chat/chat-participant-drafts";
import { chatDraftKey, draftKey, isEmptyDraftText, useStoredDraft } from "./composer-draft-store";
import { useRestartingMembers } from "./progress-store";
import * as React from "react";
import type { AppState } from "./app-state";
import type { ConversationActions } from "./use-conversation-actions";
import type { ChatActions } from "./chat-action-types";
import type { useAppViewModel } from "./use-app-view-model";
import type { AppText } from "../lib/i18n";

export function AppRosterMenu({ state, view, conversationActions, chatActions, forkToNewChat, forkToNewChatReason, memberId, trigger }: {
  state: AppState;
  view: ReturnType<typeof useAppViewModel>;
  conversationActions: ConversationActions;
  chatActions: ChatActions;
  forkToNewChat: (participantId: string) => void;
  forkToNewChatReason: (participant: ChatParticipant) => AppText | undefined;
  memberId?: string;
  trigger?: React.ReactNode;
}): JSX.Element | null {
  const conversationId = view.activeChatConversation?.id;
  const [draft, setDraft] = useStoredDraft<string>(
    conversationId === undefined ? undefined : draftKey("text", chatDraftKey(conversationId)),
    "",
    isEmptyDraftText
  );
  const restartingById = useRestartingMembers();
  if (!view.activeChatConversation) return null;
  return (
    <ChatParticipantMenu
      participants={view.activeChatParticipants}
      participantHasRunById={view.participantHasRunById}
      settings={state.settings}
      agents={state.agents}
      draft={draft}
      addParticipantDraft={state.chatAddParticipantDraft ?? defaultChatParticipantDraft(state.settings)}
      busyParticipantIds={view.busyParticipantIds}
      participantStatusById={view.participantStatusById}
      participantWatchers={view.activeChatConversation.metadata.participantWatchers}
      onDraftChange={setDraft}
      onAddParticipantDraftChange={state.setChatAddParticipantDraft}
      onAddParticipant={() => void chatActions.addChatParticipant()}
      onAddSavedParticipant={(participant) => void chatActions.addSavedChatParticipant(participant)}
      onUpdateParticipantRuntime={(participantId, patch) => chatActions.updateChatParticipantRuntime(participantId, patch)}
      onCompactParticipant={(participantId) => void chatActions.compactChatParticipant(participantId)}
      onRestartParticipant={(participantId, stopBackgroundTasks) => chatActions.restartChatParticipant(participantId, stopBackgroundTasks)}
      onStopRestart={(runId) => void window.consensus.cancelReview(runId)}
      restartingById={restartingById}
      onRemoveParticipant={(participantId) => void chatActions.removeChatParticipant(participantId)}
      onForkToNewChat={forkToNewChat}
      forkToNewChatReason={forkToNewChatReason}
      onJumpToParticipantLastMessage={conversationActions.jumpToParticipantLastMessage}
      memberId={memberId}
      trigger={trigger}
    />
  );
}
