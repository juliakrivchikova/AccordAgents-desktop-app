import type { ForkToNewChatOptions } from "./chat-action-types";
import type { Conversation } from "../../shared/types";
import { sessionsViewNamesOf, sessionsViewText } from "../../shared/sessionsViewText";
import { upsertConversationSummary } from "./conversation-summaries";
import { requestComposerFocus, takeComposerFocusRequest } from "./composer-focus-request";
import { leaveForkedMessageInComposer } from "./fork-message-draft";
import { laterLoadingNotice } from "./later-loading-notice";
import { toast } from "sonner";
import { t } from "../lib/i18n";
import { cleanIpcError } from "../lib/ipc-error";
import type { AppState } from "./app-state";
import type { ConversationActions } from "./use-conversation-actions";
import type { ChatActionShared } from "./chat-action-shared";

export function createChatForkAction(state: AppState, conversationActions: ConversationActions, shared: ChatActionShared) {
  const { markOwnChatSeen } = shared;

  /**
   * Fork to new chat (src/shared/forkToNewChat.ts): makes a new chat whose
   * main session is a copy of this member of the open chat, opens it, and
   * hands its empty composer the keyboard; the first message sent there
   * makes the fork. Made through the same path as every new chat. Making it
   * can take a moment: when she has gone to another chat or screen by then,
   * that stays on screen with the keyboard; the new chat is listed and a
   * notice says it is ready, with a way to open it.
   */
  async function forkChatParticipantToNewChat(participantId: string, options: ForkToNewChatOptions = {}): Promise<boolean> {
    if (!state.conversation || state.conversation.kind !== "chat") return false;
    return forkChatToNewChat(state.conversation.id, participantId, options);
  }

  /** The same for a member of any chat, open or not (the sidebar's Fork
   *  copies a chat's main session); `options.source` words a refusal of a
   *  chat that is not open. */
  async function forkChatToNewChat(conversationId: string, participantId: string, options: ForkToNewChatOptions = {}): Promise<boolean> {
    if (state.startingChatRef.current) return false;
    state.startingChatRef.current = true;
    state.setError(undefined);
    // Still where she forked from, on the same screen: no other chat
    // opened since (from the sidebar, search or a notice), not New chat or
    // Settings. A click on the open chat counts as an open request too, so the
    // latest request is told by what it was for, never by the count alone.
    const railViewAtClick = state.railViewRef.current;
    const openRequestAtClick = state.openConversationRequestRef.current;
    // A refusal said by a notice once she has gone elsewhere is worded by the
    // chat she forked from (its sessions view names nobody by handle).
    const source = state.conversation?.id === conversationId ? state.conversation : options.source;
    const stillHere = (): boolean =>
      state.railViewRef.current === railViewAtClick &&
      (state.openConversationRequestRef.current === openRequestAtClick || state.openConversationTargetRef.current === conversationId);
    // Checking its CLI can take a moment: said at once, gone once it is made.
    const notice = laterLoadingNotice(t("Forking to a new chat…"));
    let created: Conversation;
    try {
      const result = await window.consensus.createChatConversation({
        runId: crypto.randomUUID(),
        participants: [],
        skipDefaultParticipants: true,
        forkOf: { conversationId, participantId, ...(options.messageId ? { messageId: options.messageId } : {}) }
      });
      created = result.conversation;
    } catch (caught) {
      // Said where she is: in the chat she forked from while it is on
      // screen, or by a notice otherwise (an error banner would be about a
      // chat she is not looking at).
      if (stillHere() && state.conversation?.id === conversationId) state.setError(cleanIpcError(caught));
      else toast.error(sessionsViewText(cleanIpcError(caught), source ? sessionsViewNamesOf(source) : undefined));
      return false;
    } finally {
      notice.end();
      // Made or refused: a new chat she starts meanwhile (she may have gone
      // to New chat) is not held up while this one opens or is listed.
      state.startingChatRef.current = false;
    }
    state.setSummaries((current) => upsertConversationSummary(current, created));
    markOwnChatSeen(created);
    // Fork from here under her message: it waits, unsent, where she types,
    // the caret after it.
    const caret = options.draft ? leaveForkedMessageInComposer(conversationId, options.draft, created.id) : undefined;
    if (stillHere()) {
      requestComposerFocus(created.id, caret);
      state.setRailView("chats");
      const openRequest = state.openConversationRequestRef.current + 1;
      await conversationActions.openConversation(created.id);
      // She opened another chat meanwhile: the request must not take the
      // keyboard whenever she opens this one later.
      if (state.openConversationRequestRef.current !== openRequest) takeComposerFocusRequest(created.id);
    } else {
      const openChat = options.openChat;
      toast.success(t("Forked to a new chat: {title}", { title: created.title }), openChat ? {
        action: {
          label: t("Open"),
          onClick: () => {
            // A notice hands the keyboard back to what had it before, when
            // focus leaves it or the last notice goes (sonner): let it do so
            // now, so it does not take the keyboard from the fork's composer.
            const focused = document.activeElement;
            if (focused instanceof HTMLElement && focused.closest("[data-sonner-toaster]")) focused.blur();
            openChat(created.id);
            // Asked once its open began (an open drops a request for any
            // other chat): taken when its composer appears, or at once when
            // the chat is already on screen.
            requestComposerFocus(created.id, caret);
          }
        }
      } : undefined);
    }
    await conversationActions.refreshConversations().catch(() => undefined);
    return true;
  }

  return { forkChatParticipantToNewChat, forkChatToNewChat };
}
