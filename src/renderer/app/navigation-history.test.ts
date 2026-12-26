import assert from "node:assert/strict";
import test from "node:test";

import { EMPTY_HISTORY, arriveAt, stepFrom, visitPlace, type AppPlace, type NavigationHistory } from "./navigation-history";

const chat = (conversationId: string): AppPlace => ({ kind: "chat", conversationId });
const settings: AppPlace = { kind: "settings", section: "general" };
const visited = (...places: AppPlace[]): NavigationHistory => places.reduce(visitPlace, EMPTY_HISTORY);
const all = (): boolean => true;

test("Back goes through the screens shown before; a screen opened after it drops what was ahead", () => {
  const history = visited(chat("a"), settings, settings, chat("b"));
  assert.equal(history.places.length, 3, "the screen on show opened again is no step");
  assert.equal(stepFrom(history, history.index, 1, all), undefined);

  const back = stepFrom(history, history.index, -1, all)!;
  const inSettings = arriveAt(history, back, settings);
  assert.equal(stepFrom(inSettings, inSettings.index, 1, all), 2);
  // Pressed again before the first one arrived.
  assert.equal(stepFrom(history, back, -1, all), 0);

  assert.deepEqual(visitPlace(inSettings, chat("c")).places, [chat("a"), settings, chat("c")]);
});

test("a deleted chat is passed by, and never leads to the screen already on show", () => {
  const history = visited(chat("a"), chat("gone"), chat("a"));
  const alive = (place: AppPlace): boolean => place.kind !== "chat" || place.conversationId !== "gone";
  assert.equal(stepFrom(history, 2, -1, alive), undefined);
  assert.equal(stepFrom(history, 2, -1, all), 1);
});

test("a chat that did not open is dropped, and one opened meanwhile is a new screen", () => {
  const history = visited(chat("a"), chat("broken"), chat("b"));
  assert.deepEqual(arriveAt(history, 1, chat("b")), { places: [chat("a"), chat("b")], index: 1 });
  assert.deepEqual(arriveAt(history, 1, chat("c")), { places: [chat("a"), chat("broken"), chat("b"), chat("c")], index: 3 });
  // New chat refused while a review runs stays in the history.
  const fromNewChat = visited({ kind: "new-chat" }, chat("b"));
  assert.equal(arriveAt(fromNewChat, 0, chat("b")), fromNewChat);
});
