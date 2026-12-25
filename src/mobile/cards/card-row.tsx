import type { Chat } from "../protocol/chats";
import type { Row } from "../view/rows";

/** A request in its place in the chat: answered, its folded record; waiting, the line that opens it. */
export const CardRow = ({ row }: { row: Row; chat: Chat }): JSX.Element => <p className="text-note text-quiet">{row.content}</p>;
