export const SQLITE_MIGRATION_TIMEOUT_MS = 120_000;

/** A message row that may be a member's reply not ended yet: its JSON (as
 *  JSON.stringify writes it) holds a pending status somewhere. A superset —
 *  a nested status matches too — that the exact check then narrows. It never
 *  parses the row, so it cannot fail on one, and it is the condition of the
 *  partial index `idx_conversation_messages_pending_reply`: a query uses that
 *  index only while it states this very expression. The index is made once
 *  by name, so a change here needs a new index name as well. */
export const pendingReplyRowHintSql = (column: string): string => `instr(${column}, '"status":"pending"') > 0`;

/** A message row that may hold an urgent alert's card, the same way: a
 *  superset the exact check (`isOpenUrgentAlertMessage`) then narrows, and
 *  the condition of the partial index `idx_conversation_messages_urgent_alert`. */
export const urgentAlertRowHintSql = (column: string): string => `instr(${column}, '"urgentAlert":') > 0`;

/** A message row that may be a request asked to be answered within its
 *  requester's call (resumeRequester false), the same way: the condition of
 *  the partial index `idx_conversation_messages_inline_request`, used only
 *  while a query states this very expression. */
export const inlineRequestRowHintSql = (column: string): string => `instr(${column}, '"resumeRequester":false') > 0`;

/** The restart recovery owner checks request rows in running/resuming states
 * and items waiting for approval, including requests outside the open page. */
export const openRequestRowHint = `(instr(payload_json, '"participantRequest":') > 0 and
  (instr(payload_json, '"status":"running"') > 0 or instr(payload_json, '"status":"resuming_requester"') > 0 or
   instr(payload_json, '"status":"pending_approval"') > 0))`;
