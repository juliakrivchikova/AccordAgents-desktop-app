import type { ChatMessage } from "../../shared/types";
import { orderTimelineBottom, withoutRemovedMessages } from "../../shared/timelineBottom";
import type { Row } from "./rows";

/** The rows in the order they are read: by their moment, answers being written last, her messages nobody has taken yet under them. */
export const inOrder = (rows: readonly Row[], messages: readonly ChatMessage[]): Row[] => {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const messageOf = (row: Row): ChatMessage | undefined => byId.get(row.id);
  return orderTimelineBottom(withoutRemovedMessages(rows, messageOf, messages), messageOf, (row) => row.createdAt, messages);
};
