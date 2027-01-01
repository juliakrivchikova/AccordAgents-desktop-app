import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { DOCUMENT_INLINE, documentText } from "../../shared/documentText";
import { sessionsMentionPieces } from "../../shared/mainSessionView";
import { NotedMarkdown, type MarkdownParts } from "./markdown";
import { selectedText, type MarkdownNotes } from "./markdown-notes";

const CONTENT = [
  "# A **plan** of `work`", "Ask @main and (@ann), or [the site](https://a.b/c), then `@ann --go` and stop.  \nA second line.",
  "- one\n- two *stars* **bold `x`**", "| A | B |\n|---|---|\n| 1<br>2 | c \\| d |", "> quoted @main words\n> - in a list", "```ts\nconst a = 1;\nconst b = 2;\n```"
].join("\n\n");
const PARTS: MarkdownParts = {
  code: (content, _language, words) => <pre><code>{words ?? content}</code></pre>,
  card: ({ question }) => <div className="card">{question}</div>,
  piece: (piece) => piece.type === "code" ? <code>{piece.text}</code> : piece.type === "mention" ? <button>Member {piece.handle}</button> : <a>{"label" in piece ? piece.label : "piece"}</a>,
  mentions: (text) => sessionsMentionPieces(text, (handle) => handle === "ann", (handle) => handle === "main")
};

async function draw(notes: Partial<MarkdownNotes> = {}, content = CONTENT, parts = PARTS) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<NotedMarkdown content={content} parts={parts} notes={{ marks: [], boxes: [], removed: [], under: [], drawUnder: (id) => <aside>{id}</aside>, drawIn: (id) => <i>{id}</i>, ...notes }} />));
  return { host, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

test("every word on screen knows its place in the document's text", async () => {
  const { text } = documentText(CONTENT);
  const { host, unmount } = await draw();
  const leaves = [...host.querySelectorAll<HTMLElement>("[data-at]")];
  let read = "";
  for (const leaf of leaves) {
    const at = Number(leaf.dataset.at);
    const words = leaf.dataset.length ? text.slice(at, at + Number(leaf.dataset.length)) : leaf.textContent!;
    assert.equal(text.slice(at, at + words.length), words);
    read += words;
  }
  assert.equal(read, text.replace(/\n/g, "").replace("const a = 1;const b", "const a = 1;\nconst b"), "and nothing of it is left out");
  await unmount();
});

test("a selection reads back as places in the text: part of a word, a member whole, what is between them", async () => {
  const { text } = documentText(CONTENT);
  const { host, unmount } = await draw();
  const leaf = (words: string): Node => [...host.querySelectorAll("[data-at]")].find((item) => item.textContent!.includes(words))!.firstChild!;
  const select = (start: [Node, number], end: [Node, number]): string => {
    window.getSelection()!.setBaseAndExtent(...start, ...end);
    const piece = selectedText(host, window.getSelection());
    return piece ? text.slice(piece.from, piece.to) : "";
  };
  assert.equal(select([leaf("Ask "), 1], [leaf(" or "), 3]), "sk @main and (@ann), or");
  assert.equal(select([leaf("Ask "), 0], [host.querySelector("button")!.firstChild!, 2]), "Ask @main and (@ann");
  assert.equal(select([leaf("one"), 1], [leaf("two"), 3]), "ne\ntwo");
  assert.equal(select([leaf("const"), 6], [leaf("const"), 7]), "a");
  await unmount();
});

test("a picture is selected when the selection holds the picture itself, wherever Chrome puts its edges", async () => {
  // As PaperPicture draws it: the picture in a button, and the Comment button that shows under the pointer.
  const parts: MarkdownParts = { ...PARTS, inline: DOCUMENT_INLINE, piece: (piece) => piece.type === "picture" ? <span><button><img alt="" /></button><span><button>Comment</button></span></span> : PARTS.piece(piece) };
  const content = "![First](a.png)\n\nAs you turned it on:\n\n![Search](b.png)\n![Undo](c.png)\n\nNext part\n\n![](d.png)";
  const { text } = documentText(content);
  const { host, unmount } = await draw({}, content, parts);
  const words = (start: string): [Node, number][] => {
    const node = [...host.querySelectorAll("[data-at]")].find((item) => item.textContent!.startsWith(start))!.firstChild!;
    return [[node, 0], [node, node.textContent!.length]];
  };
  const [first, search, undo, last] = [...host.querySelectorAll("img")].map((image) => image.parentElement!);
  const [[line, lineEnd], [next]] = [words("As you"), words("Next")];
  const nextLine: [Node, number] = [(next[0] as Text).parentElement!.parentElement!, 0];
  const select = (start: [Node, number], end: [Node, number]) => {
    window.getSelection()!.setBaseAndExtent(...start, ...end);
    const piece = selectedText(host, window.getSelection());
    return piece && [text.slice(piece.from, piece.to), piece.picture];
  };
  assert.deepEqual(select([search, 0], [search, 1]), ["Search", "b.png"], "the picture alone");
  assert.deepEqual(select(lineEnd, [search, 1]), ["Search", "b.png"], "from the end of the line over it");
  assert.deepEqual(select(line, [search, 1]), ["As you turned it on:\n\nSearch", undefined]);
  assert.deepEqual(select(line, [search, 0]), ["As you turned it on:", undefined], "its edge is touched, it is not selected");
  assert.deepEqual(select([undo, 0], nextLine), ["Undo", "c.png"]);
  assert.equal(select([undo, 1], nextLine), undefined, "from behind the picture, nothing but its hidden button is there");
  assert.deepEqual(select([undo, 0], [next[0], 4]), ["Undo\n\nNext", undefined]);
  assert.deepEqual(select([search, 0], [undo, 1]), ["Search\nUndo", undefined], "two in a row");
  assert.deepEqual([select([first, 0], [first, 1]), select([last, 0], [last, 1])], [["First", "a.png"], ["d.png", "d.png"]], "the first and the last of the document");
  assert.equal(select([first, 0], [last, 1])![0], text);
  await unmount();
});

test("a mark covers its words across bold and code, and what stands under them is under their block or item", async () => {
  const { text } = documentText(CONTENT);
  const mark = (id: string, words: string) => ({ id, from: text.indexOf(words), to: text.indexOf(words) + words.length, className: "m" });
  const marks = [mark("a", "two *stars* bold x"), mark("b", "Ask @main and (@ann), or the"), mark("c", "= 1;\nconst")];
  const { host, unmount } = await draw({ marks, under: marks.map(({ id, to }) => ({ id, at: to })) });
  const marked = (id: string): string => [...host.querySelectorAll(`[data-mark="${id}"]`)].map((item) => item.textContent).join("");
  assert.deepEqual(["a", "b", "c"].map(marked), ["two *stars* bold x", "Ask main and (Member ann), or the site", "= 1;\nconst"]);
  const [first, last] = [host.querySelectorAll('[data-mark="a"][data-first]'), host.querySelectorAll('[data-mark="a"][data-last]')];
  assert.deepEqual([first.length, first[0]!.textContent, last.length, last[0]!.textContent], [1, "two *stars* ", 1, "x"]);
  assert.deepEqual([...host.querySelectorAll("aside")].map((item) => [item.textContent, item.parentElement!.tagName, item.previousElementSibling?.tagName]),
    [["b", "DIV", "P"], ["a", "LI", "STRONG"], ["c", "DIV", "PRE"]]);
  await unmount();
});

test("a frame goes around whole blocks and never around what stands under them; a mark's sign follows its last word", async () => {
  const { text, blocks } = documentText(CONTENT);
  const box = { id: "box", from: blocks[0]!.at, to: blocks[3]!.end, className: "box" };
  const sign = { id: "sign", from: text.indexOf("*stars*"), to: text.indexOf("bold x") + 4, className: "m", ends: true };
  const { host, unmount } = await draw({ boxes: [box], marks: [sign], under: [{ id: "note", at: blocks[1]!.end }] });
  const frames = [...host.querySelectorAll(".box")];
  assert.deepEqual(frames.map((frame) => [...frame.children].map(({ tagName }) => tagName)), [["H4", "P", "I"], ["UL", "DIV", "I"]]);
  assert.equal(frames[0]!.nextElementSibling?.textContent, "note");
  assert.deepEqual([...host.querySelectorAll('[data-mark="sign"] i')].map((drawn) => drawn.previousSibling?.textContent), ["bold"]);
  await unmount();
});

test("a question to the User stands between the words: no frame goes around it and nothing in it is text", async () => {
  const content = "One\n\n```decision\nid: q\nquestion: Which?\noption: A\noption: B\n```\n\nTwo";
  const { text } = documentText(content);
  assert.equal(text, "One\n\nTwo");
  const { host, unmount } = await draw({ boxes: [{ id: "box", from: 0, to: text.length, className: "box" }] }, content);
  assert.deepEqual([...host.querySelector(".markdown-text")!.children].map((item) => [item.className, item.textContent]), [["box", "Onebox"], ["card", "Which?"], ["box", "Twobox"]]);
  await unmount();
});

test("words taken out stand where they were, once, and are no part of the text on screen", async () => {
  const { text } = documentText(CONTENT);
  const after = (words: string) => text.indexOf(words) + words.length;
  const taken = (id: string, at: number, opens = false) => ({ id, text: id, at, opens, gap: true, className: "r" });
  const { host, unmount } = await draw({ removed: [
    taken("word", after("A plan")), taken("line", text.indexOf("A second"), true), taken("chip", after("(@ann")), taken("item", text.indexOf("two"), true), taken("code", text.indexOf("const b"), true)
  ] });
  assert.deepEqual([...host.querySelectorAll("del")].map((item) => [item.dataset.removed, item.parentElement!.textContent, item.previousSibling?.textContent ?? "", item.dataset.gap]), [
    ["word", "plan", "plan", "before"], ["chip", "Member ann", "Member ann", "before"], ["line", "A second line.", "", "after"], ["item", "two *stars* ", "", "after"],
    ["code", "const a = 1;\nconst b = 2;", "const a = 1;\n", "after"]
  ]);
  await unmount();
});
