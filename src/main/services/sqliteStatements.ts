/** What closes a string, a quoted name or a comment: a `;` inside ends nothing. */
const CLOSED_BY: Readonly<Record<string, string>> = { "'": "'", "\"": "\"", "`": "`", "[": "]", "--": "\n", "/*": "*/" };

/**
 * SQL for the sqlite3 shell's input, with every statement on a line of its
 * own. The shell runs its input line by line: when a statement fails, some
 * builds (3.53.4, bundled for Windows) still run the rest of its line before
 * `-bail` ends them, so a `commit` there kept half of a failed transaction.
 */
export function oneStatementPerLine(sql: string): string {
  const mark = /['"`[;]|--|\/\*/g;
  const lines: string[] = [];
  let start = 0;
  for (let found = mark.exec(sql); found; found = mark.exec(sql)) {
    const closing = CLOSED_BY[found[0]];
    if (closing === undefined) {
      lines.push(sql.slice(start, mark.lastIndex));
      start = mark.lastIndex;
      continue;
    }
    const end = sql.indexOf(closing, mark.lastIndex);
    if (end < 0) break;
    mark.lastIndex = end + closing.length;
  }
  if (start < sql.length) lines.push(sql.slice(start));
  return lines.join("\n");
}
