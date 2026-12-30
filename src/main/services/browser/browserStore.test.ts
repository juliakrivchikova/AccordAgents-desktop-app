import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { DEFAULT_BROWSER_PREFERENCES } from "../../../shared/browser";
import { BrowserStore } from "./browserStore";

function folder(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "browser-store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("settings and tabs come back after a restart, and a forgotten chat leaves nothing", async (t) => {
  const dir = folder(t);
  const store = new BrowserStore(dir, () => undefined);
  store.preferences = { ...store.preferences, linkTarget: "pane", allowedSites: ["linear.app"] };
  store.chats.set("a", { tabs: [{ id: "1", url: "https://example.com/", title: "Example" }], activeTabId: "1" });
  store.chats.set("b", { tabs: [{ id: "2", url: "", title: "" }], machineTabs: [{ id: "3", url: "", title: "", machineId: "vm", at: 0, openedAt: 5, membersPage: true }] });
  store.shows.set("a", "1").set("b", undefined);
  store.save();
  await store.savePicture("a", "https://example.com/", Buffer.from("jpeg"));
  await store.savePicture("a", "https://example.com/watch?v=1", Buffer.from("video"));
  store.flush();

  const next = new BrowserStore(dir, () => undefined);
  assert.deepEqual(next.preferences, store.preferences);
  assert.deepEqual([...next.chats], [...store.chats]);
  assert.equal(await next.readPicture("a", "https://example.com/"), `data:image/jpeg;base64,${Buffer.from("jpeg").toString("base64")}`);
  for (const other of ["https://example.com/watch?v=2", "https://example.com/#/settings"]) assert.equal(await next.readPicture("a", other), undefined, `${other} is another page`);
  assert.equal(await next.readPicture("b", "https://example.com/"), undefined);
  await next.forgetChat("a");
  next.flush();
  assert.equal(await next.readPicture("a", "https://example.com/"), undefined);
  const last = new BrowserStore(dir, () => undefined);
  assert.deepEqual([[...last.chats.keys()], [...next.shows], [...last.shows]], [["b"], [["b", undefined]], [["b", undefined]]]);
});

test("a damaged file is told of and starts the browser anew; damaged parts of a good one are left out", (t) => {
  const dir = folder(t);
  const file = path.join(dir, "browser.json");
  writeFileSync(file, "{");
  const said: string[] = [];
  assert.deepEqual(new BrowserStore(dir, (event) => said.push(event)).preferences, DEFAULT_BROWSER_PREFERENCES);
  assert.deepEqual(said, ["browser.state-not-read"]);
  writeFileSync(file, JSON.stringify({
    preferences: { linkTarget: "window", keepCookies: "no", membersMayUse: false, allowedSites: ["https://www.A.dev/", "a.dev", "~/a", 1] },
    chats: { good: { tabs: [{ id: "1", url: "https://a.dev/" }, { id: "2", url: "javascript:alert(1)", title: "x" }, null] }, bad: { tabs: "x" }, empty: { tabs: [] } }
  }));
  const store = new BrowserStore(dir, () => undefined);
  assert.deepEqual(store.preferences, { ...DEFAULT_BROWSER_PREFERENCES, membersMayUse: false, allowedSites: ["a.dev"] });
  assert.deepEqual([...store.chats], [["good", { tabs: [{ id: "1", url: "https://a.dev/", title: "" }] }]]);
});
