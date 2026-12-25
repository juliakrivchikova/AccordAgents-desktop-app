import assert from "node:assert/strict";
import test from "node:test";
import { openDatabase } from "./database";

test("a database that never answers is given up on after two minutes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const silent = { open: () => ({}) } as unknown as IDBFactory;
  let ended = "waiting";
  openDatabase(silent, ["outbox"]).read(["outbox"], (transaction) => transaction.all("outbox")).catch(() => { ended = "given up"; });
  t.mock.timers.tick(120_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ended, "given up");
});
