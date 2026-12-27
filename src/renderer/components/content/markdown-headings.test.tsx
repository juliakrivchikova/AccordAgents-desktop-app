import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";

import { markdownBlocks } from "../../../shared/markdownBlocks";
import { MarkdownText } from "./markdown-text";
import { CopyButton, IconButton } from "../primitives";

test("markdown headings keep their level", () => {
  const blocks = markdownBlocks(["# Plan", "## Goals", "### Risks", "#### Not a heading"].join("\n"));

  assert.deepEqual(
    blocks.map((block) => (block.type === "heading" ? [block.level, block.text] : [block.type])),
    [[1, "Plan"], [2, "Goals"], [3, "Risks"], ["paragraph"]]
  );
});

test("rendered headings expose their level", () => {
  const renderer = create(<MarkdownText content={["# Plan", "", "## Goals", "", "### Risks", "", "Body"].join("\n")} />);
  const headings = renderer.root.findAllByType("h4");

  assert.deepEqual(
    headings.map((heading) => heading.props.className),
    ["markdown-heading markdown-heading-1", "markdown-heading markdown-heading-2", "markdown-heading markdown-heading-3"]
  );
  assert.deepEqual(headings.map((heading) => heading.props["aria-level"]), [4, 5, 6]);
  assert.equal(renderer.root.findAllByType("p").length, 1);
});

test("bold runs inside a heading and never across a line break", () => {
  const bold = (content: string): unknown[] => create(<MarkdownText content={content} />).root.findAllByType("strong").map((strong) => strong.props.children);
  assert.equal(bold("## Plan **now**").length, 1);
  for (const content of ["**a\nb**", "| **one<br>two** | x |\n|---|---|"]) assert.equal(bold(content).length, 0, content);
});

test("a code block's copy button copies exactly its code", async () => {
  const code = "gstack-config get skill_routing\n  --verbose";
  const written: string[] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: async (value: string) => void written.push(value) } }
  });
  try {
    const renderer = create(<MarkdownText content={["Run:", "", "```bash", code, "```", "", "Done."].join("\n")} />);
    const buttons = renderer.root.findAllByType(CopyButton);
    assert.equal(buttons.length, 1);
    const button = buttons[0]!.findByType(IconButton);
    await act(async () => {
      button.props.onClick();
    });
    assert.deepEqual(written, [code]);
    assert.equal(buttons[0]!.findByType(IconButton).props["data-copy-state"], "copied");
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
  }
});
