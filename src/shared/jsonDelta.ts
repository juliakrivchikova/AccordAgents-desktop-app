/** What turns one JSON value into another, for a side that holds the first:
 *  0, it stays; `is`, another value; `cut`, a text with a part replaced (how
 *  many characters stay at its start and at its end, and what stands between);
 *  `set`, an object's fields, with `keys`, all it has then, where they are not
 *  the ones it had and the new ones after them; `rows`, an array. */
export type JsonDelta =
  | 0
  | { is: unknown }
  | { cut: [start: number, end: number, text: string] }
  | { set: Record<string, JsonDelta>; keys?: string[] }
  | { rows: RowDelta[] };

/** Rows of the array before, as they were (`from` its place there, `count` in a row), or one of them changed; or a new one. */
type RowDelta = { from: number; count: number } | { from: number; to: JsonDelta } | { is: unknown };

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
const has = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);
const idOf = (row: unknown): string | undefined => (isObject(row) && typeof row.id === "string" ? row.id : undefined);

/** Both values as JSON has them (no undefined). What comes of it reads the same as `after` does, its fields in the same order. */
export function jsonDelta(before: unknown, after: unknown): JsonDelta {
  if (before === after) return 0;
  if (typeof before === "string" && typeof after === "string") return cutDelta(before, after);
  if (Array.isArray(before) && Array.isArray(after)) return rowsDelta(before, after);
  if (!isObject(before) || !isObject(after)) return { is: after };
  const set = Object.fromEntries(Object.entries(after).flatMap(([key, value]) => {
    const delta = has(before, key) ? jsonDelta(before[key], value) : { is: value };
    return delta === 0 ? [] : [[key, delta] as const];
  }));
  const keys = Object.keys(after);
  const isInOrder = keysWith(before, set).join("\n") === keys.join("\n");
  return isInOrder && Object.keys(set).length === 0 ? 0 : { set, ...(isInOrder ? {} : { keys }) };
}

const keysWith = (before: JsonObject, set: Record<string, JsonDelta>): string[] => [...new Set([...Object.keys(before), ...Object.keys(set)])];

function cutDelta(before: string, after: string): JsonDelta {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  let end = 0;
  while (end < most - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end += 1;
  return { cut: [start, end, after.slice(start, after.length - end)] };
}

function rowsDelta(before: readonly unknown[], after: readonly unknown[]): JsonDelta {
  const same = new Map(before.map((row, index) => [JSON.stringify(row), index]));
  const byId = new Map(before.map((row, index) => [idOf(row), index]));
  const rows: RowDelta[] = [];
  for (const row of after) {
    const from = same.get(JSON.stringify(row));
    const last = rows.at(-1);
    const id = idOf(row);
    const was = id === undefined ? undefined : byId.get(id);
    if (from !== undefined && last && "count" in last && last.from + last.count === from) last.count += 1;
    else if (from !== undefined) rows.push({ from, count: 1 });
    else rows.push(was === undefined ? { is: row } : { from: was, to: jsonDelta(before[was], row) });
  }
  const [only] = rows;
  return before.length === after.length && (rows.length === 0 || (rows.length === 1 && only && "count" in only && only.from === 0)) ? 0 : { rows };
}

/** The value after, from the one before. Throws when the delta was made from another one. */
export function withJsonDelta(before: unknown, delta: JsonDelta): unknown {
  if (delta === 0) return before;
  if ("is" in delta) return delta.is;
  if ("cut" in delta) {
    const [start, end, text] = delta.cut;
    if (typeof before !== "string" || start + end > before.length) throw new Error("Made from another text.");
    return before.slice(0, start) + text + before.slice(before.length - end);
  }
  if ("rows" in delta) {
    if (!Array.isArray(before)) throw new Error("Made from another list.");
    return delta.rows.flatMap((row) => {
      if ("is" in row) return [row.is];
      const taken = before.slice(row.from, row.from + ("count" in row ? row.count : 1)) as unknown[];
      if (taken.length !== ("count" in row ? row.count : 1)) throw new Error("Made from another list.");
      return "count" in row ? taken : [withJsonDelta(taken[0], row.to)];
    });
  }
  if (!isObject(before)) throw new Error("Made from another value.");
  const { set, keys = keysWith(before, set) } = delta;
  return Object.fromEntries(keys.map((key) => [key, has(set, key) ? withJsonDelta(before[key], set[key]!) : before[key]] as const));
}
