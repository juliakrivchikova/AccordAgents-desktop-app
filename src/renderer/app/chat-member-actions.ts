import type { ChatRunScopeOptions } from "./chat-action-types";
import type { SubagentProviderChange, ChatParticipantConfig, ChatProviderKind, ChatProviderSwitchCheck, ProviderSwitchTarget, SwitchChatParticipantProviderRequest } from "../../shared/types";
import { chatParticipants } from "../components/chat/chat-conversation-data";
import { type ChatParticipantDraft, activeChatRoleConfigs, chatParticipantConfigToDraft, defaultChatParticipantDraft, normalizedChatDrafts, validateChatCliAgents, validateChatParticipantDrafts } from "../components/chat/chat-participant-drafts";
import { runtimePatchFields, type ChatParticipantRuntimePatch } from "./chat-action-helpers";
import { errorText, mergeProgressIntoConversation } from "./conversation-helpers";
import { cleanIpcError } from "../lib/ipc-error";
import type { AppState } from "./app-state";
import type { ConversationActions } from "./use-conversation-actions";
import type { ChatActionShared } from "./chat-action-shared";

export function createChatMemberActions(state: AppState, conversationActions: ConversationActions, shared: ChatActionShared) {
  const { updateIfStillOpen } = shared;

  async function addChatParticipant(): Promise<void> {
    const draft = state.chatAddParticipantDraft ?? defaultChatParticipantDraft(state.settings);
    const participant = normalizedChatDrafts([draft])[0];
    const saved = await commitChatParticipant(participant);
    if (saved) {
      state.setChatAddParticipantDraft(defaultChatParticipantDraft(state.settings));
    }
  }

  async function addSavedChatParticipant(config: ChatParticipantConfig): Promise<void> {
    const participant = normalizedChatDrafts([chatParticipantConfigToDraft(config)])[0];
    await commitChatParticipant(participant);
  }

  async function updateChatParticipantRuntime(participantId: string, patch: ChatParticipantRuntimePatch): Promise<boolean> {
    if (!state.conversation || state.conversation.kind !== "chat") return false;
    state.setError(undefined);
    try {
      // Only what the patch names is sent (a key with no value is a reset):
      // a setting changed meanwhile by another click is never sent back as
      // it stood when this one was made.
      const saved = await window.consensus.updateChatParticipantRuntime({
        conversationId: state.conversation.id,
        participantId,
        ...runtimePatchFields(patch)
      });
      if (saved) updateIfStillOpen(saved);
      await conversationActions.refreshConversations();
      return true;
    } catch (caught) {
      state.setError(errorText(caught));
      return false;
    }
  }

  function checkChatProviderSwitch(participantId: string, targets: ProviderSwitchTarget[]): Promise<ChatProviderSwitchCheck> {
    const conversationId = state.conversation?.id;
    if (!conversationId) return Promise.reject(new Error("Open the chat first."));
    return window.consensus.checkChatProviderSwitch({ conversationId, participantId, targets });
  }

  /** Moves a member's session to another provider (docs/design/provider-switch); the chat shows the line it writes. */
  async function switchChatParticipantProvider(
    participantId: string,
    target: ProviderSwitchTarget,
    generation: number,
    inserts?: SwitchChatParticipantProviderRequest["inserts"]
  ): Promise<boolean> {
    if (!state.conversation || state.conversation.kind !== "chat") return false;
    state.setError(undefined);
    try {
      const saved = await window.consensus.switchChatParticipantProvider({
        conversationId: state.conversation.id, participantId, operationId: crypto.randomUUID(), expectedGeneration: generation, target, ...(inserts ? { inserts } : {})
      });
      if (saved) updateIfStillOpen(saved);
      await conversationActions.refreshConversations();
      return true;
    } catch (caught) {
      state.setError(cleanIpcError(caught));
      return false;
    }
  }

  async function updateChatSubagentProviders(change: SubagentProviderChange): Promise<boolean> {
    const conversation = state.conversation;
    if (!conversation || conversation.kind !== "chat") return false;
    state.setError(undefined);
    try {
      const result = await window.consensus.updateChatSubagentProviders({ conversationId: conversation.id, change });
      // Only the chat's own changes: its messages and runs here stay as they are.
      state.setConversation((current) => current?.id === result.conversationId
        ? { ...current, metadata: { ...current.metadata, subagentProviders: result.subagentProviders } }
        : current);
      return true;
    } catch (caught) {
      state.setError(errorText(caught));
      return false;
    }
  }

  async function removeChatParticipant(participantId: string): Promise<void> {
    if (!state.conversation || state.conversation.kind !== "chat") return;
    state.setError(undefined);
    try {
      const saved = await window.consensus.removeChatParticipant({ conversationId: state.conversation.id, participantId });
      if (saved) updateIfStillOpen(saved);
      await conversationActions.refreshConversations();
    } catch (caught) {
      state.setError(errorText(caught));
    }
  }

  async function compactChatParticipant(participantId: string, options: ChatRunScopeOptions = {}): Promise<boolean> {
    if (!state.conversation || state.conversation.kind !== "chat") return false;
    const runId = crypto.randomUUID();
    state.setError(undefined);
    state.setWarnings([]);
    try {
      const result = await window.consensus.compactChatParticipant({
        conversationId: state.conversation.id,
        participantId,
        runId,
        threadId: options.threadId,
        parentMessageId: options.parentMessageId,
        chatThreadRootId: options.chatThreadRootId
      });
      state.setConversation((current) =>
        current?.id === result.conversation.id
          ? mergeProgressIntoConversation(result.conversation, state.progressLogRef.current.filter((item) => item.runId === runId))
          : current
      );
      state.setWarnings(result.warnings);
      await conversationActions.refreshConversations();
      return true;
    } catch (caught) {
      state.setError(errorText(caught));
      return false;
    }
  }

  /** Restarts a member's CLI process. The line its restart wrote arrives as
   *  a chat update; an error stays in the chat's error banner. */
  async function restartChatParticipant(participantId: string, stopBackgroundTasks = false): Promise<boolean> {
    if (!state.conversation || state.conversation.kind !== "chat") return false;
    const conversationId = state.conversation.id;
    state.setError(undefined);
    try {
      await window.consensus.restartChatParticipant({ conversationId, participantId, runId: crypto.randomUUID(), stopBackgroundTasks });
      return true;
    } catch (caught) {
      state.setError(cleanIpcError(caught));
      return false;
    }
  }

  /** + on a CLI's row in the side panel's Agents: a member on that CLI,
   *  made as the main session makes its members, that waits for her. */
  async function addChatAgentMember(kind: ChatProviderKind): Promise<boolean> {
    const conversation = state.conversation;
    if (!conversation || conversation.kind !== "chat") return false;
    state.setError(undefined);
    try {
      const saved = await window.consensus.addChatParticipant({ conversationId: conversation.id, agent: kind });
      if (saved) updateIfStillOpen(saved);
      await conversationActions.refreshConversations();
      return true;
    } catch (caught) {
      state.setError(errorText(caught));
      return false;
    }
  }

  async function commitChatParticipant(participant: ChatParticipantDraft): Promise<boolean> {
    if (!state.conversation || state.conversation.kind !== "chat") return false;
    const existingHandles = new Set(chatParticipants(state.conversation).map((item) => item.handle.toLowerCase()));
    const validation = validateChatParticipantDrafts([participant], activeChatRoleConfigs(state.settings), existingHandles, state.settings.chatBehaviorRules) ?? validateChatCliAgents([participant], state.agents, state.settings.providers, state.settings.cliProviderHosts);
    if (validation) {
      state.setError(validation);
      return false;
    }
    state.setError(undefined);
    try {
      const saved = await window.consensus.addChatParticipant({ conversationId: state.conversation.id, participant });
      if (saved) updateIfStillOpen(saved);
      await conversationActions.refreshConversations();
      return true;
    } catch (caught) {
      state.setError(errorText(caught));
      return false;
    }
  }

  return {
    addChatParticipant, addSavedChatParticipant, addChatAgentMember, updateChatParticipantRuntime, checkChatProviderSwitch, switchChatParticipantProvider,
    updateChatSubagentProviders, removeChatParticipant, compactChatParticipant, restartChatParticipant
  };
}
