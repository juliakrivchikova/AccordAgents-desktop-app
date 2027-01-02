import { createContext } from "react";
import type { ChatFeedPicture, ChatPictureFeed, FileCommentPlace, RepoFileOpenAction } from "../../../shared/types";

/** Where a message is drawn: a thread (a file opened from it can come back to it) or a member's session; neither on the main timeline. */
export const FilePanelOriginContext = createContext<{ threadRootId?: string; memberId?: string }>({});

/** The feed a picture drawn there is flipped through. */
export function pictureFeedOf({ threadRootId, memberId }: { threadRootId?: string; memberId?: string }): ChatPictureFeed {
  if (threadRootId) return { kind: "thread", rootMessageId: threadRootId };
  return memberId ? { kind: "member", participantId: memberId } : { kind: "main" };
}

/**
 * Set around a message's content. A member on a cloud machine writes paths on
 * that machine; the User's computer does not have them, so its file links show
 * as text that says so instead of opening a local copy (User, 2026-10-30).
 */
export const FileLinkAuthorContext = createContext<{ cloud: boolean; machineId?: string }>({ cloud: false });

export const CLOUD_FILE_LINK_TITLE = "This file is on the member's cloud machine, not on this computer. Ask them to send it as a paper or an image.";

/** A picture the viewer shows: a chat's attachment, or a file on this computer (`path`). */
export type ViewerPicture = Pick<ChatFeedPicture, "id" | "filename">
  & Partial<Omit<ChatFeedPicture, "id" | "filename">>
  & { path?: string; width?: number; height?: number };

/** What a picture is an option of a question for. */
export interface PictureOption {
  /** The picture. */
  id: string;
  number: number;
  label: string;
  description?: string;
  isRecommended: boolean;
}

/** The pictures opened are the options of a question: the viewer names each, and she picks it there. */
export interface PictureChoice {
  question: string;
  options: readonly PictureOption[];
  /** The pictures chosen as it was opened. */
  chosen: readonly string[];
  /** Picks an option, or takes back one of several. Absent where the question is only read. */
  pick?: (pictureId: string) => void;
  /** She may pick several: the viewer stays open. */
  several: boolean;
}

/** A verified file or image attachment from the current conversation. */
export interface ChatAttachmentOpenItem {
  attachmentId: string;
  kind: "image" | "file";
  filename: string;
  returnThreadRootId?: string;
  /** A picture's feed, and the pictures shown beside it, flipped through until the feed's are listed. */
  feed?: ChatPictureFeed;
  beside?: readonly ViewerPicture[];
  /** They are options of a question. */
  choice?: PictureChoice;
}

/** Opens an attached image or file via the chat's unified file-open flow; absent where there is no chat view. */
export const AttachmentPanelContext = createContext<{
  defaultFileOpenAction?: RepoFileOpenAction | null;
  requestOpenAttachment?: (item: ChatAttachmentOpenItem, explicitAction?: RepoFileOpenAction) => Promise<void>;
  beginFileAttachmentOpen?: () => number;
  openFileAttachment?: (target: { path: string; displayTitle?: string; returnThreadRootId?: string; conversationId?: string; requestToken?: number }) => void;
}>({});

/** Opens the files a member's reply changed in the side panel (its card's
 *  rows and Review), and the file or the change a comment is on; absent where
 *  there is no panel. */
export const FileChangesPanelContext = createContext<{
  openFileChange?: (target: { messageId: string; path: string; returnThreadRootId?: string }) => void;
  openChangesReview?: (target: { messageId: string; returnThreadRootId?: string }) => void;
  openCommented?: (place: FileCommentPlace) => void;
}>({});
