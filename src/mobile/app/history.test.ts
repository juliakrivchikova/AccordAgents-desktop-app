import assert from "node:assert/strict";
import test from "node:test";
import { settled } from "../storage/memory.test-helpers";
import { createNav } from "./history";
import type { Place, Where } from "./places";
import { MACHINE_TAB } from "../worker/messages";

/** A tab that was loaded anew: the browser keeps its entries, and stands on the last one. */
const tabWith = (entries: Array<{ where: Where }>, query = "") => {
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
  const browser = { location: { href: `https://phone.test/${query}` }, history, addEventListener: (_name: string, listener: typeof hear) => { hear = listener; } };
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
    const nav = createNav(tab.browser, root, { goesOn: root.kind === "chat" });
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

const STARTS: Array<{ name: string; query: string; places: Place[]; opens?: string }> = [
  { name: "that a machine waits: its request, over New chat", query: `?tab=${MACHINE_TAB}`, places: [chats, { kind: "new-chat" }], opens: "machine-start:" },
  { name: "of a permission: whichever waits in its chat", query: "?open=a&asks=1", places: [chats, { kind: "chat", chatId: "a", messageId: undefined }], opens: "notified:" },
  { name: "of a question in a thread: that question, over the thread", query: "?open=a&message=m&thread=root&asks=1",
    places: [chats, { kind: "chat", chatId: "a", messageId: "root" }, { kind: "thread", chatId: "a", rootId: "root", messageId: "m" }], opens: "notified:choice:m" },
  { name: "of a reply: nothing over its chat", query: "?open=a&message=m", places: [chats, { kind: "chat", chatId: "a", messageId: "m" }] }
];
for (const { name, query, places, opens } of STARTS) {
  test(`a start from the notification ${name}`, () => {
    const nav = createNav(tabWith([], query).browser, chats, {});
    assert.deepEqual([nav.where.get().places, nav.where.get().layers], [places, opens ? [{ name: "requests", id: opens }] : []]);
  });
}

test("a way to the place she is at looks elsewhere in it, and puts nothing over it", () => {
  const browser = { location: { href: "https://phone.test/" }, history: { state: null, pushState: () => undefined, replaceState: () => undefined, go: () => undefined }, addEventListener: () => undefined };
  const nav = createNav(browser as unknown as Window, { kind: "chats" });
  nav.go({ kind: "chat", chatId: "c" });
  nav.go({ kind: "chat", chatId: "c", messageId: "m" });
  nav.go({ kind: "document", chatId: "c", documentId: "d" });
  nav.go({ kind: "document", chatId: "c", documentId: "d" });
  assert.deepEqual(nav.where.get().places, [{ kind: "chats" }, { kind: "chat", chatId: "c", messageId: "m" }, { kind: "document", chatId: "c", documentId: "d" }]);
});

test("a message she came for and has seen can be the goal of the same way again", () => {
  const browser = { location: { href: "https://phone.test/" }, history: { state: null, pushState: () => undefined, replaceState: () => undefined, go: () => undefined }, addEventListener: () => undefined };
  const nav = createNav(browser as unknown as Window, { kind: "chats" });
  const goals: unknown[] = [];
  nav.where.subscribe(() => { const place = nav.where.get().places.at(-1)!; goals.push("messageId" in place && place.messageId); });
  nav.go({ kind: "chat", chatId: "c", messageId: "m" });
  nav.show({ name: "picture" });
  nav.landed();
  assert.deepEqual([nav.where.get().places.length, nav.where.get().layers.length], [2, 1], "she stays where she is");
  nav.go({ kind: "chat", chatId: "c", messageId: "m" });
  assert.deepEqual(goals, ["m", "m", undefined, "m"]);
});

test("she writes at once in a chat she comes to, and not when she comes back to it", async () => {
  const history = { state: undefined as unknown, replaceState: (state: unknown) => { history.state = state; }, pushState: (state: unknown) => { history.state = state; } };
  const browser = { location: { href: "https://phone.test/" }, history, addEventListener: () => undefined } as unknown as Window;
  const nav = createNav(browser, { kind: "chats" });
  nav.open([{ kind: "chat", chatId: "c", compose: true }]);
  await Promise.resolve();
  const compose = (where: unknown): unknown => (where as ReturnType<typeof nav.where.get>).places.map((place) => place.kind === "chat" && place.compose);
  assert.deepEqual([compose(nav.where.get()), compose((history.state as { where: unknown }).where)], [[false, true], [false, undefined]]);
  // A reload.
  assert.deepEqual(compose(createNav(browser, { kind: "chats" }).where.get()), [false, undefined]);
});
