import assert from "node:assert/strict";
import test from "node:test";
import type { TimelineEvent } from "../protocol/timeline";
import type { Card } from "../protocol/cards";
import { withEarlier, withMessage, withNewest, type ChatPage } from "./page";

const events = (...ids: string[]): TimelineEvent[] => ids.map((id) => ({ id, role: "you", content: id, status: "done", createdAt: `2026-12-25T10:0${id}:00.000Z` }));
const held: ChatPage = { conversationId: "c", events: events("1", "2", "3", "4"), cards: [], before: "1", askedAt: "2026-12-25T11:00:00.000Z" };
const LATER = "2026-12-25T11:01:00.000Z";
const shown = (page: ChatPage) => [page.events.map((event) => event.id).join(""), page.before];

const CASES = [
  { name: "joins what is held, whose earlier part stays", answer: { events: events("3", "5"), before: "3" }, askedAt: LATER, expected: ["1235", "1"] },
  { name: "after a hole the earlier part goes", answer: { events: events("7", "8"), before: "7" }, askedAt: LATER, expected: ["78", "7"] },
  { name: "a note removed since leaves the earlier part", answer: { events: events("4"), removedNoteIds: ["2"], before: "4" }, askedAt: LATER, expected: ["134", "1"] },
  { name: "the first held note removed, earlier messages are asked for with the next one", answer: { events: events("4"), removedNoteIds: ["1"], before: "4" }, askedAt: LATER, expected: ["234", "2"] },
  { name: "an answer that reaches the chat's first message is the whole of it", answer: { events: events("2", "3", "4") }, askedAt: LATER, expected: ["234", undefined] },
  { name: "overtaken by a later one it changes nothing", answer: { events: events("3"), before: "3" }, askedAt: "2026-12-25T10:59:00.000Z", expected: ["1234", "1"] }
];
for (const { name, answer, askedAt, expected } of CASES) test(name, () => assert.deepEqual(shown(withNewest(held, "c", answer, askedAt)), expected));

test("used cards stay with the messages the newest page does not reach, also past a hole", () => {
  const card = (id: string, sourceMessageId: string, more: Partial<Card> = {}): Card => ({ id, sourceMessageId, kind: "choice", conversationId: "c", title: "", summary: "", options: [], allowsCustomAnswer: true, allowsCancel: true, status: "answered", createdAt: "", ...more });
  const cards = [card("above", "2"), card("was open", "2", { status: "pending" }), card("being applied", "2", { waiting: true }), card("named", "2"), card("here", "4")];
  const next = withNewest({ ...held, cards }, "c", { events: events("3", "4"), before: "3", cards: [card("named", "2"), card("new", "4", { status: "pending" })] }, LATER);
  assert.deepEqual(next.cards.map((item) => item.id), ["above", "named", "new"]);
  const past = withNewest({ ...held, cards }, "c", { events: events("7"), before: "7", cards: [] }, LATER);
  assert.deepEqual([past.cards.map((item) => item.id), withEarlier(past, { events: events("2", "3") }, "7").cards], [["above", "named", "here"], past.cards]);
  assert.deepEqual(withNewest({ ...held, cards }, "c", { events: events("7"), cards: [] }, LATER).cards, [], "the whole chat has those messages no more");
});

test("earlier messages join only the page they were asked for", () => {
  assert.deepEqual(shown(withEarlier(held, { events: events("0") }, "1")), ["01234", undefined]);
  assert.equal(withEarlier(held, { events: events("0") }, "7"), held);
});

test("a message that did not change stays the same object", () => {
  const next = withNewest(held, "c", { events: events("3", "4", "5"), before: "3" }, LATER);
  assert.equal(next.events[2], held.events[2]);
});

test("a stopped answer the server removed takes the way to earlier messages along to the next one", () => {
  assert.deepEqual(shown(withMessage(held, "1", undefined)), ["234", "2"]);
});
