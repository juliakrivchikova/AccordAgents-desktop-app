import { DesktopProgressReader } from "../../shared/desktopProgress";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { AgentDetectionRequest, Conversation } from "../../shared/types";
import { chatNewsAtOf } from "../../shared/chatLastMessage";
import { chatImportedAtMs } from "../../shared/mainSession";
import { SIDEBAR_COLLAPSED_STORAGE_KEY } from "./constants";
import { conversationTimeValue, upsertConversationSummary } from "./conversation-summaries";
import type { AppState } from "./app-state";
import { persistLastViewedAt, schedulePersistLastViewedAt } from "./storage";
import { getProgressForRuns, getProgressLog, recordProgress } from "./progress-store";
import {
  conversationMatchesSnapshot,
  conversationRelevantRunIds,
  mergeProgressIntoConversation
} from "./conversation-helpers";
import {
  fullConversationMessagePageInfo
} from "../lib/conversation-message-pages";
import {
  applyConversationUpdate,
  conversationFromUpdate,
  messagePageAfterUpdate
} from "../../shared/conversationUpdates";
import { pruneCommittedOptimisticMessages, withOptimisticMessages, withoutOptimisticMessages } from "./optimistic-messages";
import {
  defaultChatParticipantDraft,
  normalizeChatParticipantDraftForSettings
} from "../components/chat/chat-participant-drafts";

// Private renderer state, ignored by serialization. Consecutive updates can
// batch before React commits; carry only their unacknowledged insertions.
const historyInsertions = Symbol("historyInsertions");
type ViewConversation = Conversation & { [historyInsertions]?: string[] };

export function useAppEffects(
  state: AppState,
  refreshAll: () => Promise<void>,
  refreshAgents: (request?: AgentDetectionRequest) => Promise<unknown>
): void {
  const deletedConversationIds = useRef(new Set<string>());
  const acknowledged = useRef<string[]>();
  const conversation = state.conversation as ViewConversation | undefined;
  useLayoutEffect(() => {
    const ids = conversation?.[historyInsertions];
    if (acknowledged.current === ids) return;
    acknowledged.current = ids;
    if (!ids || !conversation) return;
    const pending = new Set(ids);
    window.consensus.acknowledgeConversationPage?.(conversation.id,
      conversation.messages.filter(row => pending.has(row.id)).map(row => row.id));
  }, [conversation]);
  const currentRunIdRef = useRef(state.currentRunId);
  currentRunIdRef.current = state.currentRunId;
  // Each listed chat's time as the list last had it: an update that leaves it
  // where it was (a pin, here or from another device) is no news in the chat,
  // whether or not the chat was ever opened here. A save is announced before
  // a list read could see it, so news always moves the time first.
  const listedUpdatedAt = useRef(new Map<string, string>());
  useEffect(() => {
    const next = new Map<string, string>();
    for (const summary of state.summaries) {
      const existing = listedUpdatedAt.current.get(summary.id);
      next.set(
        summary.id,
        existing && conversationTimeValue(existing) > conversationTimeValue(summary.updatedAt)
          ? existing
          : summary.updatedAt
      );
    }
    listedUpdatedAt.current = next;
  }, [state.summaries]);

  // When each chat with a main session last had something for her, as its
  // updates say (chatNewsAtOf): only a later one turns it unread.
  const knownNewsAt = useRef(new Map<string, string>());

  useEffect(() => window.consensus.onConversationDeleted(conversationId => {
    deletedConversationIds.current.add(conversationId);
    state.activityRevisionByConversationRef.current = {
      ...state.activityRevisionByConversationRef.current,
      [conversationId]: (state.activityRevisionByConversationRef.current[conversationId] ?? 0) + 1
    };
    state.setUnreadConversationIds(current => { const next = new Set(current); next.delete(conversationId); return next; });
    const { [conversationId]: _removed, ...lastViewed } = state.lastViewedAtRef.current;
    state.lastViewedAtRef.current = lastViewed;
    persistLastViewedAt(lastViewed);
    state.setSummaries(current => current.filter(summary => summary.id !== conversationId));
    state.clearChatMessageDraft(conversationId);
    if (state.conversation?.id === conversationId) {
      state.setConversation(undefined);
      state.setMessagePage(undefined);
    }
  }), [state.conversation?.id]);

  useEffect(() => {
    void refreshAll();
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, state.sidebarCollapsed ? "true" : "false");
    } catch {
      // Local storage can be unavailable in restricted browser contexts.
    }
  }, [state.sidebarCollapsed]);

  useEffect(() => {
    state.progressLogRef.current = getProgressLog();
    const reader = new DesktopProgressReader((progress) => {
      recordProgress(progress);
      state.progressLogRef.current = getProgressLog();
    }, key => window.consensus.resyncReviewProgress(key));
    const off = window.consensus.onReviewProgress(packet => reader.receive(packet));
    return () => { off(); reader.dispose(); };
  }, []);

  useEffect(() => {
    const updateInactiveState = (): void => {
      const inactive = document.visibilityState !== "visible" || !document.hasFocus();
      document.documentElement.classList.toggle("app-inactive", inactive);
    };
    let lastRefresh = 0;
    const refreshReadinessOnFocus = (): void => {
      updateInactiveState();
      if (document.visibilityState === "visible" && document.hasFocus() && Date.now() - lastRefresh >= 30_000) {
        lastRefresh = Date.now();
        void refreshAgents({ force: true, trigger: "focus" }).catch(() => undefined);
      }
    };
    updateInactiveState();
    document.addEventListener("visibilitychange", refreshReadinessOnFocus);
    window.addEventListener("blur", updateInactiveState);
    window.addEventListener("focus", refreshReadinessOnFocus);
    return () => {
      document.removeEventListener("visibilitychange", refreshReadinessOnFocus);
      window.removeEventListener("blur", updateInactiveState);
      window.removeEventListener("focus", refreshReadinessOnFocus);
      document.documentElement.classList.remove("app-inactive");
    };
  }, []);

  useEffect(() => {
    return window.consensus.onConversationUpdated((update) => {
      if (deletedConversationIds.current.has(update.id)) return;
      const listedAt = listedUpdatedAt.current.get(update.id);
      const timeMoved = listedAt === undefined || conversationTimeValue(update.updatedAt) > conversationTimeValue(listedAt);
      if (timeMoved) {
        listedUpdatedAt.current.set(update.id, update.updatedAt);
      }
      const newsAt = update.messageDelta ? update.messageDelta.newsAt : chatNewsAtOf(update.metadata, update.messages, (message) => message);
      const newsBefore = knownNewsAt.current.get(update.id) ?? state.lastViewedAtRef.current[update.id];
      const hasNews = !newsAt || !newsBefore || conversationTimeValue(newsAt) > conversationTimeValue(newsBefore);
      if (newsAt) knownNewsAt.current.set(update.id, newsAt);
      const updatedConversation = conversationFromUpdate(update);
      state.activityRevisionByConversationRef.current = {
        ...state.activityRevisionByConversationRef.current,
        [update.id]: (state.activityRevisionByConversationRef.current[update.id] ?? 0) + 1
      };
      // The update itself: a delta says whether the whole chat has a reply
      // not ended yet, which its few carried messages cannot.
      state.setSummaries((current) => upsertConversationSummary(current, update.sidebar ? { ...update, metadata: update.sidebar } : update));

      const acknowledgedAtDelivery = acknowledged.current;
      let hasCachedResult = false;
      let cachedCurrent: typeof state.conversation;
      let cachedResult: typeof state.conversation;
      state.setConversation((current) => {
        if (hasCachedResult && cachedCurrent === current) {
          return cachedResult;
        }
        const isActive = current?.id === update.id;
        const matchesCurrentSnapshot = conversationMatchesSnapshot(current, updatedConversation, currentRunIdRef.current);
        // Strip still-uncommitted optimistic bubbles before merging a delta so
        // they are never filed ahead of the delta tail or counted in page info.
        const pendingBefore = isActive ? state.optimisticMessagesRef?.current.get(update.id) : undefined;
        const applied = applyConversationUpdate(isActive ? withoutOptimisticMessages(current, pendingBefore) : undefined, update);
        const updated = applied.conversation;
        const canReplace = matchesCurrentSnapshot && (isActive || !update.messageDelta);
        // The loaded conversation counts as "being viewed" only while the chats
        // view is on screen: a chat left open behind Settings is not seen.
        const timelineVisible = conversationTimelineVisibleNow(state);
        if (!canReplace) {
          // An imported chat is news once something happens in it here.
          if (!isActive && timeMoved && hasNews && conversationTimeValue(update.updatedAt) > chatImportedAtMs(update.sidebar ?? update.metadata)) {
            const lastViewed = state.lastViewedAtRef.current[update.id];
            if (!lastViewed || conversationTimeValue(update.updatedAt) > conversationTimeValue(lastViewed)) {
              state.setUnreadConversationIds((prev) => {
                if (prev.has(update.id)) return prev;
                const next = new Set(prev);
                next.add(update.id);
                return next;
              });
            }
          }
          hasCachedResult = true;
          cachedCurrent = current;
          cachedResult = current;
          return current;
        }
        const relevantRunIds = conversationRelevantRunIds(updated);
        const remainingOptimistic = pruneCommittedOptimisticMessages(state.optimisticMessagesRef?.current, update.id, applied.conversation.messages);
        const relevantProgress = relevantRunIds.size > 0 ? getProgressForRuns(relevantRunIds) : [];
        const mergedPersisted = relevantProgress.length > 0 ? mergeProgressIntoConversation(updated, relevantProgress) : updated;
        state.setMessagePage((previous) => messagePageAfterUpdate(previous, mergedPersisted === updated ? applied : { ...applied, conversation: mergedPersisted }));
        const merged = withOptimisticMessages(mergedPersisted, remainingOptimistic);
        if (isActive && timelineVisible) {
          state.lastViewedAtRef.current = { ...state.lastViewedAtRef.current, [update.id]: merged.updatedAt };
          schedulePersistLastViewedAt(state.lastViewedAtRef.current);
        }
        hasCachedResult = true;
        cachedCurrent = current;
        const carried = isActive ? (current as ViewConversation)[historyInsertions] : undefined;
        const pending = carried !== acknowledgedAtDelivery ? carried : undefined;
        const inserted = applied.insertedHistoryIds;
        const nextIds = inserted && pending ? pending.concat(inserted) : inserted ?? pending;
        cachedResult = nextIds ? { ...merged, [historyInsertions]: nextIds } as ViewConversation : merged;
        return cachedResult;
      });
    });
  }, []);

  useEffect(() => {
    if (!state.conversation || !state.messagePage?.hasMoreBefore) {
      return;
    }
    const persisted = withoutOptimisticMessages(state.conversation, state.optimisticMessagesRef?.current.get(state.conversation.id));
    if (!persisted || persisted.messages.length < state.messagePage.totalMessages) {
      return;
    }
    state.setMessagePage(fullConversationMessagePageInfo(persisted));
  }, [state.conversation?.id, state.conversation?.messages.length, state.messagePage?.hasMoreBefore, state.messagePage?.totalMessages]);

  useEffect(() => {
    state.setChatAddParticipantDraft((current) =>
      normalizeChatParticipantDraftForSettings(current ?? defaultChatParticipantDraft(state.settings), state.settings)
    );
  }, [state.settings]);

  useEffect(() => {
    const availableIds = new Set(state.settings.chatParticipantConfigs.map((participant) => participant.id));
    state.setSelectedChatParticipantConfigIds((current) => {
      let changed = false;
      for (const id of current) {
        if (!availableIds.has(id)) {
          changed = true;
          break;
        }
      }
      return changed ? new Set([...current].filter((id) => availableIds.has(id))) : current;
    });
  }, [state.settings.chatParticipantConfigs]);
}

function conversationTimelineVisibleNow(state: AppState): boolean {
  return state.railViewRef.current === "chats";
}
