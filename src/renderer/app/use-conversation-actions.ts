import { shareRefreshData } from "./share-refresh-data";
import { applyConversationUpdate, messagePageAfterUpdate, rememberConversationRowHashes } from "../../shared/conversationUpdates";
import type { ConversationUpdate } from "../../shared/types";
import type { AgentDetectionRequest, AgentHealth, ChatSearchMessageMatch, Conversation, ConversationSummary } from "../../shared/types";
import { reconcileConversationSummaryRefresh } from "../../shared/conversationSummary";
import { CONVERSATION_MESSAGE_PAGE_SIZE, mergeLoadedMessagePage, prependMissingMessages, readMessagesDownTo } from "../lib/conversation-message-pages";
import { errorText } from "./conversation-helpers";
import type { AppState } from "./app-state";
import { compareConversationSummaries } from "./conversation-summaries";
import { dropComposerFocusRequestsExcept } from "./composer-focus-request";
import { keptNewChatFolder } from "./new-chat-draft";
import { createRepoActions } from "./conversation-repo-actions";
import { createMessageActions } from "./conversation-message-actions";
import { createNewChatSessionActions } from "./new-chat-session-actions";

export interface ConversationActions {
  refreshAll: () => Promise<void>;
  refreshAgents: (request?: AgentDetectionRequest) => Promise<AgentHealth[]>;
  refreshConversations: () => Promise<void>;
  /** `messageId`: an older message it opens with, its page read before the chat is shown. */
  openConversation: (id: string, messageId?: string) => Promise<void>;
  openConversationAndFocusMessage: (target: Pick<ChatSearchMessageMatch, "conversationId" | "messageId" | "threadRootId">) => Promise<void>;
  markConversationViewed: (conversation: Conversation) => void;
  clearChatMessageFocus: () => void;
  loadOlderConversationMessages: () => Promise<void>;
  loadConversationMessagePageForMessage: (messageId: string, options?: { onNotFound?: () => void }) => Promise<boolean>;
  jumpToParticipantLastMessage: (participantId: string) => void;
  selectRepo: () => Promise<void>;
  /** The folder chosen on New chat (its menu): it stays with the draft. */
  chooseNewChatFolder: (path: string) => void;
  /** A branch switched on New chat: its folder stays with the draft. */
  keepNewChatBranch: () => void;
  inspectRepo: (path?: string, options?: { remember?: boolean }) => Promise<void>;
  rememberRepoPath: (path: string) => Promise<void>;
  cancelReview: () => Promise<void>;
  // False when it did not take over the screen (busy, or a chat opened meanwhile).
  newChatSession: () => Promise<boolean>;
  newProjectSession: (projectRepoPath?: string) => Promise<void>;
  updateSelectedChatParticipantConfigIds: React.Dispatch<React.SetStateAction<Set<string>>>;
}

export function useConversationActions(state: AppState): ConversationActions {
  const repo = createRepoActions(state);
  const { selectRepo, chooseNewChatFolder, keepNewChatBranch, inspectRepo, rememberRepoPath } = repo;
  const messages = createMessageActions(state, { openConversationForSelection: (id) => openConversationForSelection(id) });
  const { openConversationAndFocusMessage, clearChatMessageFocus, markConversationViewed, loadOlderConversationMessages, loadConversationMessagePageForMessage, jumpToParticipantLastMessage } = messages;
  const { newChatSession, newProjectSession } = createNewChatSessionActions(state, { clearChatMessageFocus, inspectRepo });

  async function refreshAgents(request?: AgentDetectionRequest): Promise<AgentHealth[]> {
    const requestId = state.agentRefreshRequestRef.current + 1;
    state.agentRefreshRequestRef.current = requestId;
    if (request?.force && request.trigger !== "focus") {
      state.setAgents((current) => current.map((agent) => ({ ...agent, checking: true })));
    }
    try {
      const agents = await window.consensus.detectAgents(request);
      const settings = await window.consensus.getSettings();
      if (requestId === state.agentRefreshRequestRef.current) {
        state.setAgents(current => shareRefreshData(current, agents));
        state.setSettings(current => shareRefreshData(current, settings));
      }
      return agents;
    } catch (error) {
      if (requestId === state.agentRefreshRequestRef.current) {
        state.setAgents(current => current.some(agent => agent.checking) ? current.map(agent => agent.checking ? { ...agent, checking: false } : agent) : current);
      }
      throw error;
    }
  }

  async function refreshConversations(): Promise<void> {
    const requestId = ++state.summaryRefreshRequestRef.current;
    const revisionsAtStart = { ...state.activityRevisionByConversationRef.current };
    const summaries = await window.consensus.listConversations();
    applySummaryRefresh(summaries, requestId, revisionsAtStart);
  }

  function applySummaryRefresh(summaries: ConversationSummary[], requestId: number, revisionsAtStart: Record<string, number>): void {
    state.setSummaries(current => {
      if (requestId !== state.summaryRefreshRequestRef.current) return current;
      const merged = reconcileConversationSummaryRefresh(current, summaries, revisionsAtStart, state.activityRevisionByConversationRef.current);
      return merged.sort(compareConversationSummaries);
    });
  }

  async function refreshAll(): Promise<void> {
    const summaryRequestId = ++state.summaryRefreshRequestRef.current;
    const revisionsAtStart = { ...state.activityRevisionByConversationRef.current };
    state.setError(undefined);
    state.setHistoryLoading(true);
    try {
      const [nextSettings, nextAgents, nextSummaries] = await Promise.all([
        window.consensus.getSettings(),
        refreshAgents({ trigger: "initial" }),
        window.consensus.listConversations()
      ]);
      const seededSettings = await window.consensus.getSettings();
      state.setSettings(seededSettings);
      state.setAgents(nextAgents);
      applySummaryRefresh(nextSummaries, summaryRequestId, revisionsAtStart);
      const explicitRepoPath = (seededSettings.lastRepoPath ?? nextSettings.lastRepoPath)?.trim();
      const rememberedRepoPath = explicitRepoPath || nextSummaries.find((summary) => summary.repoPath?.trim())?.repoPath?.trim();
      // An unsent New chat opens in its own folder (none: without one), read
      // now: drafts slow to load may arrive after the first render.
      const draftFolder = keptNewChatFolder();
      if (draftFolder) {
        state.setRepoPath(draftFolder.repoPath);
        if (draftFolder.repoPath.trim()) await inspectRepo(draftFolder.repoPath, { remember: false });
      } else if (!state.repoPath.trim() && rememberedRepoPath) {
        state.setRepoPath(rememberedRepoPath);
        await inspectRepo(rememberedRepoPath, { remember: !explicitRepoPath });
      }
    } catch (caught) {
      state.setError(errorText(caught));
    } finally {
      state.setInitializing(false);
      state.setHistoryLoading(false);
    }
  }

  async function openConversation(id: string, messageId?: string): Promise<void> {
    clearChatMessageFocus();
    await openConversationForSelection(id, messageId);
  }

  async function openConversationForSelection(id: string, messageId?: string): Promise<Conversation | undefined> {
    const requestId = state.openConversationRequestRef.current + 1;
    state.openConversationRequestRef.current = requestId;
    state.openConversationTargetRef.current = id;
    dropComposerFocusRequestsExcept(id);
    state.setError(undefined);
    if (state.conversation?.id !== id) {
      state.setWarnings([]);
    }
    if (state.conversation?.id === id) {
      state.setOpeningConversationId(undefined);
      markConversationViewed(state.conversation);
      return state.conversation;
    }
    state.setOpeningConversationId(id);
    const early: ConversationUpdate[] = [];
    const unsubscribe = window.consensus.onConversationUpdated?.((update) => { if (update.id === id) early.push(update); });
    try {
      const [result] = await Promise.all([window.consensus.openConversation(id, CONVERSATION_MESSAGE_PAGE_SIZE, true), waitForNextFrame()]);
      if (requestId !== state.openConversationRequestRef.current) {
        return undefined;
      }
      let next = result?.conversation;
      let page = result?.messagePage;
      if (next && result) {
        rememberConversationRowHashes(next.messages, result.rowHashes);
        if (messageId && page?.hasMoreBefore && page.oldestSequence !== undefined && !next.messages.some((message) => message.id === messageId)) {
          const isCurrent = (): boolean => requestId === state.openConversationRequestRef.current;
          const older = await readMessagesDownTo(id, page.oldestSequence, messageId, isCurrent).catch(() => undefined);
          if (!isCurrent()) return undefined;
          if (older) {
            next = { ...next, messages: prependMissingMessages(next.messages, older.messages) };
            page = mergeLoadedMessagePage(page, older.lastPage);
            older.acknowledge();
          }
        }
        for (const update of early) {
          if (update.revision !== undefined && result.revision !== undefined && update.revision <= result.revision) continue;
          const applied = applyConversationUpdate(next, update);
          next = applied.conversation;
          page = messagePageAfterUpdate(page, applied);
        }
      }
      state.setConversation(next);
      state.setMessagePage(page);
      state.setOlderMessagesLoading(false);
      if (next) {
        state.setKind(next.kind);
        markConversationViewed(next);
      }
      return next;
    } catch (caught) {
      if (requestId === state.openConversationRequestRef.current) {
        state.setError(errorText(caught));
      }
      return undefined;
    } finally {
      unsubscribe?.();
      if (requestId === state.openConversationRequestRef.current) {
        state.setOpeningConversationId(undefined);
      }
    }
  }

  async function cancelReview(): Promise<void> {
    // Stop may arrive after creation saved but before its IPC reply. Do not
    // send the first message when that reply subsequently reaches the UI.
    state.chatCreationRef.current?.abort(new Error("Chat creation cancelled."));
    if (state.chatCreationRef.current) state.setProgressLog(current => [...current]);
    // A start still checking the CLIs has no run in the main process yet
    // (its run id is set when the chat is asked for): nothing to stop there.
    if (state.currentRunId) {
      await window.consensus.cancelReview(state.currentRunId);
    }
  }

  return {
    refreshAll, refreshAgents, refreshConversations, openConversation, openConversationAndFocusMessage, markConversationViewed, clearChatMessageFocus, loadOlderConversationMessages,
    loadConversationMessagePageForMessage, jumpToParticipantLastMessage, selectRepo, chooseNewChatFolder, keepNewChatBranch,
    inspectRepo, rememberRepoPath, cancelReview, newChatSession, newProjectSession,
    updateSelectedChatParticipantConfigIds: state.setSelectedChatParticipantConfigIds
  };
}

function waitForNextFrame(): Promise<void> {
  return new Promise((resolve) => {
    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      resolve();
    };
    requestAnimationFrame(finish);
    window.setTimeout(finish, 50);
  });
}

