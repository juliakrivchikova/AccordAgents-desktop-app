import type { ChatChoiceResponse } from "./chat-action-types";
import type { ChatAppToolApprovalRequest, ChatClaudePlanDecision, ChatUserQuestionAnswers, ChatAppToolApprovalScope } from "../../shared/types";
import { startChatAccordRequest, type StartChatAccordOptions } from "./new-chat-start";
import { errorText, mergeProgressIntoConversation } from "../components/review/review-conversation-data";
import { upsertConversationSummary } from "./conversation-summaries";
import type { AppState } from "./app-state";
import type { ConversationActions } from "./use-conversation-actions";
import type { ChatActionShared } from "./chat-action-shared";

export function createChatResponseActions(state: AppState, conversationActions: ConversationActions, shared: ChatActionShared) {
  const { updateIfStillOpen, runBusyChatAction } = shared;

  async function respondToChatMentions(sourceMessageId: string, targetParticipantIds: string[], approve: boolean, continueRequester = false): Promise<void> {
    await runBusyChatAction("Mention approval run cancelled.", async (runId) => {
      const openRequest = state.openConversationRequestRef.current;
      const result = await window.consensus.respondToChatMentions({
        conversationId: state.conversation!.id,
        sourceMessageId,
        targetParticipantIds,
        approve,
        continueRequester,
        runId
      });
      updateIfStillOpen(result.conversation, runId);
      if (state.openConversationRequestRef.current === openRequest) state.setWarnings(result.warnings);
      await conversationActions.refreshConversations();
    });
  }

  async function toggleChatReaction(messageId: string, emoji: string): Promise<void> {
    if (!state.conversation || state.conversation.kind !== "chat") return;
    state.setError(undefined);
    try {
      const saved = await window.consensus.toggleChatReaction({ conversationId: state.conversation.id, messageId, emoji });
      if (saved) {
        updateIfStillOpen(saved);
        state.setSummaries((current) => upsertConversationSummary(current, saved));
      }
    } catch (caught) {
      state.setError(errorText(caught));
    }
  }

  // The note goes from the chat on every device: the main process removes it
  // and the chat's next update shows it gone.
  async function dismissTurnFinishedNote(messageId: string): Promise<void> {
    if (!state.conversation || state.conversation.kind !== "chat") return;
    state.setError(undefined);
    try {
      await window.consensus.dismissTurnFinishedNote({ conversationId: state.conversation.id, messageId });
    } catch (caught) {
      state.setError(errorText(caught));
    }
  }

  async function respondToChatChoice(sourceMessageId: string, choiceId: string, response: ChatChoiceResponse): Promise<void> {
    await runBusyChatAction("Choice response cancelled.", async (runId) => {
      const openRequest = state.openConversationRequestRef.current;
      const result = await window.consensus.respondToChatChoice({
        conversationId: state.conversation!.id,
        sourceMessageId,
        choiceId,
        ...response,
        runId
      });
      updateIfStillOpen(result.conversation, runId);
      if (state.openConversationRequestRef.current === openRequest) state.setWarnings(result.warnings);
      await conversationActions.refreshConversations();
    });
  }

  async function respondToChatAppToolApproval(approvalId: string, approve: boolean, scope?: ChatAppToolApprovalScope, draftOverride?: ChatAppToolApprovalRequest,
    codexDecisionId?: string, planDecision?: ChatClaudePlanDecision, questionAnswers?: ChatUserQuestionAnswers,
    signInCallbackUrl?: string): Promise<void> {
    if (!state.conversation || state.conversation.kind !== "chat") return;
    state.setError(undefined);
    try {
      const saved = await window.consensus.respondToChatAppToolApproval({ conversationId: state.conversation.id, approvalId, approve, scope, draftOverride, codexDecisionId, planDecision, questionAnswers, signInCallbackUrl });
      const [nextSettings] = await Promise.all([window.consensus.getSettings(), conversationActions.refreshConversations()]);
      state.setSettings(nextSettings);
      if (saved) updateIfStillOpen(saved);
    } catch (caught) {
      state.setError(errorText(caught));
    }
  }

  async function startChatAccord(options: StartChatAccordOptions): Promise<boolean> {
    if (!state.conversation || state.conversation.kind !== "chat") return false;
    state.setError(undefined);
    state.setWarnings([]);
    try {
      const result = await window.consensus.startChatAccord(startChatAccordRequest(state.conversation.id, options));
      const saved = await window.consensus.getConversation(state.conversation.id);
      if (saved) {
        state.setConversation((current) =>
          current?.id === saved.id
            ? mergeProgressIntoConversation(saved, state.progressLogRef.current.filter((item) => item.runId === result.runId))
            : current
        );
        state.setSummaries((current) => upsertConversationSummary(current, saved));
      }
      await conversationActions.refreshConversations();
      return true;
    } catch (caught) {
      state.setError(errorText(caught));
      return false;
    }
  }

  return { respondToChatMentions, toggleChatReaction, dismissTurnFinishedNote, respondToChatChoice, respondToChatAppToolApproval, startChatAccord };
}
