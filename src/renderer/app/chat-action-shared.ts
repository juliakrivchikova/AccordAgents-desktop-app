import type { Conversation } from "../../shared/types";
import { errorText, mergeProgressIntoConversation } from "./conversation-helpers";
import { conversationTimeValue } from "./conversation-summaries";
import { persistLastViewedAt } from "./storage";
import type { AppState } from "./app-state";

export interface ChatActionShared {
  markOwnChatSeen: (conversation: Conversation) => void;
  updateIfStillOpen: (conversation: Conversation, runId?: string) => void;
  refreshPersistedProviderPreference: () => Promise<void>;
  runBusyChatAction: (cancelWarning: string, action: (runId: string) => Promise<void>) => Promise<void>;
}

/** The helpers the chat actions share, over the app state. */
export function createChatActionShared(state: AppState): ChatActionShared {
  /** A chat she made herself (New chat, a fork) is no news to her, wherever
   *  she is by the time it is made: what it holds then counts as seen, so
   *  the list shows no unread dot for it (the app announces the chat while
   *  it is made, before it is on screen). What comes after (a member's
   *  reply) still is news. */
  function markOwnChatSeen(conversation: Conversation): void {
    const seen = state.lastViewedAtRef.current[conversation.id];
    if (!seen || conversationTimeValue(conversation.updatedAt) > conversationTimeValue(seen)) {
      state.lastViewedAtRef.current = { ...state.lastViewedAtRef.current, [conversation.id]: conversation.updatedAt };
      persistLastViewedAt(state.lastViewedAtRef.current);
    }
    state.setUnreadConversationIds((current) => {
      if (!current.has(conversation.id)) return current;
      const next = new Set(current);
      next.delete(conversation.id);
      return next;
    });
  }

  // An answer can take seconds to come back, and by then the User may be in
  // another chat. It updates its own chat only
  // while that chat is still the one loaded, and never brings it back on
  // screen: answering a card and moving on used to throw the User back to the
  // card's chat once the answer landed. Nor does it undo what the chat's own
  // updates brought meanwhile: a connector connected right after Done kept
  // saying "Reconnecting" for good.
  function updateIfStillOpen(conversation: Conversation, runId?: string): void {
    state.setConversation((current) => {
      if (current?.id !== conversation.id) return current;
      if (conversationTimeValue(current.updatedAt) > conversationTimeValue(conversation.updatedAt)) return current;
      return runId
        ? mergeProgressIntoConversation(conversation, state.progressLogRef.current.filter((item) => item.runId === runId))
        : conversation;
    });
  }

  async function refreshPersistedProviderPreference(): Promise<void> {
    try {
      state.setSettings(await window.consensus.getSettings());
    } catch {
      // A successful chat turn remains successful if the preference refresh fails.
    }
  }

  async function runBusyChatAction(cancelWarning: string, action: (runId: string) => Promise<void>): Promise<void> {
    if (!state.conversation || state.conversation.kind !== "chat") return;
    const runId = crypto.randomUUID();
    state.setError(undefined);
    state.setWarnings([]);
    state.setCurrentRunId(runId);
    state.progressLogRef.current = [];
    state.setProgressLog([]);
    state.setBusy(true);
    try {
      await action(runId);
    } catch (caught) {
      const message = errorText(caught);
      if (message.toLowerCase().includes("cancel")) {
        state.setWarnings((current) => [...current, cancelWarning]);
      } else {
        state.setError(message);
      }
    } finally {
      state.setBusy(false);
      state.setCurrentRunId(undefined);
    }
  }

  return { markOwnChatSeen, updateIfStillOpen, refreshPersistedProviderPreference, runBusyChatAction };
}
