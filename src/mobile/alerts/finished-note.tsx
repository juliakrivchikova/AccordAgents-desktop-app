import type { Chat } from "../protocol/chats";
import type { Row } from "../view/rows";

/** The note that a member's turn has ended: it leads to the reply, and she can take it away. */
export const FinishedNote = ({ row }: { row: Row; chat: Chat }): JSX.Element => <p className="text-note text-quiet">{row.content}</p>;
