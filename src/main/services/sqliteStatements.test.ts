import assert from "node:assert/strict";
import test from "node:test";
import { oneStatementPerLine } from "./sqliteStatements";

test("every statement gets a line of its own; a semicolon inside text, a name or a comment ends nothing", () => {
  const cases: Array<[string, string]> = [
    ["begin;insert into t values(1);commit;", "begin;\ninsert into t values(1);\ncommit;"],
    ["insert into t values('a;b''c;d');commit", "insert into t values('a;b''c;d');\ncommit"],
    ["select 1 as \"x;y\", [p;q], `r;s`;select 2", "select 1 as \"x;y\", [p;q], `r;s`;\nselect 2"],
    ["select 1 -- one; two\n;select 2", "select 1 -- one; two\n;\nselect 2"],
    ["select 1 /* one; 'two */;select 2", "select 1 /* one; 'two */;\nselect 2"],
    ["select 'not closed; commit;", "select 'not closed; commit;"],
    ["", ""]
  ];
  for (const [sql, expected] of cases) assert.equal(oneStatementPerLine(sql), expected, sql);
});

test("a chat of many megabytes is read through once, as it is", () => {
  const history = "it''s; ".repeat(4_000_000);
  assert.equal(oneStatementPerLine(`insert into t values('${history}');commit;`), `insert into t values('${history}');\ncommit;`);
});
