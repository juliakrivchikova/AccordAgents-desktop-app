import assert from "node:assert/strict";
import test from "node:test";

import { markdownBlocks } from "./markdown-blocks";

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
