// What kind of failure the sqlite3 shell reported, said with the shell's own
// words but only from a fixed list, so an error report can tell a locked
// database from a full disk without carrying anything the shell quoted: its
// error output repeats the failing statement, and a statement holds what the
// User wrote ("Parse error near line 2: near "x": syntax error\n  <statement>").

/** An identifier of the app's own schema: lowercase words with underscores,
 *  maybe after a table name ("hub_client_ops.op_id"). Anything else the
 *  shell names (an expression, a quoted string) is left out. */
const SCHEMA_IDENTIFIER = /^[a-z_][a-z0-9_]{0,63}(?:\.[a-z_][a-z0-9_]{0,63})?$/;

function identifier(name: string | undefined): string | undefined {
  const bare = name?.trim();
  return bare && SCHEMA_IDENTIFIER.test(bare) ? bare : undefined;
}

function named(kind: string, name: string | undefined): string {
  const id = identifier(name);
  return id ? `${kind}: ${id}` : kind;
}

/** Each kind with how it is said; the matched text itself is never used,
 *  only the names that pass `identifier`. */
const SQLITE_ERROR_KINDS: ReadonlyArray<readonly [RegExp, (match: RegExpExecArray) => string]> = [
  [/\bno such (table|column|function|index|view|trigger|collation|module): ?([^\s,()]*)/i, (m) => named(`no such ${m[1].toLowerCase()}`, m[2])],
  [/\btable (\S+) has no column named (\S+)/, (m) => {
    const table = identifier(m[1]);
    const column = identifier(m[2]);
    return table && column ? `table ${table} has no column named ${column}` : "table has no such column";
  }],
  [/\b(UNIQUE|NOT NULL|FOREIGN KEY|CHECK|PRIMARY KEY) constraint failed(?:: ([^\n]*?))?(?:\s*\(\d+\))?\s*$/, (m) => {
    const names = (m[2] ?? "").split(/,\s*/).map((name) => identifier(name));
    const kind = `${m[1]} constraint failed`;
    return m[2] && names.every((name) => name !== undefined) ? `${kind}: ${names.join(", ")}` : kind;
  }],
  [/\b(UNIQUE|NOT NULL|FOREIGN KEY|CHECK|PRIMARY KEY) constraint failed\b/, (m) => `${m[1]} constraint failed`],
  [/\bdatabase is locked\b/i, () => "database is locked"],
  [/\bdatabase is busy\b/i, () => "database is busy"],
  [/\bdatabase table is locked\b/i, () => "database table is locked"],
  [/\bdatabase or disk is full\b/i, () => "database or disk is full"],
  [/\bdisk I\/O error\b/i, () => "disk I/O error"],
  [/\bdatabase disk image is malformed\b/i, () => "database disk image is malformed"],
  [/\bfile is not a database\b/i, () => "file is not a database"],
  [/\bunable to open database\b/i, () => "unable to open database file"],
  [/\battempt to write a readonly database\b/i, () => "attempt to write a readonly database"],
  [/\bdatabase schema has changed\b/i, () => "database schema has changed"],
  [/\bmalformed JSON\b/i, () => "malformed JSON"],
  [/\bbad JSON path\b/i, () => "bad JSON path"],
  [/\bJSON cannot hold BLOB values\b/i, () => "JSON cannot hold BLOB values"],
  [/\bsyntax error\b/i, () => "syntax error"],
  [/\bincomplete input\b/i, () => "incomplete input"],
  [/\bunrecognized token\b/i, () => "unrecognized token"],
  [/\bout of memory\b/i, () => "out of memory"],
  [/\bstring or blob too big\b/i, () => "string or blob too big"],
  [/\btoo many SQL variables\b/i, () => "too many SQL variables"],
  [/\bdatatype mismatch\b/i, () => "datatype mismatch"],
  [/\binterrupted\b/i, () => "interrupted"],
  [/\bnot authorized\b/i, () => "not authorized"],
  [/\bcannot commit - no transaction is active\b/i, () => "cannot commit - no transaction is active"],
  [/\bcannot rollback - no transaction is active\b/i, () => "cannot rollback - no transaction is active"],
  [/\bcannot start a transaction within a transaction\b/i, () => "cannot start a transaction within a transaction"]
];

/** Where the shell's report of a failure starts. What follows its first line
 *  is the failing statement and a caret under it. */
export const SQLITE_SHELL_ERROR_START = /(?:Parse|Runtime) error near line \d+:|Error: (?:near line \d+:|in prepare,|stepping,|unable to open database)/;

/**
 * The kind of failure in the sqlite3 shell's error output ("database is
 * locked (5)", "no such table: artifacts"), from the line that reports it
 * only, never the statement quoted under it; undefined when it is not one of
 * the known kinds.
 */
export function sqliteErrorKind(output: string): string | undefined {
  const start = SQLITE_SHELL_ERROR_START.exec(output);
  const from = start ? output.slice(start.index) : output.trimStart();
  // A quoted part is what the statement said (near "x", unrecognized token:
  // "'…"): it is blanked, so it can neither be sent nor pass for a kind.
  const line = (from.split("\n", 1)[0] ?? "").replace(/"[^"\n]*"?/g, "\"\"");
  for (const [pattern, say] of SQLITE_ERROR_KINDS) {
    const match = pattern.exec(line);
    if (!match) continue;
    const kind = say(match);
    // The shell's result code, when it gives one ("(5)" for a lock).
    const code = /\((\d{1,4})\)\s*$/.exec(line)?.[1];
    return code ? `${kind} (${code})` : kind;
  }
  return undefined;
}

/** Whether a command is the sqlite3 shell, by its file name. */
export function isSqliteShellCommand(command: string): boolean {
  return /(?:^|[\\/])sqlite3(?:\.exe)?$/i.test(command);
}
