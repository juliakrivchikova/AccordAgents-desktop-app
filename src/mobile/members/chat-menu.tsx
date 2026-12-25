import { GitForkIcon } from "@phosphor-icons/react";
import { useState, type RefObject } from "react";
import { FORK_TO_NEW_CHAT_LABEL } from "../../shared/forkToNewChat";
import { Layer } from "../app/layer";
import { Menu, MenuItem } from "../kit/menu";
import type { Chat } from "../protocol/chats";
import { mainSessionOf } from "../view/members";
import { useFork, type ForkRun } from "./fork";

interface ChatMenuProps {
  chat: Chat;
  anchor: RefObject<HTMLButtonElement>;
  /** The member whose session is open; without it the main session. */
  memberId?: string;
}

/** The menu under a chat's title (the layer "chat-menu"), with the fork it starts. */
export const ChatMenu = ({ chat, anchor, memberId = mainSessionOf(chat) }: ChatMenuProps): JSX.Element | null => {
  const [starting, setStarting] = useState(false);
  if (!memberId) return null;
  return (
    <Layer name="chat-menu">
      {() => <Menu anchor={anchor} label={chat.title}><ForkItem key={memberId} chatId={chat.id} memberId={memberId} run={{ starting, setStarting }} /></Menu>}
    </Layer>
  );
};

const ForkItem = ({ chatId, memberId, run }: { chatId: string; memberId: string; run: ForkRun }): JSX.Element => {
  const { note, start } = useFork(chatId, memberId, run);
  return <MenuItem icon={GitForkIcon} note={note} stays disabled={!start} onSelect={() => start?.()}>{FORK_TO_NEW_CHAT_LABEL}</MenuItem>;
};
