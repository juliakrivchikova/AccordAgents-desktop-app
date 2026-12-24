import { createContext } from "react";

import type { ConversationSummary } from "../../../shared/types";

/** The chats of the chat list by id: a reference to a chat shows its title as
 *  it is now. */
export const ListedChatsContext = createContext<ReadonlyMap<string, Pick<ConversationSummary, "title">>>(new Map());

/** Opens another chat from a message, as the sidebar does. */
export const OpenChatContext = createContext<((conversationId: string) => void) | undefined>(undefined);

/** The chat whose message is being drawn; none outside a message. */
export const MessageChatContext = createContext<string | undefined>(undefined);
