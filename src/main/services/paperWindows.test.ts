import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";

import type { PaperTab, PaperViewRequest } from "../../shared/types";
import { PaperTabs } from "./paperTabs";
import { PaperViews } from "./paperViews";

const tab = (artifactId: string): PaperTab => ({ conversationId: "chat", artifactId, name: artifactId.toUpperCase() });

test("a paper stands in one window; taken out of it, its neighbour is shown, and it goes back to its place", () => {
  const tabs = new PaperTabs();
  const ids = (window: number) => tabs.window(window)?.tabs.map(({ artifactId }) => artifactId).join("");
  tabs.add(1);
  for (const paper of ["a", "b", "c"]) tabs.put(1, tab(paper));
  tabs.put(1, tab("d"), 1);
  assert.deepEqual([ids(1), tabs.window(1)?.active], ["adbc", "d"]);

  const { seat } = tabs.take("d")!;
  assert.deepEqual([ids(1), tabs.window(1)?.active, seat], ["abc", "b", { window: 1, index: 1 }]);
  tabs.add(2);
  tabs.put(2, tab("d"));
  tabs.put(1, tab("d"), seat.index);
  assert.deepEqual([ids(1), ids(2), tabs.window(2)?.active], ["adbc", "", undefined]);

  tabs.order("a", 2);
  assert.equal(ids(1), "dbac");
  tabs.order("c", 0);
  assert.equal(ids(1), "cdba");
  tabs.select("a");
  tabs.take("a");
  assert.equal(tabs.window(1)?.active, "b", "the last one has only the one before it");

  tabs.update("b", { focus: { seq: 1, place: { version: 1 } } });
  assert.deepEqual(tabs.take("b")?.tab, tab("b"), "a link that was followed is not followed again in another window");
});

test("the server hears of the computer, not of its windows, and not that a tab moved between two", async () => {
  const told: string[] = [];
  const views = new PaperViews(async ({ view }) => void told.push(view), 20);
  const say = (window: number, view: PaperViewRequest["view"]) => views.say(window, { conversationId: "chat", artifactId: "a", view });
  await say(1, "reading");
  await say(2, "editing");
  await say(1, "reading");
  await say(2, "closed");
  assert.deepEqual(told.splice(0), ["reading", "editing", "editing", "reading"]);
  await say(1, "closed");
  await say(2, "reading");
  await wait(60);
  assert.deepEqual(told.splice(0), ["reading"]);
  views.forget(2);
  await say(1, "closed");
  await wait(60);
  assert.deepEqual(told, ["closed"]);
});
