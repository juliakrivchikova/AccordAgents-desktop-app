import assert from "node:assert/strict";
import test from "node:test";
import { isSqliteShellCommand, sqliteErrorKind } from "./sqliteErrorKind";
import { scrubCrashReportEvent, scrubCrashReportText, type CrashReportEvent } from "./crashReportPrivacy";

test("the kind is read from the line that reports the failure, in the sqlite3 shell's own words", () => {
  // As the sqlite3 3.51 shell writes them (one-shot and through stdin).
  assert.equal(sqliteErrorKind("Error: in prepare, no such table: nope\n"), "no such table: nope");
  assert.equal(sqliteErrorKind("Error: in prepare, no such column: nosuch\n  select nosuch from t;\n         ^--- error here\n"), "no such column: nosuch");
  assert.equal(sqliteErrorKind("Error: stepping, UNIQUE constraint failed: hub_client_ops.op_id (19)\n"), "UNIQUE constraint failed: hub_client_ops.op_id (19)");
  assert.equal(sqliteErrorKind("Error: stepping, NOT NULL constraint failed: t.s (19)\n"), "NOT NULL constraint failed: t.s (19)");
  assert.equal(sqliteErrorKind("Runtime error near line 3: database is locked (5)\n"), "database is locked (5)");
  assert.equal(sqliteErrorKind("Runtime error near line 9: database or disk is full (13)"), "database or disk is full (13)");
  assert.equal(sqliteErrorKind("Error: stepping, malformed JSON\n"), "malformed JSON");
  assert.equal(sqliteErrorKind("Error: unable to open database \"/Users/julia/x.db\": unable to open database file\n"), "unable to open database file");
  assert.equal(sqliteErrorKind("Runtime error near line 2: disk I/O error (10)\n"), "disk I/O error (10)");
  assert.equal(sqliteErrorKind("Runtime error near line 2: database disk image is malformed (11)\n"), "database disk image is malformed (11)");
  assert.equal(sqliteErrorKind("Error: file is not a database\n"), "file is not a database");
  assert.equal(sqliteErrorKind("sqlite3: something new and unknown"), undefined);
  assert.equal(sqliteErrorKind(""), undefined);
});

test("nothing the failing statement said gets into the kind", () => {
  // The near-token, an unrecognized token and a CHECK expression come from
  // the statement; the statement quoted under the error line never counts.
  assert.equal(sqliteErrorKind("Parse error near line 2: near \"Julia\": syntax error\n  selec 'hello world';\n  ^--- error here\n"), "syntax error");
  assert.equal(sqliteErrorKind("Error: in prepare, unrecognized token: \"'my secret plan\"\n  select 'my secret plan\n         ^--- error here\n"), "unrecognized token");
  assert.equal(sqliteErrorKind("Error: in prepare, unrecognized token: \"'the database is locked\"\n"), "unrecognized token");
  assert.equal(sqliteErrorKind("Runtime error near line 3: CHECK constraint failed: length(s) < 5 (19)\n"), "CHECK constraint failed (19)");
  assert.equal(sqliteErrorKind("Error: in prepare, no such column: \"Julia said hi\"\n"), "no such column");
  assert.equal(sqliteErrorKind("Error: in prepare, no such column: Julia\n"), "no such column");
  assert.equal(sqliteErrorKind("Parse error near line 1: near \"x\": syntax error\n  insert into t values('database is locked');\n"), "syntax error");
});

test("a report keeps only the kind of the shell's error output, wherever the message carries it", () => {
  const sessionFailure = "SQLite operation failed (1): Parse error near line 7: near \"from\": syntax error\n  insert into conversation_messages values('Julia: my bank password is hunter2 from'\n                                                               ^--- error here";
  assert.equal(scrubCrashReportText(sessionFailure), "SQLite operation failed (1): syntax error");
  assert.equal(scrubCrashReportText("Error invoking remote method 'artifacts:read': Error: SQLite operation failed (1): Runtime error near line 4: database is locked (5)"),
    "Error invoking remote method 'artifacts:read': Error: SQLite operation failed (1): database is locked (5)");
  assert.equal(scrubCrashReportText("SQLite operation failed (1): Runtime error near line 4: something brand new: 'Julia'"), "SQLite operation failed (1): [sqlite error]");
  // The one-shot shell's message names only the kind already.
  assert.equal(scrubCrashReportText("sqlite3 exited with code 1: no such table: artifacts"), "sqlite3 exited with code 1: no such table: artifacts");
  const event = scrubCrashReportEvent<CrashReportEvent>({
    exception: { values: [{ value: sessionFailure }] },
    breadcrumbs: [{ category: "app", message: sessionFailure }]
  });
  assert.equal(event.exception?.values?.[0]?.value, "SQLite operation failed (1): syntax error");
  assert.equal(event.breadcrumbs?.[0]?.message, "SQLite operation failed (1): syntax error");
  assert.doesNotMatch(JSON.stringify(event), /hunter2|Julia/);
});

test("the sqlite3 shell is known by its file name", () => {
  assert.equal(isSqliteShellCommand("sqlite3"), true);
  assert.equal(isSqliteShellCommand("C:\\Program Files\\AccordAgents\\resources\\sqlite\\win32-x64\\sqlite3.exe"), true);
  assert.equal(isSqliteShellCommand("/usr/bin/sqlite3"), true);
  assert.equal(isSqliteShellCommand("git"), false);
  assert.equal(isSqliteShellCommand("sqlite3-helper"), false);
});
