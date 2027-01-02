import { createContext } from "react";

import type { ChatComment, PaperSent, SentComment } from "../../../shared/types";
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
  /** The papers whose unsent answers are in `waiting` by now: until then only the paper says it has any. With its questions that have no answer, for one that has some. */
  read?: ReadonlyMap<string, readonly string[] | undefined>;
  /** Whether a paper has anything of hers that is not in it as sent: also an answer on its way to it, or to her server. */
  hasUnsent?: (artifactId: string) => boolean;
  /** Whether a paper keeps her answers itself: then they go with Send all alone, to its author. */
  keepsAnswers: (artifactId: string) => boolean;
  /** The paper, where sending what is on it now also publishes and signs it; none, it only sends. */
  signs: (artifactId: string) => readonly PaperSent[];
  /** What is on its way, by its ids, and the batch it goes with by its key: until the chat has it, or she called her finger off. */
  sending?: readonly string[];
  /** `takesBack`: it is ⌘Z itself, which is not taken back. */
  save: (comment: ChatComment, takesBack?: boolean) => Promise<void>;
  remove: (id: string, takesBack?: boolean) => Promise<void>;
  /** One comment at once, or what waits on one paper or on files and replies (batchKey). `papers` are published with it.
   *  False: she called her finger off, and it all waits as before. */
  send: (what: { comment: ChatComment; batch?: undefined; papers?: undefined } | { batch: string; comment?: undefined; papers?: readonly PaperSent[] }) => Promise<boolean>;
}

/** Absent where there is no chat to send a comment to. */
export const ChatCommentsContext = createContext<ChatCommentsView | undefined>(undefined);
