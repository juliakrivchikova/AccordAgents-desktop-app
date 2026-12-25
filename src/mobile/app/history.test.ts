import assert from "node:assert/strict";
import test from "node:test";
import { createNav } from "./history";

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
