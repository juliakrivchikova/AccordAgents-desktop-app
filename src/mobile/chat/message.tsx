import type { ReactNode } from "react";
import type { Chat } from "../protocol/chats";
import type { Row } from "../view/rows";
import { Steps } from "./steps";

interface MessageProps {
  row: Row;
  chat: Chat;
  /** A member's name and picture above its words, as in chats without a main session. */
  attributed?: boolean;
  /** At the start of its head line, where a name would stand: how long the turn takes. */
  head?: ReactNode;
  /** The tasks given in it: between what a finished turn did and its answer, and under what a running one has written. */
  tasks?: ReactNode;
}

/** One message: hers, a member's with its words and steps as they are written, or a line of the app. */
export const Message = ({ row, chat, head, tasks }: MessageProps): JSX.Element => (
  <article className="flex flex-col gap-2">
    {head && <div className="flex min-h-8 items-center gap-2 text-caption text-quiet">{head}</div>}
    <Steps row={row} chat={chat} />
    {row.status !== "pending" && tasks}
    {row.content && <p className="text-reading whitespace-pre-wrap">{row.content}</p>}
    {row.status === "pending" && tasks}
  </article>
);
