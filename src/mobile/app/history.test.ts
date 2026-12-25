import assert from "node:assert/strict";
import test from "node:test";
import { settled } from "../storage/memory.test-helpers";
import { createNav } from "./history";
import type { Place, Where } from "./places";

/** A tab that was loaded anew: the browser keeps its entries, and stands on the last one. */
const tabWith = (entries: Array<{ where: Where }>) => {
  const kept: unknown[] = [...entries];
  let at = kept.length - 1;
  let hear: (event: { state: unknown }) => void = () => undefined;
  const history = {
    get state() { return kept[at]; },
    pushState: (state: unknown) => { kept.splice(++at, kept.length, state); },
    replaceState: (state: unknown) => { kept[at] = state; },
    go: (by: number) => setImmediate(() => {
      at += by;
      hear({ state: kept[at] });
    })
  };
  const browser = { location: { href: "https://phone.test/" }, history, addEventListener: (_name: string, listener: typeof hear) => { hear = listener; } };
  return { browser: browser as unknown as Window, back: () => history.go(-1), standsAt: () => at };
};

const chats: Place = { kind: "chats" };
const chat = (chatId: string): Place => ({ kind: "chat", chatId });
const wayTo = (...places: Place[]): Array<{ where: Where }> => places.map((_, index) => ({ where: { places: places.slice(0, index + 1), layers: [] } }));

const RELOADS: Array<{ name: string; root: Place; left: Place[]; begins: Place[] }> = [
  { name: "a phone of all chats begins at the chats", root: chats, left: [chats, chat("a"), { kind: "document", chatId: "a", documentId: "d" }], begins: [chats] },
  { name: "a phone of one chat goes on where it stood", root: chat("a"), left: [chat("a"), { kind: "settings" }], begins: [chat("a"), { kind: "settings" }] },
  { name: "paired for another chat, it begins there", root: chat("b"), left: [chat("a"), { kind: "settings" }], begins: [chat("b")] }
];
for (const { name, root, left, begins } of RELOADS) {
  test(`loaded anew, ${name}`, async () => {
    const tab = tabWith(wayTo(...left));
    const nav = createNav(tab.browser, root, root.kind === "chat");
    assert.deepEqual(nav.where.get().places, begins);
    await settled();
    await settled();
    assert.equal(tab.standsAt(), begins.length - 1, "the browser has no entry of the way that is gone below it");
    nav.go({ kind: "search" });
    await settled();
    tab.back();
    await settled();
    await settled();
    assert.deepEqual(nav.where.get().places, begins);
  });
}
