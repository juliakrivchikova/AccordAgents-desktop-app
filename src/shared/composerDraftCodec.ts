/**
 * How a composer draft is written to the profile and compared. A draft is
 * JSON data, except that an object may hold a property set to `undefined` on
 * purpose: the New chat screen's "Local" and "CLI default" picks are such
 * properties, and their presence overrides the configured machine and model
 * (participant-run-location.tsx). IndexedDB keeps them (structured clone);
 * plain JSON drops them, which turned a Local pick into the default remote
 * machine after a restart. So `undefined` is written as UNDEFINED_MARK and
 * read back as an own property.
 */

export const UNDEFINED_MARK = "$accordagents-undefined";

/** The IndexedDB row that tells a copy this app wrote from one made anew.
 *  Its key there is DRAFT_GENERATION_ROW, not a string: 1.11.23 and older
 *  read only string keys and never remove a row they did not read. Between
 *  the window and the main process it travels as DRAFT_GENERATION_KEY. */
export const DRAFT_GENERATION_KEY = "\u0000accordagents-drafts-generation";
export const DRAFT_GENERATION_ROW: readonly string[] = ["accordagents-drafts-generation"];

/** An IndexedDB value the window replaced while it was in no other place,
 *  kept in the same database under a key 1.11.23 does not read
 *  (`[DRAFT_ASIDE_ROW, draft, id]`) until the profile keeps it aside. Between
 *  the window and the main process it travels as an aside key. The parts of
 *  one composer's version share an id: kept aside together, as one version. */
const DRAFT_ASIDE_ROW = "accordagents-drafts-aside";
const DRAFT_ASIDE_PREFIX = "\u0000accordagents-drafts-aside\u0000";

/** A composer's parts (keys are `<part>|<composer>`); the New chat screen's
 *  files are kept per folder (`files|new:<folder>`). */
export const DRAFT_PARTS = ["text", "skills", "plugins", "files", "images", "provider", "overrides", "overrideFor", "folder", "comments", "words"] as const;

export function draftAsideKey(draft: string, id: string): string {
  return `${DRAFT_ASIDE_PREFIX}${id}\u0000${draft}`;
}

/** The version an aside key belongs to; undefined for any other key. */
export function asideIdOf(key: string): string | undefined {
  const draft = asideDraftOf(key);
  return draft === undefined ? undefined : key.slice(DRAFT_ASIDE_PREFIX.length, key.length - draft.length - 1);
}

/** The draft an aside key keeps a value of; undefined for any other key. */
export function asideDraftOf(key: string): string | undefined {
  if (!key.startsWith(DRAFT_ASIDE_PREFIX)) return undefined;
  const rest = key.slice(DRAFT_ASIDE_PREFIX.length);
  const split = rest.indexOf("\u0000");
  return split > 0 && split < rest.length - 1 ? rest.slice(split + 1) : undefined;
}

/** A row only IndexedDB holds: the generation mark or a value kept aside. */
export function browserOnlyDraftKey(key: string): boolean {
  return key === DRAFT_GENERATION_KEY || asideDraftOf(key) !== undefined;
}

/** The IndexedDB key of a row the window and the main process name by `key`. */
export function draftRowKey(key: string): string | string[] {
  if (key === DRAFT_GENERATION_KEY) return [...DRAFT_GENERATION_ROW];
  const draft = asideDraftOf(key);
  const id = asideIdOf(key);
  return draft === undefined || id === undefined ? key : [DRAFT_ASIDE_ROW, draft, id];
}

/** The name of an IndexedDB row; undefined for a row that is not the app's. */
export function draftKeyOfRow(row: unknown): string | undefined {
  if (typeof row === "string") return row;
  if (!Array.isArray(row)) return undefined;
  if (row.length === 1 && row[0] === DRAFT_GENERATION_ROW[0]) return DRAFT_GENERATION_KEY;
  const [kind, draft, id] = row as unknown[];
  return row.length === 3 && kind === DRAFT_ASIDE_ROW && typeof draft === "string" && draft !== "" && typeof id === "string" && id !== "" && !id.includes("\u0000")
    ? draftAsideKey(draft, id) : undefined;
}

/** The composer a draft belongs to (keys are `<part>|<composer>`); the New
 *  chat screen's files, kept per folder (`files|new:<folder>`), belong to `new`. */
export function draftComposer(key: string): string {
  const composer = key.slice(key.indexOf("|") + 1);
  return composer.startsWith("new:") ? "new" : composer;
}

export function draftToJson(value: unknown): unknown {
  if (value === undefined) return { [UNDEFINED_MARK]: true };
  if (Array.isArray(value)) return value.map(draftToJson);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, draftToJson(item)]));
  }
  return value;
}

export function draftFromJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(draftFromJson);
  if (value === null || typeof value !== "object") return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === UNDEFINED_MARK) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of keys) out[key] = draftFromJson((value as Record<string, unknown>)[key]);
  return out;
}

/** Two drafts are the same when they encode the same. */
export function encodeDraft(value: unknown): string {
  return JSON.stringify(draftToJson(value));
}

/** Electron 31 is the IndexedDB 1.11.23 and older read; a newer one changes
 *  its format in place, after which Electron 31 deletes it (measured on
 *  31.7.7 after 45.7.0, 2026-12-14). */
export function browserStoreIsPrimary(electronVersion: string | undefined): boolean {
  return electronVersion?.split(".")[0] === "31";
}
