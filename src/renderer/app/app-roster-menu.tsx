import type { ChatParticipant } from "../../shared/types";
import { ChatParticipantMenu } from "../components/chat/chat-participant-menu";
import { defaultChatParticipantDraft } from "../components/chat/chat-participant-drafts";
import { restartingMembers } from "../../shared/memberRestart";
import * as React from "react";
import type { AppState } from "./app-state";
import type { ConversationActions } from "./use-conversation-actions";
import type { ChatActions } from "./chat-action-types";
import type { useAppViewModel } from "./use-app-view-model";

export function AppRosterMenu({ state, view, conversationActions, chatActions, forkToNewChat, forkToNewChatReason, memberId, trigger }: {
  state: AppState;
  view: ReturnType<typeof useAppViewModel>;
  conversationActions: ConversationActions;
  chatActions: ChatActions;
  forkToNewChat: (participantId: string) => void;
  forkToNewChatReason: (participant: ChatParticipant) => string | undefined;
  memberId?: string;
  trigger?: React.ReactNode;
}): JSX.Element | null {
  if (!view.activeChatConversation) return null;
  return (
    <ChatParticipantMenu
      participants={view.activeChatParticipants}
      participantHasRunById={view.participantHasRunById}
      settings={state.settings}
      agents={state.agents}
      draft={state.chatMessageDraft}
      addParticipantDraft={state.chatAddParticipantDraft ?? defaultChatParticipantDraft(state.settings)}
      busyParticipantIds={view.busyParticipantIds}
      participantStatusById={view.participantStatusById}
      participantWatchers={view.activeChatConversation.metadata.participantWatchers}
      onDraftChange={state.setChatMessageDraft}
      onAddParticipantDraftChange={state.setChatAddParticipantDraft}
      onAddParticipant={() => void chatActions.addChatParticipant()}
      onAddSavedParticipant={(participant) => void chatActions.addSavedChatParticipant(participant)}
      onUpdateParticipantRuntime={(participantId, patch) => chatActions.updateChatParticipantRuntime(participantId, patch)}
      onCompactParticipant={(participantId) => void chatActions.compactChatParticipant(participantId)}
      onRestartParticipant={(participantId, stopBackgroundTasks) => chatActions.restartChatParticipant(participantId, stopBackgroundTasks)}
      onStopRestart={(runId) => void window.consensus.cancelReview(runId)}
      restartingById={restartingMembers(state.progressLog)}
      onRemoveParticipant={(participantId) => void chatActions.removeChatParticipant(participantId)}
      onForkToNewChat={forkToNewChat}
      forkToNewChatReason={forkToNewChatReason}
      onJumpToParticipantLastMessage={conversationActions.jumpToParticipantLastMessage}
      memberId={memberId}
      trigger={trigger}
    />
  );
}
