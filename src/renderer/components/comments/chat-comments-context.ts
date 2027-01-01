import { createContext } from "react";

import type { ChatComment, SentComment } from "../../../shared/types";
import type { ChatMemberProvider } from "../chat/chat-member-mark";

/** Who a comment can go to, as this chat's view names members. */
export interface CommentMember {
  id: string;
  handle: string;
  name: string;
  provider: ChatMemberProvider;
}

/** The open chat's comments (use-chat-comments.ts). A change that fails is
 *  thrown: the box or row it was made in says why. */
export interface ChatCommentsView {
  conversationId: string;
  members: readonly CommentMember[];
  /** The member a comment goes to: the one named, or the main session once it has left. */
  recipient: (to: string | undefined) => CommentMember | undefined;
  waiting: readonly ChatComment[];
  sent: readonly SentComment[];
  /** The comments on their way, by their ids: until the chat has them, or she called her finger off. */
  sending?: readonly string[];
  /** `takesBack`: it is ⌘Z itself, which is not taken back. */
  save: (comment: ChatComment, takesBack?: boolean) => Promise<void>;
  remove: (id: string, takesBack?: boolean) => Promise<void>;
  /** One comment at once, or the whole batch. */
  send: (comment?: ChatComment) => Promise<void>;
}

/** Absent where there is no chat to send a comment to. */
export const ChatCommentsContext = createContext<ChatCommentsView | undefined>(undefined);
