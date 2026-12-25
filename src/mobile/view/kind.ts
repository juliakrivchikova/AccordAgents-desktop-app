import { launchOf, noteOf } from "./documents";
import type { Row } from "./rows";

/** What a row of a chat is drawn as. */
export type RowKind = "message" | "request" | "document" | "accord" | "alert" | "finished";

export const kindOf = (row: Row): RowKind => {
  if (row.finishedNote) return "finished";
  if (row.urgentAlert) return "alert";
  if (row.accordClosed || launchOf(row)) return "accord";
  return noteOf(row) ? "document" : "message";
};
