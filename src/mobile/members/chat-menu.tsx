import { GitForkIcon } from "@phosphor-icons/react";
import type { RefObject } from "react";
import { FORK_TO_NEW_CHAT_LABEL } from "../../shared/forkToNewChat";
import { Layer } from "../app/layer";
import { Menu, MenuItem } from "../kit/menu";
import type { Chat } from "../protocol/chats";
import { mainSessionOf } from "../view/members";
import { useFork } from "./fork";

interface ChatMenuProps {
  chat: Chat;
  anchor: RefObject<HTMLElement>;
  /** The member whose session is open; without it the main session. */
  memberId?: string;
}

/** The menu under a chat's title (the layer "chat-menu"), with the fork it starts. */
export const ChatMenu = ({ chat, anchor, memberId = mainSessionOf(chat) }: ChatMenuProps): JSX.Element | null => memberId ? (
  <Layer name="chat-menu">
    {() => <Menu anchor={anchor} label={chat.title}><ForkItem key={memberId} chatId={chat.id} memberId={memberId} /></Menu>}
  </Layer>
) : null;

const ForkItem = ({ chatId, memberId }: { chatId: string; memberId: string }): JSX.Element => {
  const { note, start } = useFork(chatId, memberId);
  return <MenuItem icon={GitForkIcon} note={note} stays disabled={!start} onSelect={() => start?.()}>{FORK_TO_NEW_CHAT_LABEL}</MenuItem>;
};
