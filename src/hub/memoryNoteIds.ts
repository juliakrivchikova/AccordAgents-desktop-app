import type { MemoryError } from "../shared/memory";
import { quote } from "./memoryRows";

/** A note's id as a member passes it: the whole id, or its first characters
 *  as the list and the picked notes show them (memoryShortIds, 8 at least). */
export const NOTE_ID = /^[A-Za-z0-9-]{8,64}$/;

/** A request without a usable note id is told the field to pass (members
 *  sent `id` or a title and were told only "by its id"; 2026-12-01). */
export function noteIdMissing(purpose: string): string {
  return `Pass the id of the note ${purpose} as noteId (the id app_memory_search and the notes list give, not its title).`;
}

/**
 * The note a member names: by its whole id, or by its first characters,
 * among the notes of its places (`scopeSql`; archived too: a retry of an
 * archive finds its note). Several notes starting so: the one this very
 * change or archive was made on when it is a retry (`retried`, its request
 * key: its answer was lost), else refused, naming them, unless only one of
 * them is not archived (the one the list showed). None: the id as given,
 * which the request then does not find. Nothing for a value that is no id
 * (the request says what to pass).
 */
export async function noteNamed(query: <T>(sql: string) => Promise<T[]>, scopeSql: string, noteId: unknown, retried?: string): Promise<string | MemoryError | undefined> {
  if (typeof noteId !== "string" || !NOTE_ID.test(noteId)) return undefined;
  const whole = await query<{ id: string }>(`select id from member_memory_notes where id = ${quote(noteId)} and ${scopeSql};`);
  if (whole.length) return noteId;
  const starting = await query<{ id: string; archivedAt: string | null; lastRequest: string | null }>(`select id, archived_at as archivedAt,
    last_request as lastRequest from member_memory_notes where substr(id, 1, ${noteId.length}) = ${quote(noteId)} and ${scopeSql} order by id limit 6;`);
  const done = retried === undefined ? undefined : starting.find((row) => row.lastRequest?.startsWith(`${retried}:`));
  if (done) return done.id;
  const live = starting.filter((row) => !row.archivedAt);
  if (starting.length > 1 && live.length !== 1) {
    return { code: "invalid_request", message: `Several notes have an id starting with ${noteId}: ${starting.map((row) => row.id).join(", ")}. Pass more of the id.` };
  }
  return (starting.length > 1 ? live[0] : starting[0])?.id ?? noteId;
}
