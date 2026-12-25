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

test("work that breaks off after its first record leaves nothing", async () => {
  let isAborted = false;
  const transaction = {
    objectStore: () => ({ put: () => undefined }),
    abort: () => {
      isAborted = true;
      setImmediate(() => transaction.onabort?.());
    }
  } as { onabort?(): void; objectStore(): unknown; abort(): void };
  const connection = { version: 8, objectStoreNames: { contains: () => true }, transaction: () => transaction, close: () => undefined };
  const factory = { open: () => {
    const request = { result: connection } as unknown as IDBOpenDBRequest;
    queueMicrotask(() => request.onsuccess?.(new Event("success")));
    return request;
  } } as unknown as IDBFactory;
  await assert.rejects(openDatabase(factory, ["meta"]).write(["meta"], (kept) => {
    kept.put("meta", { key: "chatTitles", titles: {} });
    throw new Error("the second cannot be kept");
  }), /second/);
  assert.equal(isAborted, true);
});
