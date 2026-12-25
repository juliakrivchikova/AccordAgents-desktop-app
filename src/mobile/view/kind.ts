import { noteOf } from "./documents";
import type { Row } from "./rows";

/** What a row of a chat is drawn as. The start of an Accord is a message with words of its own. */
export type RowKind = "message" | "request" | "document" | "accord" | "alert" | "finished";

export const kindOf = (row: Row): RowKind => {
  if (row.finishedNote) return "finished";
  if (row.urgentAlert) return "alert";
  if (row.accordClosed) return "accord";
  return noteOf(row) ? "document" : "message";
};
