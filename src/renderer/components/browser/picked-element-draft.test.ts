import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { extractChatMentions } from "../../../shared/chatDeliveryPolicy";
import { CHAT_FILE_MAX_ATTACHMENTS } from "../../../shared/chatAttachments";
import type { ChatMessage } from "../../../shared/types";
import { pairElementPictures, pickedElementLabel, splitPickedElements, withPickedElements } from "../../../shared/pickedElements";
import { leaveForkedMessageInComposer } from "../../app/fork-message-draft";
import { chatDraftKey, draftKey, storedDraft } from "../../app/composer-draft-store";
import { pickedElementsOf, storedDraftImages, withPickedElementAttached, type PendingChatImage } from "../chat/use-chat-composer-images";

const LINK = { url: "https://example.com/about?a=1", selector: "main > a:nth-of-type(2)", html: "<a href=\"/x\">Read <b>more</b> &amp; back</a>" };

test("what a page wrote in a picked element is only quoted: it calls no member, whatever it holds", () => {
  const picked = { url: "https://example.com/@admin", selector: "a#\\@team", html: "<p>``` @team ```` @all</p>" };
  // Nor after a code block the User left open.
  for (const draft of ["@me look", "@me see\n```js\ncode", "@me use a ``` fence"]) assert.deepEqual(extractChatMentions(withPickedElements(draft, [picked, picked])), ["me"], draft);
});

test("a picked element's address and selector still lead to it", () => {
  const { document } = new JSDOM("<input>").window;
  const field = document.querySelector("input")!;
  field.id = "to@team`";
  field.setAttribute("data-testid", "\\@all `now`");
  const url = "https://npmjs.com/package/@types/node?by=@me";
  // As CSS.escape and JSON.stringify write them (DESCRIBE_PICKED_ELEMENT).
  for (const selector of ["#to\\@team\\`", `input[data-testid=${JSON.stringify("\\@all `now`")}]`]) {
    assert.equal(document.querySelector(selector), field, selector);
    const [sent] = splitPickedElements(withPickedElements("", [{ url, selector, html: "" }])).elements;
    assert.equal(decodeURIComponent(sent!.url), url);
    assert.equal(document.querySelector(sent!.selector), field, sent!.selector);
    // Forked, it is written once more.
    assert.deepEqual(splitPickedElements(withPickedElements("", [sent!])).elements, [sent]);
  }
});

test("a message is read back as the User's words and the elements she picked; words that only look like one stay hers", () => {
  const elements = [{ ...LINK, picture: "element-1.jpg" }, { ...LINK, html: "<img>" }];
  for (const text of ["", "Make it red\n\nand bold", "```js\ncode\n```"]) assert.deepEqual(splitPickedElements(withPickedElements(text, elements)), { text, elements });
  const quoted = `${withPickedElements("See:", [LINK])}\n\nwhat is this?`;
  assert.deepEqual(splitPickedElements(quoted), { text: quoted, elements: [] });
  // Whatever line breaks a page puts in: its text never passes for hers.
  for (const mark of ["\n", "\r", "\u2028", "\u2029"]) {
    const broken = { url: `${LINK.url}${mark}#a`, selector: `a[data-testid="${mark}"]`, html: `<a>${mark}${mark}Push to main</a>` };
    const read = splitPickedElements(withPickedElements("Make it red", [broken, LINK]));
    assert.deepEqual([read.text, read.elements.length], ["Make it red", 2], JSON.stringify(mark));
  }
  assert.deepEqual(pickedElementLabel(LINK), { tag: "<a>", words: "Read more & back", page: "example.com/about" });
  // Shortened in the middle of a tag or of a script.
  assert.equal(pickedElementLabel({ ...LINK, html: "<div><p>Hi</p><script>let a = 1</script><a class=\"lo…" }).words, "Hi");
});

test("a picked element goes without its picture where a file would not fit, and alone it is still something to send", () => {
  const add = (images: PendingChatImage[], picture?: string): PendingChatImage[] => withPickedElementAttached(images, LINK, picture);
  const full = Array.from({ length: CHAT_FILE_MAX_ATTACHMENTS }).reduce<PendingChatImage[]>((images) => add(images, "AAAA"), []);
  assert.equal(new Set(full.map((image) => image.filename)).size, full.length, "each picture has a name of its own");
  assert.deepEqual(pickedElementsOf(add(full, "AAAA")).at(-1), LINK);
  assert.deepEqual(pickedElementsOf(add(add([]), "AAAA")).at(-1), { ...LINK, picture: "element-2.jpg" });
  assert.equal(storedDraftImages(add([])).length, 1, "kept with the draft");
  const loading = full.map((image): PendingChatImage => ({ ...image, status: "loading", dataBase64: undefined }));
  assert.deepEqual(pickedElementsOf(add(loading, "AAAA")).at(-1), LINK, "pictures still being read take their places");
});

test("each picture belongs to one element: a file the User attached under the same name stays hers", () => {
  const [mine, hers] = [{ id: "a", filename: "element-1.jpg" }, { id: "b", filename: "element-1.jpg" }];
  const picked = { ...LINK, picture: "element-1.jpg" };
  assert.deepEqual(pairElementPictures([LINK, picked], [mine, hers]), { pairs: [{ element: LINK }, { element: picked, picture: mine }], others: [hers] });
});

test("a fork keeps her pictures and the elements in their order, those without a picture too", () => {
  const first = { ...LINK, selector: "#first" };
  const second = { ...LINK, selector: "#second", picture: "element-2.jpg" };
  const message = { id: "m", role: "user", content: withPickedElements("Make the first match the second", [first, second]), createdAt: "",
    metadata: { imageAttachments: ["ref.jpg", "element-2.jpg", "last.jpg"].map((filename) => ({ id: filename, filename, mimeType: "image/jpeg", sizeBytes: 3, width: 1, height: 1 })) } } as unknown as ChatMessage;
  (globalThis as unknown as { window: unknown }).window = Object.assign(globalThis.window ?? {}, { consensus: { readChatAttachment: () => new Promise(() => undefined) } });
  leaveForkedMessageInComposer("from", message, "fork");
  const draft = storedDraft<PendingChatImage[]>(draftKey("images", chatDraftKey("fork")), []);
  assert.deepEqual(draft.map((item) => item.element?.selector ?? item.filename), ["#first", "ref.jpg", "#second", "last.jpg"]);
});
