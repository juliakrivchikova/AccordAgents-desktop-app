import type { ChatComment, SentComment } from "./chatComments";
import type { ChatParticipant } from "./members";
import type { ConversationMetadata } from "./conversations";

// --- Papers in windows of their own ------------------------------------------
// The User, 2027-01-02: a paper opens in a window of its own, as Tasks does;
// the papers of every chat are the tabs of one window, and a tab can be taken
// out into its own. The main process keeps which tabs stand in which window
// (main/desktopApp/paperWindows.ts); a window draws what it is sent.

/** Where a text is read: the word at its upper edge, by its place in the text, and how far under that edge it stands. */
export interface ReadingPlace {
  at: number;
  top: number;
}

/** Where an opened document lands: one of its versions, or the newest draft
 *  a member submitted to it (a card in the chat opens both), or a comment or
 *  a question in its text (`at`, by its id; `version`: the one the comment was
 *  written on). Without one it opens as it is. */
export type ArtifactFocus = { version: number } | { draftAuthor: string } | { at: string; version?: number };

export interface PaperTab {
  conversationId: string;
  artifactId: string;
  /** As its window knew it last. */
  name: string;
  /** Where its text was read before it came into this window. */
  place?: ReadingPlace;
  /** What a link to it led to; each press of one has a number of its own, and is followed once. */
  focus?: { seq: number; place: ArtifactFocus };
}

/** `beside`: next to the tab it is opened from, a paper that one links to; else after them all. */
export type OpenPaperRequest = Omit<PaperTab, "focus"> & { beside?: boolean; focus?: ArtifactFocus };

/** A tab from another window that is held over this one's row of tabs. */
export interface TabOver {
  /** Where the pointer is, from the left edge of the page. */
  x: number;
}

export interface PaperWindowState {
  tabs: readonly PaperTab[];
  active?: string;
  /** The other windows of papers, by the paper each of them shows. */
  others: readonly { id: number; name: string }[];
  over?: TabOver;
}

/** What the app's window knows of them. */
export interface PapersInWindows {
  /** Every paper with a tab. */
  papers: readonly string[];
  /** The ones on her screen there. */
  onScreen: readonly string[];
}

/** What is done with the tabs of the window that asks. */
export type PaperTabsChange =
  | { type: "select" | "close"; artifactId: string }
  | { type: "name"; artifactId: string; name: string }
  | { type: "order"; artifactId: string; index: number }
  /** `to`: another window, by its id; none, a new one. */
  | { type: "move"; artifactId: string; to?: number; place?: ReadingPlace }
  /** Held outside the row it was taken from. `x`, `y`: the pointer on the screen; `grip`: where in its window the pointer holds it. */
  | { type: "drag"; artifactId: string; x: number; y: number; grip: { x: number; y: number }; place?: ReadingPlace }
  /** Where among the tabs of this window the one held over it would stand. */
  | { type: "over"; index: number }
  | { type: "drop" | "cancel" }
  /** The window itself: it is neither minimized nor covered, or is no more. */
  | { type: "seen"; isSeen: boolean };

/** What the window of a paper knows of its chat: who is in it, and the User's comments. */
export interface PaperChat {
  id: string;
  title: string;
  metadata: Pick<ConversationMetadata, "chatView" | "mainSessionParticipantId"> & {
    participants?: ChatParticipant[];
    waitingComments?: ChatComment[];
    sentComments?: SentComment[];
  };
}
