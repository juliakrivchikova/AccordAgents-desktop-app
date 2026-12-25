import assert from "node:assert/strict";
import test from "node:test";
import { memoryDatabase, settled } from "../storage/memory.test-helpers";
import { createDrafts, type Draft } from "./drafts";

const picture = { dataBase64: "AA==", mimeType: "image/png", filename: "a.png" };
const later = { dataBase64: "AA==", mimeType: "image/png", filename: "b.png" };

for (const { name, sent, since, left } of [
  { name: "nothing since", sent: { text: "one", files: [picture] }, since: {}, left: { text: "", files: [] } },
  { name: "letters and a file added since", sent: { text: "one", files: [picture] }, since: { text: "one two", files: [picture, later] }, left: { text: " two", files: [later] } },
  { name: "words of their own since", sent: { text: "one" }, since: { text: "two" }, left: { text: "two", files: [] } },
  { name: "what went wrong before", sent: { text: "one", problem: "Not sent." }, since: { text: "one two" }, left: { text: " two", files: [] } }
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

test("a secret, the code of a sign-in and what a file is doing stay in the field and never reach the disk", async () => {
  const database = memoryDatabase();
  const drafts = createDrafts(database);
  const draft: Draft = { picks: { token: { options: [], isOwn: true } }, secrets: { token: { own: "hunter2" } }, signInUrl: "http://localhost:1/callback?code=abc", files: [picture], isReading: true, problem: "This phone could not read it." };
  drafts.change("card:one", draft);
  await settled();
  assert.deepEqual(drafts.all.get()["card:one"], draft);
  assert.deepEqual([...database.rows("drafts").values()], [{ key: "card:one", picks: draft.picks }]);
});

test("what she types while a write fails is still kept", async () => {
  const memory = memoryDatabase();
  let writes = 0;
  const drafts = createDrafts({ ...memory, write: async (stores, work) => {
    writes += 1;
    if (writes > 1) return memory.write(stores, work);
    await settled();
    throw new Error("The connection to the database was lost.");
  } });
  drafts.change("chat:a", { text: "a" });
  drafts.change("chat:b", { text: "b" });
  await settled();
  await settled();
  assert.deepEqual([...memory.rows("drafts").keys()], ["chat:b"]);
});
