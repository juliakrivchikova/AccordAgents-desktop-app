import type { DecisionOption, LockedChangeOutcome, PhoneConfirmation } from "./artifacts";
import type { ChatImageAttachment, ChatImageInput } from "./messages";
import type { PaperSent } from "./papers";

/** One line a comment is about, as it stood when the User wrote it. */
export interface CommentedLine {
  /** On a change: a line it added or took out; none, a line it left as it was. */
  kind?: "added" | "removed";
  /** Its number before the change (`old`) and in the file as it is (`new`). */
  old?: number;
  new?: number;
  text: string;
}

/** Lines of a file, or of a change to it. */
export interface FileCommentPlace {
  kind: "file";
  /** The file on the device it is on (absolute), and as the app shows it. */
  path: string;
  displayPath: string;
  /** Which lines, in the User's words: "lines 23-26", "removed line 29". */
  where: string;
  /** Written on a reply's recorded change, not on the file as it is: that reply. */
  changeOf?: string;
  lines: CommentedLine[];
  /** Lines past what a comment keeps of a long selection. */
  linesLeftOut?: number;
}

/** A piece of a document's text as it reads (documentText.ts), found again in
 *  a later version by its words and by what stood around them. */
export interface Passage {
  from: number;
  to: number;
  /** The words themselves; of a very long piece, its beginning. */
  quote: string;
  before: string;
  after: string;
}

/** A picture a comment is on, the whole of it: its file, by the name it is shown under. */
export interface CommentedPicture {
  id: string;
  filename: string;
  /** When they could be told: the phone keeps its place by them. */
  width?: number;
  height?: number;
}

/** A piece of a version of an artifact. */
export interface ArtifactCommentPlace {
  kind: "artifact";
  artifactId: string;
  /** Its name when the comment was written. */
  name: string;
  version: number;
  /** That was the Draft then: nobody is told its number. */
  draft?: true;
  passage: Passage;
  /** On this picture of the artifact: `passage` is where it stands in the text. */
  picture?: CommentedPicture;
}

/** A member's reply in the chat, and who wrote it. */
export interface CommentedReply {
  messageId: string;
  author: { id: string; /** Its handle then. */ handle: string };
}

/** A piece of a reply, or a picture in it. */
export interface ReplyCommentPlace extends CommentedReply {
  kind: "reply";
  /** Which of the reply's texts `passage` is a piece of: none, its final one;
   *  else one it wrote during its turn (ReplyText, src/renderer). */
  part?: string;
  /** Of a picture: its name. */
  passage: Passage;
  picture?: CommentedPicture;
}

/** A question to the User that stands in an artifact: the comment is her answer. */
export interface DecisionPlace {
  kind: "decision";
  artifactId: string;
  /** Its name when she answered. */
  name: string;
  version: number;
  /** As ArtifactCommentPlace.draft. */
  draft?: true;
  /** The question's card (DecisionCard.id). */
  decisionId: string;
  question: string;
  /** The option she picked, which is also the comment's text, with what she wrote about it after it (answerText, decisionCards.ts); none, the words are her own. */
  option?: DecisionOption;
  /** The question asks to change locked text: what that text would become. */
  wording?: string;
  /** With `wording`: the piece of the locked text it takes the place of; absent, all of that text. */
  replaces?: string;
  /** What she had answered and sent before this, when she changed it. */
  before?: string;
  /** She allowed that, and what came of it, as her server says it. */
  outcome?: LockedChangeOutcome;
  /** The chat the paper was written in, where a task of another chat asks its question. */
  conversationId?: string;
  /** No question of its text: a member asks the User to sign this version (PaperSignRequest), and the task's card stands for that.
   *  `by`: who asked, by handle, also once it has left the chat and the card is another's. */
  sign?: { requestId: string; version: number; by: string };
}

/** What a comment is about. */
export type CommentPlace = FileCommentPlace | ArtifactCommentPlace | ReplyCommentPlace | DecisionPlace;

/** The User's comment on a place, or her answer to a question, for one member. Until it is sent it waits
 *  with its chat (ConversationMetadata.waitingComments); then it is part of
 *  her message (ChatMessageMetadata.comments). */
export interface ChatComment {
  id: string;
  /** The member it is for. */
  to: string;
  text: string;
  createdAt: string;
  place: CommentPlace;
  /** The pictures she attached to it, kept with the chat's other files. Once it is sent they are among its message's own (ChatMessageMetadata.imageAttachments). */
  images?: ChatImageAttachment[];
  /** Of an answer that was sent: when she picked it, by the clock of the paper that kept it. `createdAt` is when it went. */
  pickedAt?: string;
  /** With an answer that allows a change of locked text, from her phone. */
  confirmation?: PhoneConfirmation;
}

/** The User's answer to a question of an artifact, as it waits or was sent. */
export type DecisionComment<T extends ChatComment = ChatComment> = T & { place: DecisionPlace };

/** A sent comment its member has not taken off yet. */
export interface SentComment extends ChatComment {
  messageId: string;
}

export type ChatCommentsRequest = { conversationId: string } & (
  /** Who a comment on this file is for unless the User picks another. */
  | { action: "recipient"; path: string }
  /** Into the batch, or a waiting one's new text, member or pictures. `images`: all it has now; absent, it keeps its own. */
  | { action: "save"; comment: ChatComment; images?: ChatImageInput[] }
  | { action: "remove"; id: string }
  | SendCommentsRequest
);

/** One comment at once, or a `batch` (batchKey): all that waits on one paper, with her unsent answers in it, or on files
 *  and replies. `papers` are published, and signed, with it (Send and sign, or Publish with something to send). */
export type SendCommentsRequest = { action: "send"; runId: string; papers?: PaperSent[] } & (
  | { comment: ChatComment; images?: ChatImageInput[]; batch?: undefined }
  | { batch: string; comment?: undefined; images?: undefined }
);

export interface ChatCommentsResult {
  /** The answer to "recipient". */
  to?: string;
  /** The answer to the others: the batch and the sent comments after it. */
  waiting?: readonly ChatComment[];
  sent?: readonly SentComment[];
  /** She did not confirm a change of locked text: nothing was sent. */
  declined?: true;
  warnings?: string[];
}
