import assert from "node:assert/strict";
import test from "node:test";

import { firstTextLine } from "./mainSessionView";
import { chatReferencePieces, chipEdges, markdownInlinePlainText, parseMarkdownInline } from "./markdownInline";
import { mobileSnippet } from "./mobileChatRow";
import { turnFinishedNotePreview } from "./turnFinishedNote";

const PUSH = "2ce75991-ba09-4ed7-b284-65510130a305";
const DOCS = "7f0f4e6c-aa86-4d0a-9b1e-0a64bdc4e35a";

test("a reference to a chat is read whole, with a chat's title as its words", () => {
  assert.deepEqual(parseMarkdownInline(`Это делают в [Починить пуш](#chat:${PUSH}).`), [
    { type: "text", text: "Это делают в " },
    { type: "chatLink", conversationId: PUSH, label: "Починить пуш" },
    { type: "text", text: "." }
  ]);
  // A title may hold brackets of its own, and those before it are not its.
  assert.equal(markdownInlinePlainText(`[[Bug] Fix [x] crash](#chat:${PUSH})`), "[Bug] Fix [x] crash");
  assert.equal(markdownInlinePlainText(`[Fix ] in parser](#chat:${PUSH})`), "Fix ] in parser");
  assert.equal(markdownInlinePlainText(`[x] [ ] [a] [Пуши](#chat:${PUSH}), [b] [Документы](#chat:${DOCS})`), "[x] [ ] [a] Пуши, [b] Документы");
  // Without a title it is no reference.
  assert.deepEqual(parseMarkdownInline("Room #chat:matrix.org"), [{ type: "text", text: "Room #chat:matrix.org" }]);
});

test("bold text on the phone is cut at its references", () => {
  assert.deepEqual(chatReferencePieces(`Чат [Пуши](#chat:${PUSH}) и [a] [Документы](#chat:${DOCS})`), [
    { text: "Чат " }, { text: "Пуши", conversationId: PUSH }, { text: " и [a] " }, { text: "Документы", conversationId: DOCS }
  ]);
  const example = `пишется \`[title](#chat:${PUSH})\``;
  assert.deepEqual(chatReferencePieces(example), [{ text: example }]);
});

test("the marks beside a chip are the ones a line must not leave behind", () => {
  assert.deepEqual(chipEdges("в чате «", "», там же"), ["«", "»,"]);
  assert.deepEqual(chipEdges("смотри (", ")."), ["(", ")."]);
  assert.deepEqual(chipEdges("в чате ", " и дальше."), ["", ""]);
  assert.deepEqual(chipEdges("", "........ готово"), ["", "..."], "a row of dots may break");
});

test("a preview shows a reference by its words, brackets in a title included", () => {
  const text = `Делают в [[Bug] Fix crash](#chat:${PUSH}), вызов list[name](event)`;
  assert.equal(mobileSnippet(text), "Делают в [Bug] Fix crash, вызов list[name](event)");
  for (const preview of [firstTextLine(text), turnFinishedNotePreview(text)]) assert.match(preview, /^Делают в \[Bug\] Fix crash, /);
});
