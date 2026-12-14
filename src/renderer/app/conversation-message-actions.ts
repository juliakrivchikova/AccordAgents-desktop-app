import type { ChatMessage, ChatRunningMessageTarget, ChatSearchMessageMatch, Conversation } from "../../shared/types";
import { runningParticipantTarget } from "./running-participant-target";
import { CONVERSATION_MESSAGE_PAGE_SIZE, mergeLoadedMessagePage, mergeMissingMessagesByCreatedAt, prependMissingMessages } from "../lib/conversation-message-pages";
import { errorText } from "../components/review/review-conversation-data";
import { persistLastViewedAt } from "./storage";
import { focusConversationMessage } from "./focus-conversation-message";
import type { AppState } from "./app-state";

export function createMessageActions(state: AppState, deps: { openConversationForSelection: (id: string) => Promise<Conversation | undefined> }) {
  const { openConversationForSelection } = deps;
  async function openConversationAndFocusMessage(
    target: Pick<ChatSearchMessageMatch, "conversationId" | "messageId" | "threadRootId">
  ): Promise<void> {
    await focusConversationMessage({
      state,
      target,
      openConversation: (conversationId) => openConversationForSelection(conversationId),
      ensureTargetMessagesLoaded: (conversation, messageId, threadRootId, isCurrent) =>
        ensureTargetMessagesLoaded(
          conversation,
          messageId,
          threadRootId,
          isCurrent,
          "The selected search result is no longer available."
        )
    });
  }

  function clearChatMessageFocus(): void {
    state.chatMessageFocusNonceRef.current += 1;
    state.setChatMessageFocusRequest(undefined);
  }

  async function ensureTargetMessagesLoaded(
    conversation: Conversation,
    messageId: string,
    threadRootId: string | undefined,
    isCurrent: () => boolean,
    missingMessageError: string
  ): Promise<boolean> {
    return Boolean(await loadTargetMessages(conversation, [messageId, threadRootId], isCurrent, missingMessageError));
  }

  /** Loads the page around each target not loaded yet; gives the loaded messages
   *  once every target is among them, else undefined. */
  async function loadTargetMessages(
    conversation: Conversation,
    ids: Array<string | undefined>,
    isCurrent: () => boolean,
    missingMessageError: string
  ): Promise<ChatMessage[] | undefined> {
    let loadedMessages = conversation.messages;
    const targetIds = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    for (const targetId of targetIds) {
      if (!isCurrent()) {
        return undefined;
      }
      if (loadedMessages.some((message) => message.id === targetId)) {
        continue;
      }
      const page = await window.consensus.listConversationMessages({
        conversationId: conversation.id,
        aroundMessageId: targetId,
        limit: CONVERSATION_MESSAGE_PAGE_SIZE
      });
      if (!isCurrent()) {
        return undefined;
      }
      if (page.messages.length === 0) {
        throw new Error(missingMessageError);
      }
      loadedMessages = mergeMissingMessagesByCreatedAt(loadedMessages, page.messages);
      state.setConversation((current) => current?.id === conversation.id
        ? { ...current, messages: mergeMissingMessagesByCreatedAt(current.messages, page.messages) }
        : current);
      state.setMessagePage((current) => mergeLoadedMessagePage(current, page));
      window.consensus.acknowledgeConversationPage?.(conversation.id, page.messages.map(row => row.id), page.nextMessageId ?? null);
    }
    return targetIds.every((targetId) => loadedMessages.some((message) => message.id === targetId)) ? loadedMessages : undefined;
  }

  function markConversationViewed(conversation: Conversation): void {
    state.lastViewedAtRef.current = { ...state.lastViewedAtRef.current, [conversation.id]: conversation.updatedAt };
    persistLastViewedAt(state.lastViewedAtRef.current);
    state.setUnreadConversationIds((prev) => {
      if (!prev.has(conversation.id)) return prev;
      const ns = new Set(prev);
      ns.delete(conversation.id);
      return ns;
    });
  }

  async function loadOlderConversationMessages(): Promise<void> {
    if (!state.conversation || !state.messagePage?.hasMoreBefore || state.olderMessagesLoading || state.messagePage.oldestSequence === undefined) {
      return;
    }
    const conversationId = state.conversation.id;
    const openRequestId = state.openConversationRequestRef.current;
    const isStillCurrent = (): boolean =>
      openRequestId === state.openConversationRequestRef.current || state.openConversationTargetRef.current === conversationId;
    state.setOlderMessagesLoading(true);
    state.setError(undefined);
    try {
      const page = await window.consensus.listConversationMessages({
        conversationId,
        beforeSequence: state.messagePage.oldestSequence,
        limit: CONVERSATION_MESSAGE_PAGE_SIZE
      });
      if (!isStillCurrent()) return;
      state.setConversation((current) => current?.id === conversationId
        ? { ...current, messages: prependMissingMessages(current.messages, page.messages) }
        : current);
      state.setMessagePage((current) => mergeLoadedMessagePage(current, page));
      window.consensus.acknowledgeConversationPage?.(conversationId, page.messages.map(row => row.id), page.nextMessageId ?? null);
    } catch (caught) {
      if (isStillCurrent()) {
        state.setError(errorText(caught));
      }
    } finally {
      if (isStillCurrent()) {
        state.setOlderMessagesLoading(false);
      }
    }
  }

  async function loadConversationMessagePageForMessage(
    messageId: string,
    options?: { onNotFound?: () => void }
  ): Promise<boolean> {
    if (!state.conversation || !state.messagePage?.hasMoreBefore || state.messagePage.oldestSequence === undefined || state.olderMessagesLoading) {
      return false;
    }
    if (state.conversation.messages.some((message) => message.id === messageId)) {
      return true;
    }
    const conversationId = state.conversation.id;
    const openRequestId = state.openConversationRequestRef.current;
    const isStillCurrent = (): boolean =>
      openRequestId === state.openConversationRequestRef.current || state.openConversationTargetRef.current === conversationId;
    const loadedMessages: Conversation["messages"] = [];
    state.setOlderMessagesLoading(true);
    state.setError(undefined);
    try {
      const targetPage = await window.consensus.listConversationMessages({ conversationId, aroundMessageId: messageId, limit: 1 });
      if (!isStillCurrent()) return false;
      const targetSequence = targetPage.newestSequence;
      if (targetSequence === undefined || targetSequence >= state.messagePage.oldestSequence) {
        options?.onNotFound?.();
        return false;
      }
      let beforeSequence: number | undefined = state.messagePage.oldestSequence;
      let lastPage = targetPage;
      let nextMessageId: string | null = null;
      let found = false;
      // Every page down to the target is merged in one update: whole pages,
      // since a page capped by bytes would only take more requests.
      while (beforeSequence !== undefined && beforeSequence > targetSequence) {
        const page = await window.consensus.listConversationMessages({
          conversationId, beforeSequence, limit: CONVERSATION_MESSAGE_PAGE_SIZE, fullPage: true
        });
        if (!isStillCurrent()) return false;
        if (page.messages.length === 0) break;
        if (!loadedMessages.length) nextMessageId = page.nextMessageId ?? null;
        loadedMessages.unshift(...page.messages);
        lastPage = page;
        if (page.messages.some((message) => message.id === messageId)) {
          found = true;
          break;
        }
        if (!page.hasMoreBefore || page.oldestSequence === undefined) break;
        beforeSequence = page.oldestSequence;
      }
      if (!isStillCurrent()) return false;
      if (!found) {
        options?.onNotFound?.();
        return false;
      }
      state.setConversation((current) => current?.id === conversationId
        ? { ...current, messages: prependMissingMessages(current.messages, loadedMessages) }
        : current);
      state.setMessagePage((current) => mergeLoadedMessagePage(current, lastPage));
      window.consensus.acknowledgeConversationPage?.(conversationId, loadedMessages.map(row => row.id), nextMessageId);
      return true;
    } catch (caught) {
      if (isStillCurrent()) {
        state.setError(errorText(caught));
      }
      return false;
    } finally {
      if (isStillCurrent()) {
        state.setOlderMessagesLoading(false);
      }
    }
  }

  /** Opens a member from the chat (Running members, the members list): a
   *  running member at its turn in progress, any other at its last message.
   *  Whether it is running is the whole chat's answer, not the open page's. */
  function jumpToParticipantLastMessage(participantId: string): void {
    const conversation = state.conversation;
    if (!conversation) {
      return;
    }
    const nonceAtClick = state.chatMessageFocusNonceRef.current;
    const openRequest = state.openConversationRequestRef.current;
    const entry = conversation.metadata.lastMessageByParticipant?.[participantId];
    const lastMessage: ChatRunningMessageTarget | undefined = entry && typeof entry.messageId === "string" && entry.messageId.trim()
      ? {
        messageId: entry.messageId,
        threadRootId: typeof entry.threadRootId === "string" && entry.threadRootId.trim() ? entry.threadRootId : undefined
      }
      : undefined;
    void runningParticipantTarget(conversation, participantId).then((running) => {
      // Another chat opened or another message was asked for meanwhile.
      if (state.chatMessageFocusNonceRef.current !== nonceAtClick || state.openConversationRequestRef.current !== openRequest) {
        return;
      }
      const target = running ?? lastMessage;
      if (!target) {
        return;
      }
      const nonce = nonceAtClick + 1;
      state.chatMessageFocusNonceRef.current = nonce;
      state.setChatMessageFocusRequest({
        conversationId: conversation.id,
        messageId: target.messageId,
        threadRootId: target.threadRootId,
        nonce
      });
    });
  }

  return { openConversationAndFocusMessage, clearChatMessageFocus, markConversationViewed, loadOlderConversationMessages, loadConversationMessagePageForMessage, jumpToParticipantLastMessage };
}
