import assert from "node:assert/strict";
import test from "node:test";

import { chatReferencesOf } from "./chatReferences";
import { firstTextLine } from "./mainSessionView";
import { markdownInlinePlainText, parseMarkdownInline } from "./markdownInline";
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

test("a message's chats: each once, in its order, wherever its text names them", () => {
  assert.deepEqual(chatReferencesOf([[
    `**Сейчас:** [Документы](#chat:${DOCS})`,
    `- **[Починить пуш](#chat:${PUSH})**`,
    `> и ещё раз [документы](#chat:${DOCS})`
  ].join("\n")]), [DOCS, PUSH]);
});

test("a reference shown as code is an example, not a chat to open", () => {
  assert.deepEqual(chatReferencesOf([[
    `Пишется так: \`[title](#chat:${PUSH})\``,
    "```md", `[title](#chat:${PUSH})`, "```",
    "> ```", `> [title](#chat:${PUSH})`, "> ```",
    `А это ссылка: [Документы](#chat:${DOCS})`
  ].join("\n")]), [DOCS]);
});

test("a table's cells are read one by one, as they are drawn", () => {
  assert.deepEqual(chatReferencesOf([`| Клавиша | Чат | Знак |\n|---|---|---|\n| the \` key | [Пуши](#chat:${PUSH}) | the \` sign |`]), [PUSH]);
});

test("a code block left open ends with its quote and with its text, as it is drawn", () => {
  assert.deepEqual(chatReferencesOf([`> \`\`\`\n> [title](#chat:${PUSH})\n\n[Документы](#chat:${DOCS})`]), [DOCS]);
  assert.deepEqual(chatReferencesOf(["Лог:\n```\nnpm test", `[Документы](#chat:${DOCS})\n\`\`\`\n[title](#chat:${PUSH})\n\`\`\``]), [DOCS]);
});

test("a preview shows a reference by its words, brackets in a title included", () => {
  const text = `Делают в [[Bug] Fix crash](#chat:${PUSH}), вызов list[name](event)`;
  assert.equal(mobileSnippet(text), "Делают в [Bug] Fix crash, вызов list[name](event)");
  for (const preview of [firstTextLine(text), turnFinishedNotePreview(text)]) assert.match(preview, /^Делают в \[Bug\] Fix crash, /);
});
