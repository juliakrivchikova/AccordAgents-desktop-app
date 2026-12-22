import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { extractChatMentions } from "../../../shared/chatDeliveryPolicy";
import { CHAT_ATTACHMENTS_MAX_TOTAL_BYTES, CHAT_FILE_MAX_ATTACHMENTS } from "../../../shared/chatAttachments";
import { withAttachedPicture, type PendingChatImage } from "../chat/use-chat-composer-images";
import { withPickedElement } from "./picked-element-draft";

test("what a page wrote in a picked element is only quoted: it calls no member, whatever it holds", () => {
  const picked = { url: "https://example.com/@admin", selector: "a#\\@team", html: "<p>``` @team ```` @all</p>" };
  assert.deepEqual(extractChatMentions(`${withPickedElement("@me look", picked)}and @other`), ["me", "other"]);
  // Nor after a code block the User left open.
  for (const draft of ["@me see\n```js\ncode", "@me use a ``` fence"]) assert.deepEqual(extractChatMentions(withPickedElement(draft, picked)), ["me"], draft);
  assert.deepEqual(extractChatMentions(withPickedElement("@me look", picked).replace("```html", "")), ["me"], "nor once the User edits its block");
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
    const [, address, path] = /<!-- (.*) -->\n<!-- (.*) -->/.exec(withPickedElement("", { url, selector, html: "" }))!;
    assert.equal(decodeURIComponent(address!), url);
    assert.equal(document.querySelector(path!), field, path);
  }
});

test("a picked element's picture is held to the limits of an attached file", () => {
  const picture = (sizeBytes: number, status: PendingChatImage["status"] = "ready"): PendingChatImage =>
    ({ id: String(Math.random()), kind: "image", filename: "element.jpg", mimeType: "image/jpeg", sizeBytes, dataBase64: "", status });
  const full = Array.from({ length: CHAT_FILE_MAX_ATTACHMENTS }, () => picture(1));
  assert.equal(withAttachedPicture(full, picture(1)).at(-1)?.status, "error", "told, not dropped");
  assert.equal(withAttachedPicture([picture(CHAT_ATTACHMENTS_MAX_TOTAL_BYTES)], picture(1)).at(-1)?.status, "error");
  assert.equal(withAttachedPicture([picture(CHAT_ATTACHMENTS_MAX_TOTAL_BYTES, "error")], picture(1)).at(-1)?.status, "ready");
});
