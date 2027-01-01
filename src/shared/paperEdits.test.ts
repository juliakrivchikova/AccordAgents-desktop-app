import assert from "node:assert/strict";
import test from "node:test";
import { withEdits } from "./paperEdits";
import type { PaperEdit } from "./types";

const TEXT = "# Plan\n\n- **Day**: Monday\n- Place: the office\n\nThe day may change. The place may change.";
const edit = (oldText: string, newText: string): PaperEdit => ({ oldText, newText });
const after = (...edits: PaperEdit[]): string => {
  const done = withEdits(TEXT, edits);
  return "content" in done ? done.content : done.problem;
};

test("pieces are replaced in the text as it was read, in any order, and the rest stays", () => {
  assert.equal(after(edit("The place may change.", "The place is set."), edit("**Day**: Monday", "**Day**: Friday")),
    "# Plan\n\n- **Day**: Friday\n- Place: the office\n\nThe day may change. The place is set.");
  assert.equal(after(edit("- Place: the office\n", "")), TEXT.replace("- Place: the office\n", ""));
  // What one edit writes is not text for another one to find.
  assert.equal(after(edit("Monday", "the office"), edit("the office", "$& $1")), TEXT.replace("the office", "$$& $$1").replace("Monday", "the office"));
  assert.match(after(edit("Monday", "Friday"), edit("Friday", "Sunday")), /^- Edit 2: "Friday" is not in the text\. Copy it exactly/);
});

test("a piece that is not there, stands in several places, or meets another one is refused, each with its reason", () => {
  assert.equal(after(edit("may change", "changes"), edit("Day: Monday", "Day: Friday"), edit("", "More."), edit("Monday", "Monday")), [
    "- Edit 1: \"may change\" stands in the text 2 times (line 6): take more of the text around the one you mean.",
    "- Edit 2: \"Day: Monday\" is not in the text. Copy it exactly as it is written in the paper's content, with its Markdown marks and line breaks.",
    "- Edit 3: oldText is empty. To add text, take the words it goes next to and repeat them in newText.",
    "- Edit 4: newText is the same as oldText (\"Monday\"): there is nothing to change."
  ].join("\n"));
  assert.match(after(edit("the office  The day", "x")), /differs only in spaces or line breaks/);
  assert.match(after(edit("Monday\n- Place", "a"), edit("Place: the", "b")), /^- Edits 1 and 2 change the same text/);
  assert.match(after(edit("The", "A")), /2 times \(line 6\)/);
});
