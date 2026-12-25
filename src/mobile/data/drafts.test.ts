import assert from "node:assert/strict";
import test from "node:test";
import { memoryDatabase, settled } from "../storage/memory.test-helpers";
import { createDrafts } from "./drafts";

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
