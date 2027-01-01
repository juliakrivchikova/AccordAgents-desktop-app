import assert from "node:assert/strict";
import { test } from "node:test";

import { documentText, passageOf } from "./documentText";
import { isEdited, isWritten, retyped, standsNow, untouchedRuns, wordsInPlace, withWordsEdited } from "./wordsEdit";
import { writtenPlace } from "./writtenText";

const passageIn = (content: string, words: string) => {
  const { text } = documentText(content);
  return passageOf(text, text.indexOf(words), text.indexOf(words) + words.length)!;
};
/** The content once `words` were selected in it and each of `typed` was left in the field in turn (with the caret at its end, or there). */
const edited = (content: string, words: string, ...typed: (string | [string, number])[]): string => {
  const runs = typed.reduce((before, one) => (Array.isArray(one) ? retyped(before, ...one) : retyped(before, one, one.length)), untouchedRuns(words));
  const made = withWordsEdited(content, { passage: passageIn(content, words), runs });
  return "content" in made ? made.content : made.problem;
};
/** Each: the content, the words, what was typed over them, and what of the content becomes what. */
const changes = (content: string, rows: [words: string, typed: string, from: string, to: string][]): void => {
  for (const [words, typed, from, to] of rows) assert.equal(edited(content, words, typed), content.replace(from, () => to), `${words} → ${typed}`);
};

const LIST = "# Meeting\n\n- A laptop.\n- **Three tasks** for January: what to do, how long it takes and who.\n- Questions from the chat.\n";
const TEXT = "First one.\n\nSecond [the link](https://x.y/a) here, and `code` too.\n\n## Head\nLast.";

test("only the words change, and what is typed looks as the first letter it stands for", () => {
  changes(LIST, [
    ["how long it takes", "by which day", "how long it takes", "by which day"],
    ["tasks", "jobs", "tasks", "jobs"],
    ["tasks for", "jobs", "tasks** for", "jobs**"]
  ]);
  // Letters she did not touch keep their own look.
  assert.equal(edited(LIST, "tasks for", ["jobs for", 4]), LIST.replace("tasks", "jobs"));
  assert.equal(edited(LIST, "Three tasks for January", ["Two tasks for January", 3], ["Two tasks for March", 19]), LIST.replace("Three", "Two").replace("January", "March"));
  changes(TEXT, [
    ["link", "chain", "link", "chain"], ["link", "a]b", "the link](https://x.y/a)", "the a](https://x.y/a)][b](https://x.y/a)"], ["code", "node", "code", "node"]
  ]);
  changes("See https://a.b/(c) now", [["https://a.b/(c)", "https://a.b/d", "https://a.b/(c)", "https://a.b/d"], ["https://a.b/(c)", "the site", "https://a.b/(c)", "[the site](https://a.b/%28c%29)"]]);
});

test("marks typed here stay plain signs, and are written so only where they would be read as marks", () => {
  changes(LIST, [
    ["who", "**who**", "who", "\\*\\*who\\*\\*"], ["who", "2 * 3", "who", "2 * 3"], ["who", "`who`", "who", "\\`who\\`"],
    ["who", "[x](https://a.b)", "who", "\\[x](https://a.b)"], ["who", "\\*who", "who", "\\\\\\*who"], ["who", "#49 a-b", "who", "#49 a-b"],
    ["who", "*who*", "who", "\\*who\\*"], ["who", "v1\\.git", "who", "v1\\.git"]
  ]);
  for (const [typed, written] of [["- First", "\\- First"], ["1. First", "1\\. First"], ["# First", "\\# First"], ["> First", "\\> First"]]) changes(TEXT, [["First", typed!, "First", written!]]);
  // What she took out brought a mark to the beginning of the line.
  assert.equal(edited("Note - x and y.", "Note", ""), "\\- x and y.");
  changes("| A | B |\n|---|---|\n| one \\| x | two<br>2 |", [["one | x", "1|2", "one \\| x", "1\\|2"], ["two\n2", "six", "two<br>2", "six"]]);
  changes("```ts\nconst a = 1;\nconst b = 2;\n```", [["1", "**1**", "1", "**1**"]]);
});

test("words in emphasis stay in it", () => {
  changes("One *two three* and **four *five***.", [
    ["two", "2", "two", "2"], ["three and", "3", "three* and", "3*"], ["five", "5", "five", "5"], ["four", "4", "four", "4"], ["five", "", " *five***", "**"], ["two three", "", " *two three*", ""]
  ]);
});

test("words taken out take their blank with them, and a whole paragraph or item goes with its mark", () => {
  changes(LIST, [["how long it takes", "", " how long it takes", ""], ["Questions from the chat.", "", "- Questions from the chat.\n", ""], ["Three tasks", "", "**Three tasks** ", ""]]);
  changes(TEXT, [["the link", "", "[the link](https://x.y/a) ", ""], ["First one.", "", "First one.\n\n", ""], ["Head", "", "## Head\n", ""], ["Last.", "", "\nLast.", ""]]);
  changes("a b, c", [["b", "", " b", ""]]);
  changes("(b c) d", [["b", "", "b ", ""]]);
  changes("a\n\nb\n\nc", [["b", "", "b\n\n", ""]]);
  changes("1. one\n2. two\n3. three", [["one", "", "1. one\n2.", "1."]]);
  changes("one\ntwo\nthree", [["two", "", "two\n", ""]]);
  // Nothing of what stands around it comes together.
  changes("para\n- item\nlast", [["item", "", "- item\n", "\n"]]);
  changes("> q one\n>\n> q two\n\nafter", [["q two", "", ">\n> q two\n", ""]]);
  changes("| A | B |\n|---|---|\n| one | two |", [["one", "", "one", ""]]);
});

test("words in several paragraphs, a picture or a paper's name are not changed in the line, and their place in the text is known", () => {
  const content = "a **b c** d\n\n- e f ![p](a.png) and [it](#artifact:abc)";
  const { text } = documentText(content);
  const inPlace = (words: string): boolean => wordsInPlace(content, passageIn(content, words)) !== undefined;
  assert.deepEqual(["b c", "d\n\ne", "f p", "it"].map(inPlace), [true, false, false, false]);
  const { from, to } = writtenPlace(content, text.indexOf("c d"), text.indexOf("e f") + 1)!;
  assert.equal(content.slice(from, to), "c** d\n\n- e");
});

test("a paper that moved on takes the change where the words still stand, and only there", () => {
  const edit = { passage: passageIn(LIST, "how long it takes"), runs: retyped(untouchedRuns("how long it takes"), "when", 4) };
  const later = `${LIST.replace("A laptop.", "A laptop and a charger.").replace("what to do", "**what to do**")}\nOne more: how long it takes.`;
  assert.deepEqual(withWordsEdited(later, edit), { content: later.replace("how long it takes", "when") });
  const gone = LIST.replace("how long it takes", "how long");
  assert.deepEqual(withWordsEdited(gone, edit), { problem: "moved" });
  assert.equal(standsNow(documentText(`${gone}\nElsewhere: how long it takes.`), edit.passage), undefined, "the same words elsewhere are not these");
});

test("words that are a part of another word by now are not these, and those she wrote are known by both their sides", () => {
  const before = "We should all leave at nine in the morning, for 10 euro.";
  const now = (content: string, words: string) => standsNow(documentText(content), passageIn(before, words)) !== undefined;
  assert.deepEqual([now(before.replace("nine", "nineteen"), "nine"), now(before.replace("10", "10,5"), "10"), now(before.replace("leave", "go"), "nine")], [false, false, true]);
  const made = (content: string, typed: string) => isWritten(documentText(content), { passage: passageIn(before, "nine in the morning"), runs: [{ text: typed, at: 0, typed: true }] });
  const evening = before.replace("nine in the morning", "nine thirty in the evening");
  assert.deepEqual([made(evening, "nine"), made(evening, "nine thirty in the evening"), made(before.replace("nine in the morning, ", ""), ""), made(evening, "")], [false, true, false, false]);
  assert.equal(made(before.replace(" nine in the morning", ""), ""), true);
  // With nothing before them, or after, only the very beginning or end of the text is their place.
  const alone = (content: string, words: string, typed: string, next: string) => isWritten(documentText(next), { passage: passageIn(content, words), runs: typed ? [{ text: typed, at: 0, typed: true }] : [] });
  assert.deepEqual([alone("# Draft title\n\nSome text stands here.", "Draft title", "", "# Another heading\n\nSome text stands here."), alone("# Draft title\n\nSome text stands here.", "Draft title", "", "Some text stands here."),
    alone("Short.", "Short.", "OK", "It is OK now."), alone("Short.", "Short.", "OK", "OK")], [false, true, false, true]);
});

test("there is something to save once the words differ", () => {
  const passage = passageIn(LIST, "tasks for");
  const untouched = untouchedRuns("tasks for");
  assert.equal(isEdited(LIST, { passage, runs: untouched }), false);
  const typed = retyped(untouched, "tasksx for", 6);
  assert.deepEqual([isEdited(LIST, { passage, runs: typed }), isEdited(LIST, { passage, runs: retyped(typed, "tasks for", 5) })], [true, false]);
  // The same words, typed anew over all of them, are bold now.
  assert.equal(isEdited(LIST, { passage, runs: [{ text: "tasks for", at: 0, typed: true }] }), true);
});
