import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryDatabase } from "../storage/memory.test-helpers";
import { createDrafts, type Draft } from "./drafts";

const picture = { dataBase64: "AA==", mimeType: "image/png", filename: "a.png" };
const later = { dataBase64: "AA==", mimeType: "image/png", filename: "b.png" };

for (const { name, sent, since, left } of [
  { name: "nothing since", sent: { text: "one", files: [picture] }, since: {}, left: { text: "", files: [] } },
  { name: "letters and a file added since", sent: { text: "one", files: [picture] }, since: { text: "one two", files: [picture, later] }, left: { text: " two", files: [later] } },
  { name: "words of their own since", sent: { text: "one" }, since: { text: "two" }, left: { text: "two", files: [] } }
] satisfies Array<{ name: string; sent: Draft; since: Draft; left: Draft }>) {
  test(`what is sent leaves the field, what she wrote meanwhile stays: ${name}`, () => {
    const drafts = createDrafts(memoryDatabase());
    drafts.change("new-chat", sent);
    const taken = drafts.all.get()["new-chat"];
    drafts.change("new-chat", since);
    drafts.clear("new-chat", taken);
    assert.deepEqual(drafts.all.get()["new-chat"], left);
  });
}
