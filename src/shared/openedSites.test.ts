import assert from "node:assert/strict";
import test from "node:test";
import { chatOpenedSitesOf, withOpenedSite } from "./openedSites";
import type { ChatMessage, ChatOpenedSite } from "./types";

test("a site has one card, at its first place and for the page opened last; another browser's is its own", () => {
  const opened: ChatOpenedSite[] = [
    { url: "https://example.com/", via: "pane" },
    { url: "http://localhost:3000/", via: "pane" },
    { url: "https://www.example.com/pricing", via: "pane" },
    { url: "https://example.com/", via: "chrome" },
    { url: "file:///a.html", via: "pane" },
    { url: "file:///b.html", via: "pane" }
  ];
  assert.deepEqual(opened.reduce(withOpenedSite, [] as ChatOpenedSite[]), [opened[2], opened[1], opened[3], opened[4], opened[5]]);
});

test("only pages are read back from a stored reply", () => {
  const good = { url: "https://example.com/", via: "chrome" };
  const stored = [good, { url: "javascript:alert(1)", via: "pane" }, { url: "https://a.b/", via: "toString" }, { url: 1, via: "pane" }, null, "x"];
  const message = (openedSites: unknown) => ({ metadata: { openedSites } }) as unknown as ChatMessage;
  assert.deepEqual(chatOpenedSitesOf(message(stored)), [good]);
  assert.deepEqual(chatOpenedSitesOf(message("x")), []);
  assert.deepEqual(chatOpenedSitesOf({}), []);
});
