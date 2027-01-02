import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import test from "node:test";
import { scrubCrashReportEvent } from "../../shared/crashReportPrivacy";
import { JsonRowsReader, jsonColumn, SqliteSession, sqliteOperationFacts, withSqliteOperationFacts } from "./sqliteSession";

test("a large history response and the next queued query keep separate exact results", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-sqlite-large-history-"));
  const db = new SqliteSession("sqlite3", path.join(dir, "state.db"), 1000);
  try {
    const size = 16 * 1024 * 1024;
    const [large, next] = await Promise.all([
      db.rows<{ history: string }>(`select hex(zeroblob(${size / 2})) as history;`, 15000),
      db.rows("select 'next query' as result;", 15000)
    ]);
    assert.equal(large[0].history, "0".repeat(size));
    assert.deepEqual(next, [{ result: "next query" }]);
    assert.equal(await db.run("select 'line 1' || char(10) || 'line 2';", 5000), "line 1\nline 2\n");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("reused SQLite process keeps independent transactions, temporary tables and UTF-8 output", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-sqlite-session-"));
  const db = new SqliteSession("sqlite3", path.join(dir, "quoted \"name' Ж.db"), 1000);
  try {
    await db.run("create table entries(id integer primary key, value text); insert into entries values(1,'kept'); create temp table guard(n); pragma synchronous=full;", 5000);
    const firstPid = (db as any).child.pid;
    const rows = await db.rows("create temp table guard(n); select count(*) as n from entries;", 5000);
    assert.deepEqual(rows, [{ n: 1 }]);
    assert.equal((db as any).child.pid, firstPid, "query reuse does not spawn a new process");
    assert.equal((await db.run("pragma synchronous;", 5000)).trim(), "1", "PRAGMA state starts fresh");
    await db.run("begin; insert into entries values(2,'must roll back without commit');", 5000);
    assert.equal((await db.run("select count(*) from entries;", 5000)).trim(), "1");
    const failures = await Promise.allSettled([
      db.run("begin; insert into entries values(2,'rollback'); insert into entries values(1,'duplicate'); commit;", 5000),
      db.rows("select count(*) as n from entries;", 5000)
    ]);
    assert.equal(failures[0].status, "rejected");
    assert.equal(failures[1].status, "fulfilled");
    assert.deepEqual((failures[1] as PromiseFulfilledResult<unknown[]>).value, [{ n: 1 }]);
    const dense = "🙂Ж'\"\\\n".repeat(150_000);
    const result = await db.rows<{ value: string }>(`select '${dense.replaceAll("'", "''")}' as value;`, 10000);
    assert.equal(result[0].value, dense, "multibyte text survives stdout chunk boundaries");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("timeout rolls back the open transaction and never retries it; a later query gets a fresh process", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-sqlite-timeout-"));
  const db = new SqliteSession("sqlite3", path.join(dir, "state.db"), 1000);
  try {
    await db.run("create table entries(id integer);", 5000);
    await assert.rejects(db.run(`begin; insert into entries values(1);
      with recursive counter(n) as (select 1 union all select n+1 from counter where n<1000000000)
      select sum(n) from counter; commit;`, 30), /timed out/);
    assert.equal((await db.run("select count(*) from entries;", 5000)).trim(), "0");
    const child = (db as any).child;
    const closed = once(child, "close");
    child.kill("SIGKILL");
    await closed;
    assert.equal((await db.run("select 42;", 5000)).trim(), "42", "idle process loss is recoverable");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("time the app could not run, as in sleep, does not use up an operation's limit", async () => {
  const db = new SqliteSession("sqlite3", ":memory:", 1000);
  const endless = "with recursive counter(n) as (select 1 union all select n+1 from counter where n<1000000000) select sum(n) from counter;";
  /** Starts the operation, then stops this process's event loop for 2 s. */
  const asleep = async (sql: string): Promise<PromiseSettledResult<string>> => {
    const outcome = Promise.allSettled([db.run(sql, 300)]);
    while (!(db as any).child) await new Promise((resolve) => setImmediate(resolve));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    return (await outcome)[0];
  };
  assert.deepEqual(await asleep("select 'answered meanwhile';"), { status: "fulfilled", value: "answered meanwhile\n" });
  (db as any).child.kill("SIGKILL");
  await once((db as any).child, "close");
  const hung = await asleep(endless);
  assert.equal(hung.status, "rejected", "one that hangs is still stopped");
  const error = (hung as PromiseRejectedResult).reason;
  assert.match(error.message, /timed out after 300 ms/);
  assert.ok((sqliteOperationFacts(error)?.ranMs ?? 0) >= 2200, "the report still says how long it took by the clock");
  assert.equal((await db.run("select 42;", 5000)).trim(), "42", "the next one runs");
});

test("a failed operation names the code that asked for it and what its process had done", async () => {
  const db = new SqliteSession("sqlite3", ":memory:", 1000);
  const endless = "with recursive counter(n) as (select 1 union all select n+1 from counter where n<1000000000) select sum(n) from counter;";
  async function readTheNightlyRecord(timeoutMs: number): Promise<string> {
    await Promise.resolve();
    return db.run(endless, timeoutMs);
  }
  async function nightlyJob(timeoutMs: number): Promise<string> {
    return await readTheNightlyRecord(timeoutMs);
  }
  const [first, second] = await Promise.allSettled([nightlyJob(200), nightlyJob(30)]);
  for (const outcome of [first, second]) {
    assert.equal(outcome.status, "rejected");
    const error = (outcome as PromiseRejectedResult).reason;
    assert.match(error.message, /^SQLite operation timed out after (200|30) ms; its outcome must be verified before retry\.$/);
    assert.match(error.stack, /^CommandError: SQLite operation timed out/);
    assert.match(error.stack, /at readTheNightlyRecord /);
    assert.match(error.stack, /at async nightlyJob /);
    assert.doesNotMatch(error.stack, /onClose|child_process/);
  }
  const firstFacts = sqliteOperationFacts((first as PromiseRejectedResult).reason);
  const secondFacts = sqliteOperationFacts((second as PromiseRejectedResult).reason);
  assert.deepEqual({ ...firstFacts, waitedMs: 0, ranMs: 0 }, { waitedMs: 0, ranMs: 0, newProcess: true, printedCharacters: 0 });
  // The clock and the timer may differ by a few milliseconds.
  assert.ok((firstFacts?.ranMs ?? 0) >= 190, `ran until its time limit: ${firstFacts?.ranMs} ms`);
  assert.equal(secondFacts?.newProcess, true, "the first one's process was stopped, so the second starts its own");
  assert.ok((secondFacts?.waitedMs ?? 0) >= 150, `the second waited behind the first: ${secondFacts?.waitedMs} ms`);
  assert.equal(sqliteOperationFacts(new Error("other")), undefined);
  assert.equal(sqliteOperationFacts(new Error("saving failed", { cause: (first as PromiseRejectedResult).reason })), firstFacts, "found under a caller's own error");
  // What reaches Sentry: the facts as numbers and yes/no, next to what was there.
  const report = scrubCrashReportEvent(withSqliteOperationFacts({ extra: { unhandledPromiseRejection: true } }, (first as PromiseRejectedResult).reason));
  assert.deepEqual(report.extra, {
    unhandledPromiseRejection: true,
    sqlite_waited_ms: firstFacts?.waitedMs,
    sqlite_ran_ms: firstFacts?.ranMs,
    sqlite_new_process: true,
    sqlite_printed_characters: 0
  });
  const other = { extra: { unhandledPromiseRejection: true } };
  assert.equal(withSqliteOperationFacts(other, new Error("other")), other);
});

test("missing SQLite executable fails promptly instead of leaving an unresolved query", async () => {
  const db = new SqliteSession(path.join(tmpdir(), "no-such-accord-sqlite-runtime"), ":memory:", 1000);
  await assert.rejects(db.rows("select 1;", 5000), /ENOENT/);
});

test("a long JSON text is read in no time, each row's as it is stored", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-sqlite-json-column-"));
  const db = new SqliteSession("sqlite3", path.join(dir, "state.db"), 1000);
  try {
    // The shell's own json output takes about half a minute for the first.
    const texts = [JSON.stringify(Array.from({ length: 60_000 }, () => "")), JSON.stringify({ quote: "\"Ж\" \\ 🙂\n" }), "", null];
    const values = texts.map((text, id) => `(${id}, ${text === null ? "null" : `'${text}'`})`).join(", ");
    const read = await db.rows(`with kept(id, rows_json) as (values ${values}) select id, ${jsonColumn("rows_json", "rows")} from kept order by id;`, 10_000);
    assert.deepEqual(read, texts.map((rows, id) => ({ id, rows })));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rows longer together than the longest string are all read", async () => {
  const db = new SqliteSession("sqlite3", ":memory:", 1000);
  const rowLength = 16 * 1024 * 1024;
  // V8's longest string is 2^29 - 24 characters (about 512 MB).
  const count = 35;
  const rows = await db.rows<{ n: number; payload: string }>(`with recursive counter(n) as (select 1 union all select n + 1 from counter where n < ${count})
    select n, hex(zeroblob(${rowLength / 2})) as payload from counter;`, 60_000);
  assert.deepEqual(rows.map((row) => row.n), Array.from({ length: count }, (_, index) => index + 1));
  assert.ok(rows.every((row) => row.payload.length === rowLength));
});

test("a response that cannot be read fails its own operation and leaves the next ones working", async () => {
  const db = new SqliteSession("sqlite3", ":memory:", 1000, 1024 * 1024);
  const tooLong = `with recursive counter(n) as (select 1 union all select n + 1 from counter where n < 64) select hex(zeroblob(32768)) as payload from counter;`;
  const [rows, text, next] = await Promise.allSettled([db.rows(tooLong, 5000), db.run(tooLong, 5000), db.rows("select 'still works' as result;", 5000)]);
  for (const refused of [rows, text]) {
    assert.equal(refused.status, "rejected");
    assert.match(String((refused as PromiseRejectedResult).reason), /finished, but its response \(\d+ characters\) could not be read: It is too long\./);
  }
  assert.deepEqual(next, { status: "fulfilled", value: [{ result: "still works" }] });
  const pid = (db as any).child.pid;
  await assert.rejects(db.rows("select 1 as a; select 2 as b;", 5000), /could not be read: Unexpected "\[" after the result set/);
  assert.deepEqual(await db.rows("select 3 as c where 0;", 5000), []);
  assert.deepEqual(await db.rows("select 3 as c;", 5000), [{ c: 3 }]);
  assert.equal((db as any).child.pid, pid, "the process stays in step and is not replaced");
});

test("a failed operation keeps only the end of what it printed", async () => {
  const db = new SqliteSession("sqlite3", ":memory:", 1000);
  await assert.rejects(db.run("select hex(zeroblob(1000000)); select * from missing;", 5000), (error: any) => {
    assert.match(error.message, /no such table: missing/);
    assert.equal(error.result.stdout.length, 8192);
    return true;
  });
});

test("rows are read the same wherever their text is cut", () => {
  const expected = [
    { text: "", quotes: "\"\\\"", path: "C:\\dir\\", n: 1.5, none: null },
    { text: "{\"a\":[1,2]}\n]},{", quotes: "\\\\\"", path: "\\", n: -2e20, none: null },
    { text: "🙂Ж", quotes: "\"", path: "\\\"\\", n: 0, none: null }
  ];
  const text = `[${expected.map((row) => JSON.stringify(row)).join(",\r\n")}]\n`;
  for (let size = 1; size <= text.length; size += 1) {
    for (let first = 0; first < size; first += 1) {
      const reader = new JsonRowsReader();
      reader.write(text.slice(0, first));
      for (let at = first; at < text.length; at += size) reader.write(text.slice(at, at + size));
      assert.deepEqual(reader.finish(), expected, `cut every ${size} from ${first}`);
    }
  }
  const read = (value: string): unknown[] => {
    const reader = new JsonRowsReader();
    reader.write(value);
    return reader.finish();
  };
  assert.deepEqual(read(""), []);
  assert.deepEqual(read("[]\n"), []);
  for (const broken of ["[{\"a\":1}", "[{\"a\":\"x", "[{\"a\":1}] x", "Error", "[1]", "[{\"a\":{\"b\":1}}]"]) {
    assert.throws(() => read(broken), (error) => error instanceof Error, broken);
  }
});
