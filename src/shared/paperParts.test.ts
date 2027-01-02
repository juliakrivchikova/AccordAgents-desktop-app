import assert from "node:assert/strict";
import test from "node:test";
import { paperHeadings, paperPathAt, paperPlaces, paperSection } from "./paperParts";

const TEXT = [
  "# Plan", "", "What we do.", "", "## Steps", "", "First **step of** all.", "", "### Later", "", "Nothing yet.", "",
  "```sh", "# not a heading", "```", "", "## Costs", "", "See [the sheet](https://e.g/x).", "", "### Later", "", "Ask again in `May`.", ""
].join("\n");
const textOf = (part: ReturnType<typeof paperSection>): string => ("problem" in part ? `! ${part.problem}` : TEXT.slice(part.from, part.to));

test("a section is what stands under its heading, whole lines and its subsections too; code is no heading", () => {
  assert.deepEqual(paperHeadings(TEXT).map(({ title, level, line }) => [title, level, line]), [["Plan", 1, 1], ["Steps", 2, 5], ["Later", 3, 9], ["Costs", 2, 17], ["Later", 3, 21]]);
  assert.match(textOf(paperSection(TEXT, "## steps")), /^## Steps\n[\s\S]*# not a heading\n```\n\n$/);
  assert.equal(textOf(paperSection(TEXT, "Costs > Later")), "### Later\n\nAsk again in `May`.\n");
  assert.match(textOf(paperSection(TEXT, "Later")), /^! Several headings[\s\S]*- Plan > Steps > Later \(line 9\)\n- Plan > Costs > Later \(line 21\)$/);
  assert.equal(textOf(paperSection(TEXT, "cost")), textOf(paperSection(TEXT, "Costs")), "a part of a title will do when it is the only one");
  assert.match(textOf(paperSection(TEXT, "Risks")), /^! No heading reads "Risks"[\s\S]*- Plan \(line 1\)/);
  assert.match(textOf(paperSection("No headings.", "Plan")), /^!|has no headings/);
});

test("words are found over marks and line breaks, with the paragraphs beside them; places that touch are one", () => {
  const found = paperPlaces(TEXT, "First step of ALL");
  assert.ok("places" in found);
  assert.deepEqual([found.count, found.places.map(({ from, to }) => TEXT.slice(from, to))], [1, ["## Steps\n\nFirst **step of** all.\n\n### Later"]]);
  const later = paperPlaces(TEXT, "later");
  assert.ok("places" in later);
  assert.deepEqual([later.count, later.places.length], [2, 2]);
  assert.equal(paperPathAt(TEXT, TEXT.indexOf("Ask again")), "Plan > Costs > Later");
  const code = paperPlaces("Ask `app_paper_read` with the user_id, not *o*ne.", "app_paper_read");
  assert.ok("places" in code && "places" in paperPlaces("Ask with the user_id.", "the user_id") && "places" in paperPlaces("Not *o*ne.", "one"));
  const many = paperPlaces(Array.from({ length: 9 }, (_, index) => `word ${index}`).join("\n\n\n"), "word");
  assert.ok("places" in many && many.count === 9);
  assert.match("problem" in found ? "" : JSON.stringify(paperPlaces(TEXT, "(.*) nowhere")), /is not in the text/);
  assert.ok("problem" in paperPlaces(TEXT, " ** "));
});

test("every part is a piece of the text as it is written, so an edit made from it finds its place", () => {
  for (const part of [paperSection(TEXT, "Steps"), paperSection(TEXT, "Costs")]) assert.ok(!("problem" in part) && TEXT.includes(TEXT.slice(part.from, part.to)));
  const last = paperPlaces("one\n\ntwo words", "two words");
  assert.ok("places" in last);
  assert.deepEqual(last.places, [{ from: 0, to: 14 }]);
});
