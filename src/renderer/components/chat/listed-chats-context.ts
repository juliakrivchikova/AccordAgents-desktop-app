import { createContext } from "react";

import type { ConversationSummary } from "../../../shared/types";

/** What a link needs of a chat of the chat list. */
export type ListedChat = Pick<ConversationSummary, "title" | "chatParticipants" | "mainSessionId">;

/** The chats of the chat list by id: a reference to a chat shows its title as
 *  it is now. */
export const ListedChatsContext = createContext<ReadonlyMap<string, ListedChat>>(new Map());

/** Opens another chat by a link in a message, a card or a task. */
export const OpenChatContext = createContext<((conversationId: string) => void) | undefined>(undefined);

/** The chat whose message, or the chat beside which a task, is being drawn;
 *  null for a task on the board, beside none; undefined elsewhere, where a
 *  reference to a chat is only its words. */
export const MessageChatContext = createContext<string | null | undefined>(undefined);
