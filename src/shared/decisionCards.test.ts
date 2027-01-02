import assert from "node:assert/strict";
import test from "node:test";
import { answerText, answerWords, decisionCards, decisionCardsProblem, decisionsOf, decisionsWith, looseOptionsProblem, questionsReworded } from "./decisionCards";
import { documentText } from "./documentText";
import { documentWords, sameWords } from "./documentWords";

const card = (lines: string) => `\`\`\`decision\n${lines}\n\`\`\``;
const FORMAT = "id: format\nquestion: Which format?\noption: Markdown | Reads anywhere\noption: One HTML file | Looks like the chat\nrecommended: 1";
const ANSWER = { option: "Markdown", at: "2026-12-30T09:14:00.000Z", messageId: "m1" };

test("a card is read from its block; a wrong one is named with what is wrong", () => {
  assert.deepEqual(decisionCards(`Text.\n\n${card(FORMAT)}\n\n\`\`\`ts\nx\n\`\`\``), [{
    id: "format", question: "Which format?", recommended: 0,
    options: [{ label: "Markdown", description: "Reads anywhere" }, { label: "One HTML file", description: "Looks like the chat" }]
  }]);
  assert.equal(decisionCards(card(FORMAT.replace("recommended: 1", "recommended: One HTML file")))[0]!.recommended, 1);
  const problems: [string, RegExp][] = [
    [card(FORMAT.replace("id: format\n", "")), /needs an id/],
    [card("id: a\nquestion: Q?\noption: One"), /2 to 12 options/],
    [card(`${FORMAT}\nWhy: because`), /"Why: because" is none of/],
    [card(FORMAT.replace("One HTML file", "Markdown")), /label of its own/],
    [card(FORMAT.replace("recommended: 1", "recommended: 3")), /names no option/],
    [`${card(FORMAT)}\n\n${card(FORMAT)}`, /"format" cannot be asked: another card has the same id/],
    [card(FORMAT).replace(/^/gm, "> "), /inside a quote/]
  ];
  for (const [content, expected] of problems) assert.match(decisionCardsProblem(content) ?? "", expected);
  assert.equal(decisionCardsProblem(`${card(FORMAT)}\n\n${card(FORMAT.replace("id: format", "id: place"))}`), undefined);
});

test("an option shows a picture of the paper; its words stay its answer", () => {
  const pictured = (...options: string[]) => card(`id: bar\nquestion: Where?\n${options.map((option) => `option: ${option}`).join("\n")}`);
  const bar = { label: "Bar", description: "In sight | always", picture: "Send all, А (1).png" };
  for (const written of ["Bar | In sight | always | ![Bar](Send all, А (1).png)", "Bar | ![Bar](<Send all, А (1).png>) | In sight | always", "Bar | In sight | always ![Bar](Send all, А (1).png)", "![Bar](Send all, А (1).png) | Bar | In sight | always"]) {
    assert.deepEqual(decisionCards(pictured(written, "Top"))[0]!.options, [bar, { label: "Top" }], written);
  }
  // On the web it is a link, and in code it is written of: words, as before.
  for (const words of ["Bar | ![Bar](https://example.com/bar.png)", "Bar | as `![Bar](bar.png)`"]) assert.equal(decisionCards(pictured(words, "Top"))[0]!.options[0]!.picture, undefined, words);
  const problems: [string, RegExp][] = [
    [pictured("![Bar](bar.png)", "Top"), /label of its own, in words/],
    [pictured("Bar | ![a](a.png) ![b](b.png)", "Top"), /shows one picture/],
    [pictured("Bar | ![a](a b.png)", "Top | ![b](shots/a%20b.png)"), /two options show the same picture/]
  ];
  for (const [content, expected] of problems) assert.match(decisionCardsProblem(content) ?? "", expected);
  const [before, after] = [pictured("Bar | ![a](a.png)", "Top"), pictured("Bar | ![a](b.png)", "Top")];
  assert.deepEqual(questionsReworded(before, decisionCards(after)), ["Where?"], "another picture is another question");
  assert.equal(decisionsOf(decisionCards(after), [{ id: "bar", question: "Where?", answer: { ...ANSWER, option: "Bar" } }])[0]!.answer!.option, "Bar");
});

test("a card is no text of the paper: what stands around it reads the same with and without it", () => {
  const plain = "# Export\n\nSaved as a file.\n\nFrom the menu.";
  const asked = `${card(FORMAT.replace("id: format", "id: first"))}\n\n${plain.replace("file.", `file.\n\n${card(FORMAT)}`)}`;
  assert.equal(documentText(asked).text, documentText(plain).text);
  const [before, after] = [documentWords(plain).words, documentWords(asked).words];
  assert.deepEqual(sameWords(before, after), [{ before: 0, after: 0, length: before.length }]);
});

test("an answer stays with its question while that is asked the same way and still offers it", () => {
  const cards = decisionCards(card(FORMAT));
  const asked = { decisionId: "format", question: "Which format?" };
  const made = decisionsWith(cards, undefined, asked, ANSWER)!;
  assert.deepEqual(made, [{ id: "format", question: "Which format?", answer: ANSWER }]);
  assert.deepEqual(decisionsOf(decisionCards(card(FORMAT.replace("| Looks like the chat", "| Heavy"))), made), made);
  assert.equal(decisionsOf(decisionCards(card(FORMAT.replace("Markdown", "PDF"))), made)[0]!.answer, undefined);
  assert.equal(decisionsWith(cards, undefined, { ...asked, question: "Which one?" }, ANSWER), undefined);
  assert.equal(decisionsWith(cards, undefined, asked, { ...ANSWER, option: "PDF" }), undefined);
  assert.equal(decisionsWith(cards, made, asked, undefined)![0]!.answer, undefined);
  // No member rewords a question, answered or not; it may take one out.
  assert.deepEqual(questionsReworded(card(FORMAT), []), []);
  assert.deepEqual(questionsReworded(card(FORMAT), decisionCards(card(FORMAT.replace("| Reads anywhere", "")))), ["Which format?"]);
  assert.deepEqual(questionsReworded(card(FORMAT), decisionCards(card(FORMAT.replace("recommended: 1", "")))), []);
});

test("what she wrote about an option is one text with it, and read from that text again", () => {
  const place = { kind: "decision", artifactId: "a", name: "Plan", version: 1, decisionId: "lock l", question: "Change locked text?", option: { label: "Keep as it is" } } as const;
  const why = "Too vague:\n\nname the day.";
  for (const answer of [{ option: "Keep as it is" }, { option: "Keep as it is", why }]) assert.deepEqual(answerWords({ place, text: answerText(answer) }), answer);
  assert.equal(answerText({ option: "Keep as it is", why: " \n" }), "Keep as it is");
  const { option: _, ...own } = place;
  assert.deepEqual(answerWords({ place: own, text: answerText({ words: why }) }), { words: why });
});

test("a question's lines without the block around them are named to the agent; a card, a list of words and an example are not", () => {
  const lines = "decision-syntax: How are tags given?\noption: `--tag` flag | Explicit\noption: `#hashtag` | In the text\nrecommended: 1";
  assert.match(looseOptionsProblem(`# Tags\n\n${lines}`) ?? "", /plain text[\s\S]*```decision\nid: /);
  assert.ok(looseOptionsProblem("- option: Markdown\n- option: HTML"));
  for (const fine of [`\`\`\`decision\nid: a\nquestion: Q?\noption: A\noption: B\n\`\`\``, `\`\`\`yaml\n${lines}\n\`\`\``, "One option: a flag.\nAnother option: a tag."]) assert.equal(looseOptionsProblem(fine), undefined);
});
