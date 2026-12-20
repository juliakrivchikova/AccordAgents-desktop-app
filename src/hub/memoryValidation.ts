import {
  MEMORY_QUERY_MAX_CHARS,
  MEMORY_SEARCH_DEFAULT_LIMIT,
  MEMORY_SEARCH_MAX_LIMIT,
  type MemoryError
} from "../shared/memory";

/** The member a request is for, as the server's copy of the chat has it. */
export interface MemberContext {
  conversationId: string;
  participantId: string;
  deviceId: string;
  handle: string;
  roleId: string;
  /** The chat's project folder, when the chat has one. */
  projectPath?: string;
}

export const QUERY_RULE = `Search by words under ${MEMORY_QUERY_MAX_CHARS} characters.`;

export function validQuery(query: unknown): query is string {
  return typeof query === "string" && query.length <= MEMORY_QUERY_MAX_CHARS && !query.includes("\u0000");
}

/** The owner's list (Settings → Memory) keeps notes holding every word typed. */
export function searchWords(query: string): string[] {
  return [...new Set(query.toLocaleLowerCase().split(/\s+/).map((word) => word.trim()).filter(Boolean))].slice(0, 12);
}

/** SQL: the ISO time in `column` is strictly before `moment` (any zone or
 *  precision it was written with; one that cannot be read is not). */
export function beforeSql(column: string, moment: string): string {
  return `julianday(${column}) < julianday('${moment.replace(/'/g, "''")}')`;
}

export function clampLimit(limit: unknown): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return MEMORY_SEARCH_DEFAULT_LIMIT;
  return Math.max(1, Math.min(MEMORY_SEARCH_MAX_LIMIT, Math.floor(limit)));
}

export function normalizeHandle(handle: string): string {
  return handle.trim().replace(/^@+/, "").toLowerCase();
}

export function invalid(message: string): { ok: false; error: MemoryError } {
  return { ok: false, error: { code: "invalid_request", message } };
}

export function denied(message: string): { ok: false; error: MemoryError } {
  return { ok: false, error: { code: "access_denied", message } };
}
