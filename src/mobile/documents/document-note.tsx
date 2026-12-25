import type { Chat } from "../protocol/chats";
import type { Row } from "../view/rows";

/** The line of a document written or changed in this chat; it opens the document. */
export const DocumentNote = ({ row }: { row: Row; chat: Chat }): JSX.Element => <p className="text-note text-quiet">{row.content}</p>;
