import type { Chat } from "../protocol/chats";
import type { Row } from "../view/rows";

/** The open Accord of this chat: one line above the composer that opens it. Nothing without one. */
export const AccordLine = (_props: { chat: Chat }): JSX.Element | null => null;

/** An Accord's start or closing line in its place in the chat. */
export const AccordRow = ({ row }: { row: Row; chat: Chat }): JSX.Element => <p className="text-note text-quiet">{row.content}</p>;
