import { defaultChatParticipantDraft } from "../components/chat/chat-participant-drafts";
import { conversationTimeValue, normalizeProjectPath } from "./conversation-summaries";
import { dropComposerFocusRequestsExcept } from "./composer-focus-request";
import { newChatDraftFolder } from "./new-chat-draft";
import type { AppState } from "./app-state";

export function createNewChatSessionActions(state: AppState, deps: { clearChatMessageFocus: () => void; inspectRepo: (path?: string, options?: { remember?: boolean }) => Promise<void> }) {
  const { clearChatMessageFocus, inspectRepo } = deps;
  async function newChatSession(): Promise<boolean> {
    if (state.busy) return false;
    const openRequestAtClick = state.openConversationRequestRef.current;
    await refreshSettingsForNewChat();
    // A chat opened after New chat was clicked is the User's later choice.
    if (state.openConversationRequestRef.current !== openRequestAtClick) return false;
    // An unsent draft comes back in its own folder, else the open chat's.
    const nextRepoPath = newChatDraftFolder(state) ?? preferredNewChatRepoPath();
    resetNewChatState();
    await applyNewChatRepoPath(nextRepoPath);
    return true;
  }

  async function newProjectSession(projectRepoPath?: string): Promise<void> {
    if (state.busy) return;
    const openRequestAtClick = state.openConversationRequestRef.current;
    await refreshSettingsForNewChat();
    if (state.openConversationRequestRef.current !== openRequestAtClick) return;
    const nextRepoPath = normalizeProjectPath(projectRepoPath) ?? "";
    // A project's New chat replaces any earlier folder pick on New chat.
    state.setNewChatFolder(undefined);
    resetNewChatState();
    await applyNewChatRepoPath(nextRepoPath);
  }

  // Takes the conversation on screen, or one still loading, off screen.
  function dropLoadedConversation(): void {
    clearChatMessageFocus();
    // A chat still loading must not land on top of what replaces it once its
    // load finishes.
    state.openConversationRequestRef.current += 1;
    state.openConversationTargetRef.current = undefined;
    dropComposerFocusRequestsExcept(undefined);
    state.setOpeningConversationId(undefined);
    state.setConversation(undefined);
    state.setMessagePage(undefined);
    state.setOlderMessagesLoading(false);
    state.setSelectedThreadId(undefined);
    state.setFocusedThreadId(undefined);
    state.setWarnings([]);
    state.setKind("chat");
  }

  function resetNewChatState(): void {
    dropLoadedConversation();
    state.progressLogRef.current = [];
    state.setProgressLog([]);
    state.setDecisionAnswers({});
    state.setResolvedDecisionThreads({});
    state.setClarificationDrafts({});
    state.setPendingClarifications({});
    state.setPlanItemReviewDrafts({});
    state.setPlanCorrectionDraft("");
    // Unsent text stays with its chat, and the New chat screen's own unsent
    // draft stays for the next New chat (composer-draft-store.ts).
    state.setChatAddParticipantDraft(defaultChatParticipantDraft(state.settings));
    state.setSelectedChatParticipantConfigIds(defaultSelectedChatParticipantConfigIds());
    state.setRepoPath("");
    state.setRepoInfo(undefined);
    state.setError(undefined);
  }

  async function refreshSettingsForNewChat(): Promise<void> {
    try {
      state.setSettings(await window.consensus.getSettings());
    } catch {
      // Keep the existing settings snapshot if the preference refresh fails.
    }
  }

  async function applyNewChatRepoPath(nextRepoPath: string): Promise<void> {
    state.setRepoPath(nextRepoPath);
    state.setRepoInfo(undefined);
    if (nextRepoPath) {
      await inspectRepo(nextRepoPath);
    }
  }

  function preferredNewChatRepoPath(): string {
    return normalizeProjectPath(state.conversation?.repoPath)
      ?? normalizeProjectPath(state.repoPath)
      ?? normalizeProjectPath(state.settings.lastRepoPath)
      ?? newestSummaryRepoPath()
      ?? "";
  }

  function newestSummaryRepoPath(): string | undefined {
    let newest: { repoPath: string; updatedAt: string } | undefined;
    for (const summary of state.summaries) {
      const repoPath = normalizeProjectPath(summary.repoPath);
      if (!repoPath) continue;
      if (!newest || conversationTimeValue(summary.updatedAt) > conversationTimeValue(newest.updatedAt)) {
        newest = { repoPath, updatedAt: summary.updatedAt };
      }
    }
    return newest?.repoPath;
  }

  function defaultSelectedChatParticipantConfigIds(): Set<string> {
    return new Set();
  }

  return { newChatSession, newProjectSession };
}
