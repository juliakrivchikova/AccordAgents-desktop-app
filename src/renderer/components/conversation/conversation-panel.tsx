import { useCallback, useRef } from "react";
import { ChatConversationView } from "../chat/chat-conversation-view";
import { ChatMessageForkContext, type ChatMessageFork } from "../chat/chat-message-fork";
import type { MainSessionActions } from "../chat/chat-view-switch";
import { EmptyState } from "../primitives";
import { ArchivedConversationView } from "./archived-conversation-view";
import { LoadingBar } from "@/components/ui/loading-bar";
import { t, useLocale, type AppText } from "@/renderer/lib/i18n";
import type { CancelReviewOptions } from "../../../shared/types";
import type { AppState } from "../../app/app-state";
import type { ConversationActions } from "../../app/use-conversation-actions";
import type { ChatActions } from "../../app/use-chat-actions";
import type { SettingsActions } from "../../app/use-settings-actions";
import type { useAppViewModel } from "../../app/use-app-view-model";
import type { ArtifactsState } from "../artifacts/use-artifacts";

type AppViewModel = ReturnType<typeof useAppViewModel>;

/** React 18 has no typed `inert`; the attribute is passed through as is. */
const INERT = { inert: "" } as Record<string, string>;
const stopChatRun = (runId: string, options?: CancelReviewOptions): void => { void window.consensus.cancelReview(runId, options); };
const sendNowChatRun = (runId: string, waitingRunId?: string): void => { void window.consensus.sendNowChatRun(runId, waitingRunId); };

export interface ConversationPanelProps {
  state: AppState;
  view: AppViewModel;
  conversationActions: ConversationActions;
  chatActions: ChatActions;
  settingsActions: SettingsActions;
  accordDisabledReason?: AppText;
  /** Accord needs one more agent: its button opens the Agents list. */
  accordNeedsAgent?: boolean;
  onOpenAccord: () => void;
  /** The sessions view: a member's … actions (its session's header), and
   *  its controls under its composer. */
  renderMemberSettings?: (participantId: string) => React.ReactNode;
  renderMemberChip?: (participantId: string) => React.ReactNode;
  /** The main session's … actions, in the chat title's menu. */
  mainSessionActions?: MainSessionActions;
  topBar?: React.ReactNode;
  artifacts: ArtifactsState;
  /** Fork from here under the open chat's messages. */
  messageFork?: ChatMessageFork;
}

export function ConversationPanel({
  state,
  view,
  conversationActions,
  chatActions,
  settingsActions,
  accordDisabledReason,
  accordNeedsAgent,
  onOpenAccord,
  renderMemberSettings,
  renderMemberChip,
  mainSessionActions,
  topBar,
  artifacts,
  messageFork
}: ConversationPanelProps): JSX.Element | null {
  useLocale();
  const jumpToParticipantLastMessageRef = useRef(conversationActions.jumpToParticipantLastMessage);
  jumpToParticipantLastMessageRef.current = conversationActions.jumpToParticipantLastMessage;
  const stableJumpToParticipantLastMessage = useCallback(
    (participantId: string) => jumpToParticipantLastMessageRef.current(participantId),
    []
  );
  if (!view.hasResultContext) {
    return null;
  }
  // Opening another chat keeps the one on screen until the new one is in,
  // with a thin line under its header if that takes a while; no loading card
  // (the User, 2026-11-22). Meanwhile the old chat takes no clicks, keys or
  // focus: nothing done there could land on the chat being opened.
  const leaving = view.isOpeningConversation && Boolean(state.conversation);
  return (
    <section className={`conversation-panel ${view.conversationKind === "chat" ? "chat-conversation-panel" : ""}`}
      {...(leaving ? INERT : {})}>
      {view.isOpeningConversation && (
        <LoadingBar label={t("Loading chat")} className={leaving ? "top-[calc(var(--app-header-height)_-_1px)]" : undefined} delayMs={leaving ? undefined : 0} />
      )}
      {view.isOpeningConversation && !state.conversation ? null : view.conversationKind === "chat" && state.conversation ? (
        <ChatMessageForkContext.Provider value={messageFork}>
        <ChatConversationView
          // One view per chat: nothing it holds (a draft image, a scroll
          // position) carries over to the next chat opened.
          key={state.conversation.id}
          conversation={state.conversation}
          topBar={topBar}
          settings={state.settings}
          artifacts={artifacts}
          isRunning={view.conversationRunning}
          participantStatusById={view.participantStatusById}
          hasOlderMessages={Boolean(state.messagePage?.hasMoreBefore)}
          olderMessagesLoading={state.olderMessagesLoading}
          onLoadOlderMessages={() => void conversationActions.loadOlderConversationMessages()}
          onLoadMessagePageForMessage={conversationActions.loadConversationMessagePageForMessage}
          messageFocusRequest={state.chatMessageFocusRequest}
          onSend={(repoFileMentions, imageAttachments, skillMentions, content, targetParticipantIds, fileAttachments) =>
            chatActions.sendChatMessage({ content, repoFileMentions, imageAttachments, fileAttachments, skillMentions, targetParticipantIds, fromMainComposer: true })}
          onSendToMember={(request) => chatActions.sendChatMessage(request)}
          onChatViewError={state.setError}
          onChatViewWarnings={state.setWarnings}
          accordDisabledReason={accordDisabledReason}
          accordNeedsAgent={accordNeedsAgent}
          onOpenAccord={onOpenAccord}
          renderMemberSettings={renderMemberSettings}
          renderMemberChip={renderMemberChip}
          mainSessionActions={mainSessionActions}
          onSendThread={(rootMessage, content, repoFileMentions, imageAttachments, skillMentions, fileAttachments) => chatActions.sendChatMessage({
            content,
            skillMentions,
            repoFileMentions,
            imageAttachments,
            fileAttachments,
            threadId: rootMessage.metadata?.threadId ?? rootMessage.id,
            parentMessageId: rootMessage.id,
            chatThreadRootId: rootMessage.id
          })}
          onApproveMentions={(sourceMessageId, targetParticipantIds, continueRequester) =>
            void chatActions.respondToChatMentions(sourceMessageId, targetParticipantIds, true, continueRequester)
          }
          onRejectMentions={(sourceMessageId, targetParticipantIds) =>
            void chatActions.respondToChatMentions(sourceMessageId, targetParticipantIds, false)
          }
          onRespondToChoice={(sourceMessageId, choiceId, response) => chatActions.respondToChatChoice(sourceMessageId, choiceId, response)}
          onToggleReaction={(messageId, emoji) => void chatActions.toggleChatReaction(messageId, emoji)}
          onDismissTurnFinishedNote={(messageId) => void chatActions.dismissTurnFinishedNote(messageId)}
          onRespondToAppToolApproval={chatActions.respondToChatAppToolApproval}
          onCompactParticipant={(participantId) => chatActions.compactChatParticipant(participantId)}
          onStopRun={stopChatRun}
          onSendNow={sendNowChatRun}
          onJumpToParticipantLastMessage={stableJumpToParticipantLastMessage}
        />
        </ChatMessageForkContext.Provider>
      ) : state.conversation ? (
        // A record of the old review and plan modes: read only.
        <ArchivedConversationView
          key={state.conversation.id}
          conversation={state.conversation}
          hasOlderMessages={Boolean(state.messagePage?.hasMoreBefore)}
          olderMessagesLoading={state.olderMessagesLoading}
          onLoadOlderMessages={() => void conversationActions.loadOlderConversationMessages()}
        />
      ) : (
        <EmptyState>
          <EmptyState.Title>{t("No conversation selected")}</EmptyState.Title>
        </EmptyState>
      )}
    </section>
  );
}
