import assert from "node:assert/strict";
import { homedir } from "node:os";
import test from "node:test";
import { readBrowserCommand, readConversationId, readPreferencesUpdate, readServerCommand, readSlot, readViewport } from "./browserRequests";

test("the window's requests are read field by field, and nothing else of them", () => {
  assert.deepEqual(readBrowserCommand({ type: "open", address: "example.com", extra: 1 }), { type: "open", address: "example.com", reuseTab: false, machineId: undefined });
  assert.deepEqual(readBrowserCommand({ type: "viewport", viewport: { width: 375.4, height: 812, mobile: "yes" } }), { type: "viewport", viewport: { width: 375, height: 812, mobile: false } });
  assert.deepEqual(readBrowserCommand({ type: "viewport" }), { type: "viewport", viewport: undefined });
  assert.deepEqual(readServerCommand({ type: "start", name: "web", command: "npm run dev", root: "/etc" }), { type: "start", name: "web", command: "npm run dev" });
  assert.deepEqual(readBrowserCommand({ type: "new-tab", url: " ~/a.html " }), { type: "new-tab", url: `${homedir()}/a.html` });
  assert.deepEqual(readPreferencesUpdate({ allowedSites: ["evil.dev"], membersMayUse: false }), { membersMayUse: false });
  assert.equal(readSlot(null), undefined);
});

test("a malformed request is refused before anything acts on it", () => {
  const refused: Array<[string, () => unknown]> = [
    ["no request", () => readBrowserCommand(undefined)],
    ["unknown command", () => readBrowserCommand({ type: "run" })],
    ["a tab without an id", () => readBrowserCommand({ type: "close-tab" })],
    ["another scheme", () => readBrowserCommand({ type: "color-scheme", colorScheme: "sepia" })],
    ["no size", () => readViewport({ width: 0, height: 10 })],
    ["more than Chromium draws", () => readViewport({ width: 10_000_001, height: 10 })],
    ["not a number", () => readViewport({ width: Number.NaN, height: 10 })],
    ["a path for a chat", () => readConversationId("../../x")],
    ["unknown server command", () => readServerCommand({ type: "restart", name: "web" })],
    ["a start of a command nobody saw", () => readServerCommand({ type: "start", name: "web" })],
    ["a word for a flag", () => readPreferencesUpdate({ keepCookies: "false" })],
    ["another link target", () => readPreferencesUpdate({ linkTarget: "window" })],
    ["a slot of no number", () => readSlot({ conversationId: "a", x: 0, y: 0, width: Infinity, height: 1, covered: false })]
  ];
  for (const [what, read] of refused) assert.throws(read, Error, what);
});
