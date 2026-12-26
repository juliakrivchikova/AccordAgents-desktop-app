import { createContext } from "react";

/** "Open in chat" on a task's pending card: the open chat brings its own copy
 *  of the card into view and marks it, in the session of the member that
 *  raised it when one is named (chat-conversation-view provides it). */
export type OpenChatCard = (approvalId: string, participantId?: string) => void;

export const ApprovalLinkContext = createContext<OpenChatCard | undefined>(undefined);
