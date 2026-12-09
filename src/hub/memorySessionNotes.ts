import {
  MEMORY_FULL_NOTES_MAX_BYTES,
  MEMORY_SKILLS_KNOWN_MAX,
  MEMORY_SKILLS_MAX,
  memoryFullNoteText,
  type MemoryFullNote,
  type MemoryFullNotesValue,
  type MemoryShownNote,
  type MemorySkillNote,
  type MemorySkillsValue
} from "../shared/memory";
import { parseTags, quote, summaryOf, type Row } from "./memoryRows";

/** What a member's sessions get of the notes beyond their list lines: the
 *  notes marked to load in full, and the runbooks given as skills. */

type Query = <T>(sql: string) => Promise<T[]>;

const CLI_MEMORY_TAG = "cli-memory";

/** A note of the asking chat's own (its project, the member's role, the
 *  chat): a member sees no other project's, role's or chat's notes, so any
 *  note it sees that is not global is its own. */
export function isNear(row: { scope: string }): boolean {
  return row.scope !== "global";
}

/** A note's group in the list: the User's preferences, the chat's own notes,
 *  global ones, then copies of the CLIs' own memory (the chat's first). */
export function listGroup(row: Row): number {
  const tags = parseTags(row.tagsJson);
  if (tags.includes(CLI_MEMORY_TAG)) return isNear(row) ? 3 : 4;
  if (tags.includes("preference")) return 0;
  return isNear(row) ? 1 : 2;
}

/** A runbook with a description: a skill in the member's skill list
 *  (the User, 2026-12-08), not a line of its notes list. */
function isSkillRow(row: Row): boolean {
  return row.kind === "runbook" && Boolean(row.description);
}

/** The runbooks a member gets as skills, in the list's order (the chat's own
 *  first), at most MEMORY_SKILLS_MAX. Only these leave its notes list and
 *  picks: one past the limit stays a line of the list. */
export function skillRows(ordered: Row[]): Row[] {
  return ordered.filter(isSkillRow).slice(0, MEMORY_SKILLS_MAX);
}

/** The notes marked to load in full, as many as fit
 *  MEMORY_FULL_NOTES_MAX_BYTES (counted as the app writes them); a note
 *  that does not fit leaves room for a smaller one after it. By the list's
 *  groups (the User's preferences first), then the last changed first: not
 *  by reads, so reading a note does not push another out and bring it back
 *  to every session again. */
export async function fullNotesOf(query: Query, ordered: Row[], shortIds: Map<string, string>): Promise<MemoryFullNotesValue> {
  const marked = ordered.filter((row) => Number(row.loadFullContent) === 1)
    .sort((left, right) => listGroup(left) - listGroup(right) || (left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0) ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  if (!marked.length) return { notes: [], more: 0 };
  const bodies = new Map((await query<{ id: string; body: string }>(
    `select id, body from member_memory_notes where id in (${marked.map((row) => quote(row.id)).join(", ")});`)).map((row) => [row.id, row.body]));
  const notes: MemoryFullNote[] = [];
  let bytes = 0;
  for (const row of marked) {
    const body = bodies.get(row.id);
    if (body === undefined) continue;
    const note: MemoryFullNote = { ...summaryOf(row), body };
    const size = Buffer.byteLength(memoryFullNoteText(note, shortIds.get(row.id))) + 2;
    if (bytes + size > MEMORY_FULL_NOTES_MAX_BYTES) continue;
    notes.push(note);
    bytes += size;
  }
  return { notes, more: marked.length - notes.length };
}

/** The runbooks with a description among the notes a member sees (in the
 *  list's order: the chat's own first), with the body of each the asking
 *  app does not know at its version (`known`). */
export async function skillsOf(query: Query, ordered: Row[], known: unknown): Promise<MemorySkillsValue> {
  const knownAt = new Map<string, number>();
  if (Array.isArray(known)) {
    for (const item of (known as Array<Partial<MemoryShownNote> | undefined>).slice(0, MEMORY_SKILLS_KNOWN_MAX)) {
      if (item && typeof item.id === "string" && Number.isSafeInteger(item.version)) knownAt.set(item.id, Number(item.version));
    }
  }
  const described = skillRows(ordered);
  const wanted = described.filter((row) => knownAt.get(row.id) !== Number(row.version));
  const bodies = wanted.length
    ? new Map((await query<{ id: string; body: string }>(
      `select id, body from member_memory_notes where id in (${wanted.map((row) => quote(row.id)).join(", ")});`)).map((row) => [row.id, row.body]))
    : new Map<string, string>();
  const skills: MemorySkillNote[] = described.map((row) => {
    const body = bodies.get(row.id);
    return { ...summaryOf(row), description: row.description ?? "", ...(body !== undefined ? { body } : {}) };
  });
  return { skills };
}
