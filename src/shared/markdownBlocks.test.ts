import assert from "node:assert/strict";
import test from "node:test";

import { markdownBlocks, sameMarkdownBlock, type MarkdownBlock } from "./markdownBlocks";

test("only completed standalone Codex markers in replies become visualizations", () => {
  const marker = '\ue200visualize\ue202{"path":"/a b.html","mode":"wide"}\ue201';
  const reply = (text: string) => markdownBlocks(text, 0, true);
  const viz: MarkdownBlock = { type: "visualization", path: "/a b.html" };
  assert.deepEqual(reply(`Before\n${marker}\n${marker}\nAfter`), [
    { type: "paragraph", lines: ["Before"] }, viz, viz, { type: "paragraph", lines: ["After"] }
  ]);
  assert.equal(sameMarkdownBlock(viz, reply(marker)[0]!), true);
  assert.equal(sameMarkdownBlock(viz, reply(marker.replace("a b", "c"))[0]!), false);
  assert.equal(markdownBlocks(marker)[0]?.type, "paragraph");
  for (const example of [marker.slice(0, -1), marker.replace("path", "invalid"), marker.replace("{", "{?"),
    "Example " + marker, "> " + marker, "`" + marker + "`", "```\n" + marker + "\n```"]) {
    assert.deepEqual(reply(example), markdownBlocks(example));
  }
});

// Each of these lines once made markdownBlocks add empty paragraphs forever, so
// the window hung and its renderer ran out of memory (Sentry
// ACCORDAGENTS-DESKTOP-J, 2026-12-04): a list marker with nothing after it,
// which a streaming reply shows between its chunks, and an item or heading cut
// by a lone carriage return or a line separator.
const ONCE_ENDLESS_LINES = ["- ", "* ", "-\t", "1. ", "2) ", "  - ", "- a\rb", "1. a\rb", "# a\rb", "- a b", "# a b", "-\r"];

test("every line once parsed without end is parsed, keeping its text", () => {
  for (const line of ONCE_ENDLESS_LINES) {
    for (const content of [line, `Plan:\n${line}`, `${line}\nnext`, `- one\n${line}`, `1. one\n${line}`]) {
      const blocks = markdownBlocks(content);
      assert.ok(blocks.length > 0, JSON.stringify(content));
      for (const block of blocks) {
        if (block.type === "paragraph") assert.ok(block.lines.length > 0, JSON.stringify(content));
      }
    }
  }
});

test("a marker still waiting for its text stays in the paragraph as written", () => {
  assert.deepEqual(markdownBlocks("Plan:\n- "), [{ type: "paragraph", lines: ["Plan:", "- "] }]);
  assert.deepEqual(markdownBlocks("1. "), [{ type: "paragraph", lines: ["1. "] }]);
});

test("a lone carriage return ends a line", () => {
  assert.deepEqual(markdownBlocks("- one\r- two\r\rBody"), [
    { type: "ul", items: ["one", "two"], indent: 0 },
    { type: "paragraph", lines: ["Body"] }
  ]);
  assert.deepEqual(markdownBlocks("# Title\rBody"), [
    { type: "heading", level: 1, text: "Title" },
    { type: "paragraph", lines: ["Body"] }
  ]);
});

test("an item or heading holding a line separator keeps it", () => {
  assert.deepEqual(markdownBlocks("- one more"), [{ type: "ul", items: ["one more"], indent: 0 }]);
  assert.deepEqual(markdownBlocks("## Plan B"), [{ type: "heading", level: 2, text: "Plan B" }]);
});

test("a paragraph still ends where a list, heading, table or code block starts", () => {
  const content = ["Intro", "- a", "Text", "## H", "More", "| x | y |", "| --- | --- |", "| 1 | 2 |", "Last", "```", "code", "```"].join("\n");
  assert.deepEqual(markdownBlocks(content).map((block) => block.type), [
    "paragraph", "ul", "paragraph", "heading", "paragraph", "table", "paragraph", "code"
  ]);
});

// A scheduled task's post quoted an automated review as "> " lines, and the
// heading and table inside showed as raw text (the User, 2026-12-14).
test("a quote holds its own blocks: a heading and a table inside \">\" lines", () => {
  const content = "Cobra PR 2015: comment:\n> ## AUTO review\n>\n> | # | Severity |\n> |---|---|\n> | 1 | [Blocker] |\nAfter.";
  assert.deepEqual(markdownBlocks(content), [
    { type: "paragraph", lines: ["Cobra PR 2015: comment:"] },
    { type: "quote", blocks: [
      { type: "heading", level: 2, text: "AUTO review" },
      { type: "table", headers: ["#", "Severity"], rows: [["1", "[Blocker]"]] }
    ] },
    { type: "paragraph", lines: ["After."] }
  ]);
});

test("quote lines of any shape are parsed to the end", () => {
  for (const content of [">", "> ", ">>", "> > a", ">\r> b", "a\n>", "> - ", "> 1. ", "> # a\rb", "   > a", "> ```\n> code"]) {
    const blocks = markdownBlocks(content);
    assert.ok(blocks.length > 0, JSON.stringify(content));
  }
  assert.deepEqual(markdownBlocks("> > a"), [{ type: "quote", blocks: [{ type: "quote", blocks: [{ type: "paragraph", lines: ["a"] }] }] }]);
});

test("a line without \">\" goes on a quoted paragraph, as in CommonMark, but not after a heading, a table or code", () => {
  assert.deepEqual(markdownBlocks("> first line\nsecond line\n\nAfter"), [
    { type: "quote", blocks: [{ type: "paragraph", lines: ["first line", "second line"] }] },
    { type: "paragraph", lines: ["After"] }
  ]);
  assert.deepEqual(markdownBlocks("> # H\nb").map((block) => block.type), ["quote", "paragraph"]);
  assert.deepEqual(markdownBlocks("> ```\n> code\nplain").map((block) => block.type), ["quote", "paragraph"]);
  assert.deepEqual(markdownBlocks("> a\n- item").map((block) => block.type), ["quote", "ul"], "a line that starts a block ends the quote");
});

// Each level parses its text again: thousands of ">" once ran out of stack,
// which blanks the window for good (the message is saved).
test("quotes nested past the limit stay as written instead of running out of stack", () => {
  const blocks = markdownBlocks(">".repeat(10_000) + " x");
  let depth = 0;
  let current: MarkdownBlock | undefined = blocks[0];
  while (current?.type === "quote") {
    depth += 1;
    current = current.blocks[0];
  }
  assert.ok(depth > 1 && depth <= 16, `depth ${depth}`);
  assert.equal(current?.type, "paragraph");
});

test("what only looks like a heading, a table or a quote's end is read for what it is", () => {
  const text = (...lines: string[]): MarkdownBlock => ({ type: "paragraph", lines });
  const table = (headers: string[], ...rows: string[][]): MarkdownBlock => ({ type: "table", headers, rows });
  const rows: [what: string, content: string, blocks: MarkdownBlock[]][] = [
    ["a number sign without a space is text", "#2015 is a number", [text("#2015 is a number")]],
    ["a heading still waiting for its words is text", "Plan:\n### ", [text("Plan:", "### ")]],
    ["so it is with nothing before it", "##\t", [text("##\t")]],
    ["and in a quote", "> # ", [{ type: "quote", blocks: [text("# ")] }]],
    ["a row shorter than the header is filled, a longer one is cut", "| a | b | c |\n|---|---|---|\n| 1 | 2 |\n| 1 | 2 | 3 | 4 |", [table(["a", "b", "c"], ["1", "2", ""], ["1", "2", "3"])]],
    ["an escaped pipe stays in its cell", "| a \\| b | c |\n|---|---|", [table(["a | b", "c"])]],
    ["without its row of dashes it is text", "| a | b |\n| c | d |", [text("| a | b |", "| c | d |")]],
    ["one column is text", "| a |\n| --- |", [text("| a |", "| --- |")]],
    ["a cell keeps its <br>, in code too", "| one<br>two | `a<br>b` |\n|---|---|", [table(["one<br>two", "`a<br>b`"])]],
    ["a quote ends at a heading", "> said\n## Next", [{ type: "quote", blocks: [text("said")] }, { type: "heading", level: 2, text: "Next" }]],
    ["a quote ends at a table", "> said\n| a | b |\n|---|---|", [{ type: "quote", blocks: [text("said")] }, table(["a", "b"])]]
  ];
  for (const [what, content, blocks] of rows) assert.deepEqual(markdownBlocks(content), blocks, what);
});
