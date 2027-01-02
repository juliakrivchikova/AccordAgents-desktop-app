import { createContext } from "react";

import type { ChatComment, DecisionComment, PaperSent, SentComment } from "../../../shared/types";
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
  /** Not sent: her comments, then her answers that wait in the papers themselves. */
  waiting: readonly ChatComment[];
  sent: readonly SentComment[];
  /** Her answers in a message that the papers do not know of yet: `sent` has them too. */
  underway?: readonly DecisionComment[];
  /** Whether a paper has anything of hers that is not in it as sent: also an answer on its way to it, or to her server. */
  hasUnsent?: (artifactId: string) => boolean;
  /** Whether a paper keeps her answers itself: then they go with Send all alone, to its author. */
  keepsAnswers: (artifactId: string) => boolean;
  /** The papers that sending it all now also publishes and signs; none, it only sends. */
  signs: readonly PaperSent[];
  /** The same where only what is on this paper is sent. */
  signsOf?: (artifactId: string) => readonly PaperSent[];
  /** What is on its way, by its ids: until the chat has it, or she called her finger off. */
  sending?: readonly string[];
  /** `takesBack`: it is ⌘Z itself, which is not taken back. */
  save: (comment: ChatComment, takesBack?: boolean) => Promise<void>;
  remove: (id: string, takesBack?: boolean) => Promise<void>;
  /** One comment at once, or the whole batch: of one paper alone with `paper`. `papers` are published with it.
   *  False: she called her finger off, and it all waits as before. */
  send: (what?: { comment?: ChatComment; paper?: string; papers?: PaperSent[] }) => Promise<boolean>;
}

/** Absent where there is no chat to send a comment to. */
export const ChatCommentsContext = createContext<ChatCommentsView | undefined>(undefined);
