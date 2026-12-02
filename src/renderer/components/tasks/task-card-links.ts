import { createContext } from "react";

/** "Open in chat" on a task's pending card: the open chat brings its own copy
 *  of the card into view and marks it (chat-conversation-view provides it). */
export const ApprovalLinkContext = createContext<((approvalId: string) => void) | undefined>(undefined);
