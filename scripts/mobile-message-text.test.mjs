// The phone's reading of a message's markdown: the same module the phone app
// loads, run under node with a jsdom document.
import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

globalThis.document = new JSDOM("<!doctype html><html><body></body></html>").window.document;
const { renderMessageContent } = await import("../src/mobile/app/text/messageText.js");

function rendered(markdown) {
  const container = document.createElement("div");
  renderMessageContent(container, markdown);
  return container.innerHTML;
}

// Each of these lines once made the phone add empty paragraphs forever, so its
// page hung and ran out of memory, as the desktop did (Sentry
// ACCORDAGENTS-DESKTOP-J, 2026-12-04): a list marker with nothing after it,
// which a streaming reply shows between its chunks, and an item cut by a lone
// carriage return or a line separator.
const ONCE_ENDLESS_LINES = ["- ", "* ", "-\t", "1. ", "2) ", "  - ", "- a\rb", "1. a\rb", "- a b", "-\r"];

test("every line once rendered without end is rendered, keeping its text", () => {
  for (const line of ONCE_ENDLESS_LINES) {
    for (const markdown of [line, `Plan:\n${line}`, `${line}\nnext`, `- one\n${line}`]) {
      assert.doesNotMatch(rendered(markdown), /<p><\/p>/, JSON.stringify(markdown));
    }
  }
});

test("a marker still waiting for its text stays in the paragraph as written", () => {
  assert.equal(rendered("Plan:\n- "), "<p>Plan:<br>- </p>");
  assert.equal(rendered("1. "), "<p>1. </p>");
});

test("a lone carriage return ends a line, and an item keeps a line separator", () => {
  assert.equal(rendered("- one\r- two\r\rBody"), "<ul><li>one</li><li>two</li></ul><p>Body</p>");
  assert.equal(rendered("- one more"), "<ul><li>one more</li></ul>");
});

test("a paragraph still ends where a list or code block starts", () => {
  assert.equal(
    rendered(["Intro", "- a", "Text", "1. b", "More", "```js", "code", "```"].join("\n")),
    "<p>Intro</p><ul><li>a</li></ul><p>Text</p><ol><li>b</li></ol><p>More</p><pre><code data-language=\"js\">code</code></pre>"
  );
});

// A scheduled task's post quotes what it found ("> " lines with a heading or a
// list inside, 2026-12-14): drawn as a quote, as on the desktop, not as raw
// "> " text.
test("a quote holds its own blocks and ends the paragraph before it", () => {
  assert.equal(
    rendered(["Found:", "> - one", "> - two", ">", "> said `x`", "", "After"].join("\n")),
    "<p>Found:</p><blockquote class=\"markdown-quote\"><ul><li>one</li><li>two</li></ul><p>said <code>x</code></p></blockquote><p>After</p>"
  );
  assert.equal(rendered("> > deep"), "<blockquote class=\"markdown-quote\"><blockquote class=\"markdown-quote\"><p>deep</p></blockquote></blockquote>");
  for (const markdown of [">", "> ", ">>", "   > a\r> b", "> - ", "> ```", "Plan:\n>"]) {
    assert.doesNotMatch(rendered(markdown), /<p><\/p>/, JSON.stringify(markdown));
  }
});

test("a line without \">\" goes on a quoted paragraph, as on the desktop; a list or code ends the quote", () => {
  assert.equal(rendered("> first\nsecond\n\nAfter"), "<blockquote class=\"markdown-quote\"><p>first<br>second</p></blockquote><p>After</p>");
  assert.equal(rendered("> a\n- item"), "<blockquote class=\"markdown-quote\"><p>a</p></blockquote><ul><li>item</li></ul>");
  assert.equal(rendered("> ```\n> code\nplain"), "<blockquote class=\"markdown-quote\"><pre><code>code</code></pre></blockquote><p>plain</p>");
});

test("quotes nested past the limit stay as written instead of running out of stack", () => {
  const container = document.createElement("div");
  renderMessageContent(container, ">".repeat(10_000) + " x");
  let depth = 0;
  let node = container.firstElementChild;
  while (node && node.tagName === "BLOCKQUOTE") {
    depth += 1;
    node = node.firstElementChild;
  }
  assert.ok(depth > 1 && depth <= 16, `depth ${depth}`);
  assert.equal(node.tagName, "P");
});

// Headings and tables, as the desktop draws them (markdown-blocks.ts,
// markdown-text.tsx): before this the phone showed "## Title" and a table's
// "|" rows as raw text (2026-12-14).
test("a heading is an h4 with its level, and ends the paragraph before it", () => {
  assert.equal(
    rendered("Intro\n## Plan **now**\nBody"),
    "<p>Intro</p><h4 class=\"markdown-heading markdown-heading-2\" aria-level=\"5\">Plan <strong>now</strong></h4><p>Body</p>"
  );
  assert.equal(rendered("#2015 is a number"), "<p>#2015 is a number</p>");
  assert.equal(rendered("#### four"), "<p>#### four</p>");
  for (const markdown of ["#", "# ", "##\t", "Plan:\n### ", "> # "]) {
    assert.doesNotMatch(rendered(markdown), /<p><\/p>|<h4[^>]*><\/h4>/, JSON.stringify(markdown));
  }
});

test("a table draws its header and rows; <br> breaks a cell outside code; rows fit the header", () => {
  assert.equal(
    rendered(["Intro", "| Task | State | Note |", "| --- | :---: | --- |", "| one<br>two | `a<br>b` | n |", "| three | x |", "| four | y | z | extra |", "After"].join("\n")),
    "<p>Intro</p><div class=\"markdown-table-wrap\"><table class=\"markdown-table\"><thead><tr><th scope=\"col\">Task</th><th scope=\"col\">State</th><th scope=\"col\">Note</th></tr></thead>" +
      "<tbody><tr><td>one<br>two</td><td><code>a&lt;br&gt;b</code></td><td>n</td></tr><tr><td>three</td><td>x</td><td></td></tr><tr><td>four</td><td>y</td><td>z</td></tr></tbody></table></div><p>After</p>"
  );
  assert.equal(rendered("| a \\| b | c |\n|---|---|"), "<div class=\"markdown-table-wrap\"><table class=\"markdown-table\"><thead><tr><th scope=\"col\">a | b</th><th scope=\"col\">c</th></tr></thead><tbody></tbody></table></div>");
  // Bold never runs across a break, as on the desktop: each line is read on its own.
  assert.match(rendered("| **one<br>two** | x |\n|---|---|"), /<th scope="col">\*\*one<br>two\*\*<\/th>/);
  assert.equal(rendered("**a\nb**"), "<p>**a<br>b**</p>");
  // Without its dashes row, or with one column, it is text.
  assert.equal(rendered("| a | b |\n| c | d |"), "<p>| a | b |<br>| c | d |</p>");
  assert.equal(rendered("| a |\n| --- |"), "<p>| a |<br>| --- |</p>");
});

test("a quote ends at a heading or a table, and holds its own", () => {
  assert.equal(rendered("> said\n## Next"), "<blockquote class=\"markdown-quote\"><p>said</p></blockquote><h4 class=\"markdown-heading markdown-heading-2\" aria-level=\"5\">Next</h4>");
  assert.equal(rendered("> ## Title\nplain"), "<blockquote class=\"markdown-quote\"><h4 class=\"markdown-heading markdown-heading-2\" aria-level=\"5\">Title</h4></blockquote><p>plain</p>");
  assert.match(rendered("> | a | b |\n> |---|---|\n> | 1 | 2 |"), /^<blockquote class="markdown-quote"><div class="markdown-table-wrap"><table/);
});
