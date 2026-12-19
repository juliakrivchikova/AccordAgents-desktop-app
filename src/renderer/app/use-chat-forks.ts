import * as React from "react";

import { FORK_SOURCE_MESSAGES } from "../../shared/forkToNewChat";
import type { Conversation } from "../../shared/types";
import type { ChatMessageFork } from "../components/chat/chat-message-fork";
import { chatForkCheck, messageForkCheck, type MachineForkHello } from "../components/chat/use-fork-to-new-chat";
import type { SidebarChatFork } from "../components/shell/sidebar-session-context-menu";
import { cleanIpcError } from "../lib/ipc-error";
import type { AppState } from "./app-state";
import type { ChatActions } from "./chat-action-types";

/**
 * The forks offered outside the members' menus, through the same path as
 * their Fork to new chat. Both are stable, reading the app through a ref, so
 * nothing is drawn again for them.
 * - `sidebar`: the sidebar's Fork of a chat, its main session copied. The
 *   open chat is judged as it is shown, any other by its newest messages as
 *   saved, read as the service reads its source (FORK_SOURCE_MESSAGES).
 * - `messages`: Fork from here under a message of the open chat, cut there;
 *   under a User's message it waits in the new chat's composer.
 */
export function useChatForks(
  state: AppState,
  chatActions: ChatActions,
  openChat: (conversationId: string) => void,
  machineSupport: ReadonlyMap<string, MachineForkHello>
): { sidebar: SidebarChatFork; messages: ChatMessageFork } {
  const latest = React.useRef({ state, chatActions, openChat, machineSupport });
  latest.current = { state, chatActions, openChat, machineSupport };
  // The chat the sidebar's menu read last: a refusal of its fork is worded by it.
  const lastRead = React.useRef<Conversation>();
  return React.useMemo(() => {
    const openFork = (id: string): void => latest.current.openChat(id);
    const sidebar: SidebarChatFork = {
      known: (conversationId) => {
        const { state, machineSupport } = latest.current;
        return state.conversation?.id === conversationId
          ? chatForkCheck(state.conversation, state.agents, state.settings, machineSupport)
          : undefined;
      },
      read: async (conversationId) => {
        try {
          const conversation = (await window.consensus.openConversation(conversationId, FORK_SOURCE_MESSAGES))?.conversation;
          lastRead.current = conversation;
          const { state, machineSupport } = latest.current;
          return chatForkCheck(conversation, state.agents, state.settings, machineSupport);
        } catch (caught) {
          return { reason: cleanIpcError(caught) };
        }
      },
      fork: (conversationId, participantId) => {
        const source = lastRead.current?.id === conversationId ? lastRead.current : undefined;
        void latest.current.chatActions.forkChatToNewChat(conversationId, participantId, { openChat: openFork, ...(source ? { source } : {}) });
      }
    };
    const messages: ChatMessageFork = {
      check: (message) => {
        const { state, machineSupport } = latest.current;
        return state.conversation ? messageForkCheck(state.conversation, message, state.agents, state.settings, machineSupport) : undefined;
      },
      fork: (message, check) => {
        const conversationId = latest.current.state.conversation?.id;
        if (!conversationId) return;
        void latest.current.chatActions.forkChatToNewChat(conversationId, check.participantId, {
          openChat: openFork,
          messageId: message.id,
          ...(check.kind === "user" ? { draft: message } : {})
        });
      }
    };
    return { sidebar, messages };
  }, []);
}
