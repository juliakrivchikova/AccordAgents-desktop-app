import type { Row } from "./rows";

/** What a row of a chat is drawn as. */
export type RowKind = "message" | "request" | "document" | "accord" | "finished";

export const kindOf = (_row: Row): RowKind => "message";
