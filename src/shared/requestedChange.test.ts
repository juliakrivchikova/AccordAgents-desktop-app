import assert from "node:assert/strict";
import { test } from "node:test";

import { compareDocuments, type ComparedRow, type DocumentComparison } from "./documentComparison";
import { cutBlocks, type InPlace } from "./documentRows";
import { documentText, passageOf } from "./documentText";
import { lockRequests, type LockRequest } from "./requestedChange";
import type { ArtifactLock } from "./types";

const CARD = "```decision\nid: day\nquestion: Which day?\noption: Monday\noption: Friday\n```";

/** A comparison as it is drawn: "-" what was, "+" what is, the words that differ in [], a fold in (). */
function drawn(before: string, after: string, { places, folds }: DocumentComparison = compareDocuments({ before, after })): string[] {
  const texts = { before: documentText(before).text, after: documentText(after).text };
  const row = (side: "before" | "after", { [side]: own, marks }: ComparedRow): string[] => {
    if (!own) return [];
    const { at, end } = own.placed;
    const words = (marks?.[side] ?? []).reduceRight((text, { from, to }) => `${text.slice(0, from - at)}[${text.slice(from - at, to - at)}]${text.slice(to - at)}`, texts[side].slice(at, end));
    return [`${side === "before" ? "-" : "+"} ${own.card?.question ?? words}`];
  };
  const fold = (part: DocumentComparison["folds"][number]): string[] => (part ? [`(${part.lines} ${part.type})`] : []);
  return places.flatMap(({ parts }, index) => [...fold(folds[index]), ...parts.flatMap((part) => ("lines" in part ? fold(part)
    : part.rows.flatMap((one) => (part.type === "same" ? [`  ${row("after", one)[0]!.slice(2)}`] : [...row("before", one), ...row("after", one)]))))]).concat(fold(folds[places.length]));
}

test("a row stands beside the one that took its place, with the words that differ; one written anew has none", () => {
  assert.deepEqual(drawn("It takes about three hours, so we need a free slot.", "It takes about two hours, so we need a free slot."),
    ["- It takes about [three] hours, so we need a free slot.", "+ It takes about [two] hours, so we need a free slot."]);
  assert.deepEqual(drawn("One thing here.\n\nThree days are enough for it.", "One thing here.\n\nAll other words instead."), ["- Three days are enough for it.", "+ All other words instead."]);
  assert.deepEqual(drawn("1. one\n2. two three four\n3. five", "1. one\n2. new item here\n3. two three five\n4. five"), ["+ new item here", "- two three [four]", "+ two three [five]"], "the numbers of the items are no change");
  assert.deepEqual(drawn("Ends here. Gone with all its many many words.", "Ends here."), ["- Ends here. [Gone with all its many many words.]", "+ Ends here."], "taken out of a row, it never makes the rest of it new");
});

test("a row stands beside the one it became, not the one that only has its place", () => {
  assert.deepEqual(drawn("Ten people come to the office.\n\nWe order lunch for noon.", "We order lunch for one.\n\nNothing else is planned."),
    ["- Ten people come to the office.", "- We order lunch for [noon].", "+ We order lunch for [one].", "+ Nothing else is planned."]);
});

test("code is compared with its blanks and its language", () => {
  const code = (language: string, line: string): string => `\`\`\`${language}\n${line}\nlet b;\n\`\`\``;
  assert.deepEqual(drawn(code("ts", "  let a;"), code("ts", "let a;")), ["- [  ]let a;", "+ let a;"]);
  assert.equal(compareDocuments({ before: code("ts", "let a;"), after: code("ts", "let  a;") }).kind, "text");
  const { kind, places } = compareDocuments({ before: code("ts", "let a;"), after: code("js", "let a;") });
  assert.deepEqual([kind, places.length], ["text", 1]);
});

test("what stayed folds but for what is right beside a change, and a question always does", () => {
  const list = (words: string): string => `# Plan\n\n- a one\n- b two\n- c three\n- d four\n\n${CARD}\n\n## Next\n\n${words}\n\nThe end.`;
  assert.deepEqual(drawn(list("Old words stay here."), list("New words stay here.")), ["- [Old] words stay here.", "+ [New] words stay here."]);
  assert.deepEqual(drawn(list("Old words stay here."), list("New words stay here."), compareDocuments({ before: list("Old words stay here."), after: list("New words stay here.") }, true)), ["(13 unchanged)", "  Next", "- [Old] words stay here.", "+ [New] words stay here.", "(1 unchanged)"]);
  const both = (first: string, last: string): string => `${first}\n\nk one\n\nk two\n\nk three\n\n## Part\n\n${last}`;
  assert.deepEqual(drawn(both("An old start.", "An old end."), both("A new start.", "A new end.")).filter((line) => !/^[-+]/.test(line)), ["(5 unchanged)", "  Part"]);
});

test("a section that goes keeps its heading and folds its text; only text that goes, or only pictures, is told apart", () => {
  const section = "## Locks\n\none\n\ntwo\n\nthree\n\nfour";
  assert.deepEqual(drawn(`Stays.\n\n${section}\n\n## Next`, "Stays.\n\n## Next"), ["- Locks", "(7 removed)"]);
  const kindOf = (before: string, after: string): unknown[] => { const { kind, additions, deletions } = compareDocuments({ before, after }); return [kind, additions, deletions]; };
  assert.deepEqual(kindOf(`Stays.\n\n${section}`, "Stays."), ["removal", 0, 5]);
  assert.deepEqual(kindOf("Two words and more.", "Two words."), ["removal", 0, 1]);
  assert.deepEqual(kindOf("Text.\n\n![Room](a.png)", "Text.\n\n![Room](b.png)"), ["picture", 1, 1]);
  assert.deepEqual(kindOf("a\nb\nc", "a\nB\nc"), ["text", 1, 1], "of a paragraph written on several lines only the one that differs");
});

/** What is drawn one under another, with `<id>` for what stands in the place of rows. */
const cut = (content: string, instead: readonly InPlace[]): string[] =>
  cutBlocks(documentText(content).blocks, instead).map(({ ids, placed }) => {
    if (ids) return `<${ids.join(" ")}>`;
    const { block, card } = placed!;
    return card?.question ?? (block.type === "ol" ? `${block.start}: ${block.items.join(", ")}` : block.type === "table" ? [block.headers, ...block.rows].map((row) => row.join("|")).join(" / ")
      : block.type === "code" ? block.content : block.type === "quote" ? `> ${block.blocks.length}` : block.type === "paragraph" ? block.lines.join("\n") : block.type);
  });

const rowsAt = (content: string, words: string): Pick<InPlace, "from" | "to"> => { const at = documentText(content).text.indexOf(words); return { from: at, to: at + words.length }; };

test("something in the place of rows leaves the rest of their list, table, code or quote around it", () => {
  const list = "1. one\n2. two\n3. three\n4. four";
  assert.deepEqual(cut(list, [{ id: "a", ...rowsAt(list, "two\nthree") }]), ["1: one", "<a>", "4: four"]);
  const table = "| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |";
  assert.deepEqual(cut(table, [{ id: "a", ...rowsAt(table, "1\n2") }]), ["<a>", "A|B / 3|4"], "heads alone stand over nothing");
  const code = "```\none\n\ntwo\n```";
  assert.deepEqual(cut(code, [{ id: "a", ...rowsAt(code, "two") }]), ["one\n", "<a>"]);
  const quote = "> one\n>\n> two\n>\n> three";
  assert.deepEqual(cut(quote, [{ id: "a", ...rowsAt(quote, "two") }]), ["> 1", "<a>", "> 1"]);
  const text = `One.\n\nTwo.\n\n${CARD}\n\nThree.\n\nFour.`;
  assert.deepEqual(cut(text, [{ id: "a", ...rowsAt(text, "Two.\n\nThree.") }]), ["One.", "<a>", "Which day?", "Four."], "a question from among them stays under it");
  assert.deepEqual(cut(list, [{ id: "b", ...rowsAt(list, "three") }, { id: "a", ...rowsAt(list, "two\nthree") }, { id: "c", from: 3, to: 3 }]), ["1: one", "<c>", "<a b>", "4: four"]);
});

test("a place of the text is under one thing that is drawn", () => {
  const content = "1. one\n2. two\n3. three\n\nLast.";
  const { text, blocks } = documentText(content);
  const shown = cutBlocks(blocks, [{ id: "a", ...rowsAt(content, "two") }, { id: "b", from: 3, to: 3 }]);
  for (let at = 0; at <= text.length; at += 1) assert.equal(shown.filter((part) => at >= part.at && at <= part.until).length, 1, `at ${at}`);
});

const lockOn = (content: string, words: string, ask: { from?: string; to: string; words?: string }): ArtifactLock => {
  const passage = (piece: string) => { const { text } = documentText(content); const at = text.indexOf(piece); return passageOf(text, at, at + piece.length)!; };
  const asked = { id: "r", by: "ann", at: "" };
  return { id: "l", setAt: "", passage: passage(words), ...(ask.from === undefined ? { asked: { ...asked, to: ask.to } } : { asks: [{ ...asked, from: ask.from, to: ask.to, passage: passage(ask.words ?? ask.from) }] }) };
};

/** What the one request about a text shows, and the words of the paper it stands for. */
function requested(content: string, lock: ArtifactLock): { shows: string[]; for?: string } {
  const [{ change, comparison, place }] = lockRequests(content, [lock]) as [LockRequest];
  const shows = drawn(change.before, change.after, comparison);
  return place ? { shows, for: documentText(content).text.slice(place.from, place.to) } : { shows };
}

test("a request stands for the whole rows its piece is in: of a paragraph, an item, a table", () => {
  const content = "Before it. The cost is 5 euro. After it.\n\n- one thing here\n- two\n\n| A | B |\n|---|---|\n| 1 | two words |\n| 3 | 4 |";
  const all = documentText(content).text;
  assert.deepEqual(requested(content, lockOn(content, all, { from: "5 euro", to: "7 euro" })), { shows: ["- Before it. The cost is [5] euro. After it.", "+ Before it. The cost is [7] euro. After it."], for: "Before it. The cost is 5 euro. After it." });
  assert.equal(requested(content, lockOn(content, all, { from: "one thing", to: "one other thing" })).for, "one thing here");
  assert.equal(requested(content, lockOn(content, all, { from: "two words", to: "three words" })).for, "1\ntwo words");
  assert.deepEqual(requested(content, lockOn(content, "one thing here", { from: "- one thing here", to: "- new\n- one thing here", words: "one thing here" })), { shows: ["+ new"], for: "" }, "what only comes stands between two rows");
});

test("a request written another way since, or about all of a locked text, stands in its place too; one whose place is not whole rows stands apart", () => {
  const content = "# Plan\n\nAn intro.\n\n4. The first item\n5. The second item\n\nAn end.";
  assert.deepEqual(requested(content, lockOn(content, "The first item\nThe second item", { from: "1. The first item", to: "1. The only item", words: "The first item" })), { shows: ["- The [first] item", "+ The [only] item"], for: "The first item" });
  assert.deepEqual(requested(content, lockOn(content, "Plan\n\nAn intro.", { to: "Plan\n\nA new intro." })), { shows: ["- [An] intro.", "+ [A new] intro."], for: "An intro." }, "a wording names its words, not the heading they stand in");
  assert.deepEqual(requested(content, lockOn(content, "intro", { to: "outline" })), { shows: ["- An [intro].", "+ An [outline]."], for: "An intro." });
  const whole = `One.\n\n${CARD}\n\nTwo.\n\n\`\`\`\nlet a;\n\`\`\`\n\nAn end.`;
  assert.deepEqual(requested(whole, lockOn(whole, "One.\n\nTwo.\n\nlet a;", { to: "One.\n\nThree.\n\n```\nlet b;\n```" })), { shows: ["- [Two].", "+ [Three].", "- let [a];", "+ let [b];"], for: "Two.\n\nlet a;" }, "with the code in it, and without the question among its words");
  assert.deepEqual(requested("- one\n- two\n- three", lockOn("- one\n- two\n- three", "two\nthree", { to: "other\nwords" })), { shows: ["- two", "+ other\nwords", "- three"], for: "two\nthree" }, "a wording without its marks never runs into the item over it");
  assert.deepEqual(requested("Some **bold words** here.", lockOn("Some **bold words** here.", "Some bold", { to: "Any bold" })), { shows: ["- [Some] bold", "+ [Any] bold"] });
});

test("a long paper is compared at once", () => {
  const paper = (words: string): string => Array.from({ length: 2_000 }, (_none, index) => `${index % 9 === 0 ? "## " : ""}Paragraph ${index} says ${index === 1_200 ? words : "the same as it did"}, and goes on with a few more words of its own.`).join("\n\n");
  const started = performance.now();
  const { places } = compareDocuments({ before: paper("one thing"), after: paper("another thing") });
  assert.equal(places.length, 1);
  assert.ok(performance.now() - started < 2_000);
});

