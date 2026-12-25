import type { Chat } from "../protocol/chats";
import type { Row } from "../view/rows";
import { Steps } from "./steps";

interface MessageProps {
  row: Row;
  chat: Chat;
  /** A member's name and picture above its words, as in chats without a main session. */
  attributed?: boolean;
}

/** One message: hers, a member's with its words and steps as they are written, or a line of the app. */
export const Message = ({ row, chat }: MessageProps): JSX.Element => (
  <>
    <Steps row={row} chat={chat} />
    <p className="text-reading whitespace-pre-wrap">{row.content}</p>
  </>
);
