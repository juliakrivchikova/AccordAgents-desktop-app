import { createContext } from "react";

import type { ConversationSummary } from "../../../shared/types";

export type ListedChat = Pick<ConversationSummary, "title" | "mainSessionKind">;

/** The chats of the chat list by id: what a reference to a chat shows of it,
 *  its title and its agent as they are now. */
export const ListedChatsContext = createContext<ReadonlyMap<string, ListedChat>>(new Map());
