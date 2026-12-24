import type { ContextType, ReactNode } from "react";

import { OpenChatContext } from "../components/chat/chat-cross-chat-card";
import { ListedChatsContext } from "../components/chat/listed-chats-context";
import { SubagentProvidersContext } from "../components/chat/subagent-providers-context";
import { UrgentAlertActionsContext } from "../components/chat/urgent-alert-context";

interface AppChatContextsProps {
  openChat: (conversationId: string) => void;
  listedChats: ContextType<typeof ListedChatsContext>;
  subagentActions: ContextType<typeof SubagentProvidersContext>;
  urgentAlertActions: ContextType<typeof UrgentAlertActionsContext>;
  children: ReactNode;
}

/** What a chat's messages and side panel do in the app around them (useAppChatContexts). */
export const AppChatContexts = (props: AppChatContextsProps): JSX.Element => (
  <UrgentAlertActionsContext.Provider value={props.urgentAlertActions}>
    <SubagentProvidersContext.Provider value={props.subagentActions}>
      <ListedChatsContext.Provider value={props.listedChats}>
        <OpenChatContext.Provider value={props.openChat}>{props.children}</OpenChatContext.Provider>
      </ListedChatsContext.Provider>
    </SubagentProvidersContext.Provider>
  </UrgentAlertActionsContext.Provider>
);
