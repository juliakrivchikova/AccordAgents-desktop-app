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
