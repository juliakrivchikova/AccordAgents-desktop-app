import { useEffect, useRef } from "react";

import type { TaskChatTarget } from "../../../shared/tasks";

/** The main window shows a chat the board's Open in chat asked for: at its
 *  message when one is named (a card waiting for the User), else at its end,
 *  where its pending cards are. */
export function useTaskChatOpens(navigation: {
  openChat: (conversationId: string) => void;
  openChatMessage: (target: { conversationId: string; messageId: string; threadRootId?: string }) => void;
}): void {
  const latest = useRef(navigation);
  latest.current = navigation;
  useEffect(() => window.consensus?.onTaskChatOpen?.((target: TaskChatTarget) => {
    if (target.messageId) latest.current.openChatMessage({ conversationId: target.conversationId, messageId: target.messageId });
    else latest.current.openChat(target.conversationId);
  }), []);
}
