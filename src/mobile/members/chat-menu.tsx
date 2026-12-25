import type { RefObject } from "react";
import type { Chat } from "../protocol/chats";

interface ChatMenuProps {
  chat: Chat;
  anchor: RefObject<HTMLButtonElement>;
  /** The member whose session is open; without it the main session. */
  memberId?: string;
}

/** The menu under a chat's title (the layer "chat-menu"), with the fork it starts. */
export const ChatMenu = (_props: ChatMenuProps): JSX.Element | null => null;
