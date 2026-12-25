import type { Chat } from "../protocol/chats";
import type { Row } from "../view/rows";

/** What a member did in this turn, one line for each step, the last ones first to be there while it runs. */
export const Steps = (_props: { row: Row; chat: Chat }): JSX.Element | null => null;
