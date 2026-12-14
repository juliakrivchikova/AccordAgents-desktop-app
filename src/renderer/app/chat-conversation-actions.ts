import { clearChatSlotPanel } from "../components/chat/chat-right-panel-store";
import { errorText } from "../components/review/review-conversation-data";
import { upsertConversationSummary, withPinnedState } from "./conversation-summaries";
import { persistLastViewedAt } from "./storage";
import type { AppState } from "./app-state";
import type { ConversationActions } from "./use-conversation-actions";
import type { ChatActionShared } from "./chat-action-shared";

export function createChatConversationActions(state: AppState, conversationActions: ConversationActions, shared: ChatActionShared) {

  /** Renames the open chat, members running or not. The answer is only the
   *  chat's name, never its messages: an open chat keeps what it shows, a
   *  member's live reply included (the save's own update brings the rest, as
   *  for the pin). */
  async function renameChatConversation(title: string): Promise<boolean> {
    if (!state.conversation || state.conversation.kind !== "chat") return false;
    const conversationId = state.conversation.id;
    state.setError(undefined);
    try {
      const saved = await window.consensus.renameChatConversation({ conversationId, title });
      if (!saved) {
        state.setError("Chat was not found.");
        return false;
      }
      state.setConversation((current) => (current?.id === conversationId ? { ...current, title: saved.title } : current));
      state.setSummaries((current) => current.map((summary) => summary.id === conversationId ? { ...summary, title: saved.title } : summary));
      return true;
    } catch (caught) {
      state.setError(errorText(caught));
      return false;
    }
  }

  async function setChatArchived(conversationId: string, archived: boolean): Promise<void> {
    state.setError(undefined);
    try {
      const saved = await window.consensus.setChatArchived({ conversationId, archived });
      if (!saved) {
        state.setError("Chat was not found.");
        return;
      }
      state.setConversation((current) => (current?.id === conversationId ? saved : current));
      state.setSummaries((current) => upsertConversationSummary(current, saved));
    } catch (caught) {
      state.setError(errorText(caught));
    }
  }

  /** Pins or unpins a chat. The list shows it at once; only the chat's pin
   *  state is taken from the answer, never its messages (an open chat keeps
   *  what it shows, its runs included). A failure puts the row back. */
  async function setChatPinned(conversationId: string, pinned: boolean): Promise<void> {
    state.setError(undefined);
    const previous = state.summaries.find((summary) => summary.id === conversationId);
    const at = new Date().toISOString();
    state.setSummaries((current) => current.map((summary) => summary.id === conversationId ? withPinnedState(summary, pinned, at) : summary));
    try {
      const saved = await window.consensus.setChatPinned({ conversationId, pinned });
      if (!saved) {
        throw new Error("Chat was not found.");
      }
      const savedPinned = saved.pinned;
      const savedAt = saved.pinnedAt ?? at;
      state.setSummaries((current) => current.map((summary) => summary.id === conversationId ? withPinnedState(summary, savedPinned, savedAt) : summary));
      state.setConversation((current) => {
        if (current?.id !== conversationId) return current;
        const metadata = { ...current.metadata };
        if (savedPinned) {
          metadata.pinned = true;
          metadata.pinnedAt = savedAt;
        } else {
          delete metadata.pinned;
          delete metadata.pinnedAt;
        }
        return { ...current, metadata };
      });
    } catch (caught) {
      if (previous) {
        const wasPinned = previous.pinned === true;
        const wasAt = previous.pinnedAt ?? at;
        state.setSummaries((current) => current.map((summary) => summary.id === conversationId ? withPinnedState(summary, wasPinned, wasAt) : summary));
      }
      state.setError(errorText(caught));
    }
  }

  async function deleteChatConversation(conversationId: string): Promise<void> {
    state.setError(undefined);
    try {
      const deleted = await window.consensus.deleteChatConversation({ conversationId });
      if (!deleted) {
        throw new Error("Chat was not found.");
      }
      const wasActive = state.conversation?.id === conversationId;
      state.clearChatMessageDraft(conversationId);
      clearChatSlotPanel(conversationId);
      state.setUnreadConversationIds((current) => {
        const next = new Set(current);
        next.delete(conversationId);
        return next;
      });
      // Keep a revision tombstone until outstanding list reads finish, so an
      // older refresh cannot put the deleted chat back into the sidebar.
      state.activityRevisionByConversationRef.current = {
        ...state.activityRevisionByConversationRef.current,
        [conversationId]: (state.activityRevisionByConversationRef.current[conversationId] ?? 0) + 1
      };
      const { [conversationId]: _removedLastViewed, ...remainingLastViewed } = state.lastViewedAtRef.current;
      state.lastViewedAtRef.current = remainingLastViewed;
      persistLastViewedAt(remainingLastViewed);
      state.setSummaries((current) => current.filter((summary) => summary.id !== conversationId));
      if (wasActive) {
        await conversationActions.newChatSession();
      }
    } catch (caught) {
      state.setError(errorText(caught));
      throw caught;
    }
  }

  return { renameChatConversation, setChatArchived, setChatPinned, deleteChatConversation };
}
