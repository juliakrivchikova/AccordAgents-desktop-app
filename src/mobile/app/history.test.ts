import assert from "node:assert/strict";
import test from "node:test";
import { createNav } from "./history";

test("a way to the place she is at looks elsewhere in it, and puts nothing over it", () => {
  const browser = { location: { href: "https://phone.test/" }, history: { state: null, pushState: () => undefined, replaceState: () => undefined, go: () => undefined }, addEventListener: () => undefined };
  const nav = createNav(browser as unknown as Window, { kind: "chats" });
  nav.go({ kind: "chat", chatId: "c" });
  nav.go({ kind: "chat", chatId: "c", messageId: "m" });
  nav.go({ kind: "document", chatId: "c", documentId: "d" });
  nav.go({ kind: "document", chatId: "c", documentId: "d" });
  assert.deepEqual(nav.where.get().places, [{ kind: "chats" }, { kind: "chat", chatId: "c", messageId: "m" }, { kind: "document", chatId: "c", documentId: "d" }]);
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
