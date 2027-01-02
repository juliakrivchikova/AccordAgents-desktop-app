import assert from "node:assert/strict";
import test from "node:test";

import { stripChatControlBlocks } from "./chatControlBlocks";
import { extractChatMentions } from "./chatDeliveryPolicy";
import { withoutFencedCode } from "./codeFence";
import { compactCommandText } from "./compactCommand";
import { decisionCards, decisionCardsProblem, looseOptionsProblem } from "./decisionCards";
import { documentText } from "./documentText";
import { pieceOfLock } from "./askedPiece";
import { askedWording } from "./lockedChange";
import { lockablePlace } from "./lockedText";
import { markdownBlocks, type MarkdownBlock } from "./markdownBlocks";
import { lockRequests } from "./requestedChange";
import { paperHeadings } from "./paperParts";
import { sendsAndSigns } from "./paperStatus";
import { splitPickedElements, withPickedElements } from "./pickedElements";
import { writtenPlace } from "./writtenText";

const CARD = "```decision\nid: meeting-day\nquestion: Which day?\noption: Monday | Early\noption: Friday | Late\n```";
/** A paper that shows what a question looks like: the case an agent was refused with (2027-01-02). */
const EXAMPLE = `Before\n\n\`\`\`\`markdown\n${CARD}\n\`\`\`\`\n\nAfter`;
const code = (content: string, language?: string): MarkdownBlock => ({ type: "code", content, language });
const words = (...lines: string[]): MarkdownBlock => ({ type: "paragraph", lines });

const BLOCKS: Array<{ name: string; text: string; blocks: MarkdownBlock[] }> = [
  { name: "a block in a longer one stands in it as written", text: EXAMPLE, blocks: [words("Before"), code(CARD, "markdown"), words("After")] },
  { name: "one of three ends at three, or more", text: "```js\na\n```\nb\n```\nc\n`````\nd", blocks: [code("a", "js"), words("b"), code("c"), words("d")] },
  { name: "words after the marks end no block", text: "```\na\n``` b\n```", blocks: [code("a\n``` b")] },
  { name: "one that is still written goes to the end", text: "````md\n```js\na\n```", blocks: [code("```js\na\n```", "md")] },
  { name: "code within a line opens no block", text: "```a```\n\nb", blocks: [words("```a```"), words("b")] },
  { name: "in an item, at any indent", text: "- one\n    ```sh\n    a\n    ```\n- two", blocks: [{ type: "ul", items: ["one"], indent: 0 }, code("    a", "sh"), { type: "ul", items: ["two"], indent: 0 }] },
  { name: "tildes are words, as before", text: "~~~\na\n~~~", blocks: [words("~~~", "a", "~~~")] },
  { name: "in a quote, which a line without > ends there and right under it", text: "> ````\n> ```\nb\n> ```\n> a\n> ```\nc",
    blocks: [{ type: "quote", blocks: [code("```")] }, words("b"), { type: "quote", blocks: [code("a")] }, words("c")] }
];
for (const { name, text, blocks } of BLOCKS) test(`a block of code: ${name}`, () => assert.deepEqual(markdownBlocks(text), blocks));

test("a question shown as an example asks nothing, and its text can be changed where it is written", () => {
  assert.deepEqual([decisionCards(EXAMPLE), decisionCardsProblem(EXAMPLE), looseOptionsProblem(EXAMPLE)], [[], undefined, undefined]);
  assert.deepEqual(decisionCards(`${EXAMPLE}\n\n${CARD}`).map(({ id }) => id), ["meeting-day"]);
  assert.match(looseOptionsProblem(`\`\`\`markdown\n${CARD}\n\`\`\`\n\nText\n\n${CARD}`)!, /^An example of a question ends/);
  const from = documentText(EXAMPLE).text.indexOf("Friday");
  const place = writtenPlace(EXAMPLE, from, from + 6)!;
  assert.equal(EXAMPLE.slice(place.from, place.to), "Friday");
  assert.deepEqual(paperHeadings("````\n```\n# no\n```\n# no\n````\n# Yes").map(({ title }) => title), ["Yes"]);
});

test("new words for locked code stay code: an example of a question never becomes one", () => {
  const { text } = documentText(EXAMPLE);
  const lock = (first: string, last: string) => ({ id: "L", setAt: "t", passage: lockablePlace(EXAMPLE, text.indexOf(first), text.indexOf(last) + last.length)! });
  const whole = lock("```decision", "Late\n```");
  const next = CARD.replace("Friday", "Sunday");
  assert.equal(askedWording(EXAMPLE, whole, next), `\`\`\`\`markdown\n${next}\n\`\`\`\``);
  assert.equal(askedWording(EXAMPLE, whole, `\`\`\`\`md\n${next}\n\`\`\`\``), `\`\`\`\`md\n${next}\n\`\`\`\``, "fenced by its member already");
  const asked = { ...whole, asked: { id: "a", by: "drew", at: "t", to: askedWording(EXAMPLE, whole, next) } };
  const { additions, deletions } = lockRequests(EXAMPLE, [asked])[0]!.comparison;
  assert.deepEqual([additions, deletions], [1, 1], "only the line that differs is shown as changed");
  assert.equal(askedWording("```\na\n```", { id: "L", setAt: "t", passage: lockablePlace("```\na\n```", 0, 1)! }, "b"), "```\nb\n```");
  const steps = "````md\nRun it so:\n```js\na\n```\n````";
  const locked = { id: "L", setAt: "t", passage: lockablePlace(steps, 0, documentText(steps).text.length)! };
  assert.equal(askedWording(steps, locked, "```js\nb\n```\nThen stop."), "````md\n```js\nb\n```\nThen stop.\n````");
  const echo = "```sh\necho '```'\n```";
  assert.equal(askedWording(echo, { id: "L", setAt: "t", passage: lockablePlace(echo, 0, 10)! }, "```sh\necho '```' done\n```"), "```sh\necho '```' done\n```");
  // A piece of it, asked about with its marks; a question in place of ordinary words is refused as before.
  assert.ok("lock" in pieceOfLock(EXAMPLE, [whole], { oldText: CARD, newText: next }));
  const plain = { id: "P", setAt: "t", passage: lockablePlace("Before", 0, 6)! };
  assert.match((pieceOfLock("Before", [plain], { oldText: "Before", newText: CARD }) as { problem: string }).problem, /^A question to User cannot stand/);
  const fenced = { id: "F", setAt: "t", passage: lockablePlace("```\na\n```", 0, 1)! };
  for (const asked of [CARD, "```decision\nid: q\nquestion: Which?\noption: A\n```"]) {
    assert.match((pieceOfLock("```\na\n```", [fenced], { oldText: "```\na\n```", newText: asked }) as { problem: string }).problem, /^A question to User cannot stand/);
  }
});

test("a changed example is a change of the paper: her button does not sign it with the answers", () => {
  const paper = (content: string) => ({ content, signable: true, decisions: [{ id: "q", question: "Which?", answer: { option: "A", at: "t", unsent: true } }] }) as never;
  const asked = "```decision\nid: q\nquestion: Which?\noption: A\noption: B\n```";
  assert.equal(sendsAndSigns(paper(`${EXAMPLE}\n\n${asked}`), { content: EXAMPLE }, []), true, "only a question came");
  assert.equal(sendsAndSigns(paper(`${EXAMPLE.replace("Friday", "Sunday")}\n\n${asked}`), { content: EXAMPLE }, []), false);
});

test("no name, command or choice is read in code, however it is nested; what stands outside is", () => {
  const nested = "````md\n```js\n@inner\n```\n@inner\n````\n@outer";
  assert.deepEqual(extractChatMentions(nested), ["outer"]);
  assert.deepEqual(extractChatMentions("- ```js\n  @a\n  ```\n@b\n```\n@c\n```\n```@d``` @e"), ["b", "e"]);
  assert.deepEqual(extractChatMentions("```js\n@a\n``` @b"), ["b"], "one left open is cut at the next marks, as it was");
  assert.deepEqual(extractChatMentions("look: ```\n@a\n```\n@b\n```\n@c\n```"), ["b"], "so is one that begins within a line");
  assert.equal(withoutFencedCode("a\r\n```\r\nb\r\n```\r\nc"), "a\r\n\r\nc");
  assert.equal(compactCommandText("````\n```\n/compact\n```\n/compact\n````"), undefined);
  const choice = "User choice:\nQ: Which?\nO1: A\nO2: B";
  assert.equal(stripChatControlBlocks(`\`\`\`\`\n\`\`\`\n${choice}\n\`\`\`\n${choice}\n\`\`\`\`\nText\n${choice}`), `\`\`\`\`\n\`\`\`\n${choice}\n\`\`\`\n${choice}\n\`\`\`\`\nText`);
  assert.equal(stripChatControlBlocks(`\`\`\`js\na\n\`\`\` That is it.\n${choice}`), "```js\na\n``` That is it.", "what makes a card is not shown as text too");
  assert.equal(stripChatControlBlocks(`\`\`\`\n${choice}`), `\`\`\`\n${choice}`, "nor is it taken out of code that is still written");
});

test("a block she left open is closed by its own marks before the elements she picked", () => {
  const element = { url: "https://a.com", selector: "#a", html: "<p>a</p>" };
  const own = (text: string): string => splitPickedElements(withPickedElements(text, [element])).text;
  assert.deepEqual(["````\n```\na", "```\na", "see ```a", "````\n```js\na\n````", "- ```js\n  a\n  ```", "see: ```\na\n```\n@b"].map(own), ["````\n```\na\n````", "```\na\n```", "see ```a\n```", "````\n```js\na\n````", "- ```js\n  a\n  ```", "see: ```\na\n```\n@b"]);
});

test("headings after a block in a nested item are still found", () => {
  assert.deepEqual(paperHeadings("# A\n- one\n  - ```sh\n    x\n    ```\n\n# B").map(({ title }) => title), ["A", "B"]);
});

test("a long text with marks of code that end nothing is read at once", () => {
  const started = performance.now();
  for (const text of ["```" + "x".repeat(200_000) + "`", "```x\n".repeat(50_000), "`".repeat(20_000) + "a".repeat(200_000)]) {
    markdownBlocks(text);
    withoutFencedCode(text);
  }
  assert.ok(performance.now() - started < 1500);
});
