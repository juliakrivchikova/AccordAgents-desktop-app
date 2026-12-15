import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { browserStoreIsPrimary, ComposerDraftStore, parseComposerDraftOwner, parseComposerDraftWrites } from "./composerDrafts";

async function store(): Promise<{ drafts: ComposerDraftStore; userData: string }> {
  const userData = path.join(await mkdtemp(path.join(os.tmpdir(), "aa-composer-drafts-")), "userData");
  return { drafts: new ComposerDraftStore(userData, true), userData };
}

const sorted = (entries: Array<{ key: string; value: unknown }>) => [...entries].sort((a, b) => a.key.localeCompare(b.key));

test("drafts are written and removed in the order asked; replaceAll leaves exactly the copy found current and its owner", async () => {
  const { drafts, userData } = await store();
  assert.deepEqual(await drafts.load(), { drafts: [], browserStorePrimary: true });
  const picture = [{ id: "p1", filename: "a.png", mimeType: "image/png", sizeBytes: 3, dataBase64: "AAAA", status: "ready" }];
  await Promise.all([
    drafts.write([{ key: "text|chat:a", value: "hello" }, { key: "images|chat:a", value: picture }]),
    drafts.write([{ key: "text|chat:a", remove: true }, { key: "text|new", value: "x" }, { key: "text|new", remove: true }]),
    drafts.write([{ key: "text|chat:a", value: "hello again" }])
  ]);
  assert.deepEqual(sorted((await drafts.load()).drafts), [{ key: "images|chat:a", value: picture }, { key: "text|chat:a", value: "hello again" }]);
  await drafts.replaceAll([{ key: "text|chat:a", value: "from IndexedDB" }, { key: "text|chat:b", value: "b" }], "indexeddb", ["images|chat:a"]);
  const saved = await new ComposerDraftStore(userData, false).load();
  assert.deepEqual({ ...saved, drafts: sorted(saved.drafts) }, { owner: "indexeddb", browserStorePrimary: false, drafts: [
    { key: "images|chat:a", value: picture }, { key: "text|chat:a", value: "from IndexedDB" }, { key: "text|chat:b", value: "b" }] });
  await drafts.setOwner("files-importing");
  assert.equal((await drafts.load()).owner, "files-importing");
});

test("one draft the disk refuses keeps the others, an unreadable file is skipped and kept", async () => {
  const { drafts, userData } = await store();
  await drafts.write([{ key: "text|chat:a", value: "a" }]);
  const dir = path.join(userData, "composer-drafts");
  const [fileA] = await readdir(dir);
  await writeFile(path.join(dir, "broken.json"), "{not json");
  await drafts.write([{ key: "text|chat:a", remove: true }]);
  await mkdir(path.join(dir, fileA, "blocked"), { recursive: true });
  await assert.rejects(drafts.write([{ key: "text|chat:a", value: "refused" }, { key: "text|chat:b", value: "b" }]));
  assert.deepEqual((await drafts.load()).drafts, [{ key: "text|chat:b", value: "b" }]);
  assert.ok((await readdir(dir)).includes("broken.json"));
  for (const raw of [undefined, [null], [{ key: "", value: 1 }], [{ key: "x".repeat(1001), value: 1 }], [{ key: "k" }]]) {
    assert.throws(() => parseComposerDraftWrites(raw));
  }
  assert.throws(() => parseComposerDraftOwner("electron"));
  assert.deepEqual(["31.7.7", "45.7.0"].map(browserStoreIsPrimary), [true, false]);
});
