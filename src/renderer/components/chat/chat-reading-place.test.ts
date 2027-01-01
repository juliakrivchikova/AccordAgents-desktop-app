import assert from "node:assert/strict";
import test from "node:test";

import { panelReturnOf } from "./chat-panel-back";
import { chatLeft, chatShown, goBackToReadingPlace, leaveByLink, readingPlaceToOpenAt, type ReadingPlace } from "./chat-reading-place";

const PLACE: ReadingPlace = { rows: [{ id: "row", offset: 40 }], rowSizes: new Map(), messageId: "m-1", panel: { top: 120 } };

/** From one chat to another, as the view does it: the one leaving says its place, then the next one is shown. */
const goTo = (from: string, to: string): void => {
  chatLeft(from, PLACE);
  chatShown(to);
};

test("a chat left by a link opens at its place with the window's Back, once; left or opened in any other way, at its end", () => {
  chatShown("a");
  goTo("a", "b");
  assert.equal(goBackToReadingPlace("a"), undefined, "left from the sidebar");

  goTo("b", "a");
  leaveByLink("b");
  goTo("a", "b");
  assert.equal(readingPlaceToOpenAt("a"), undefined, "opened from the sidebar");
  // Another chat on the way: Back twice.
  goTo("b", "c");
  goTo("c", "b");
  assert.equal(goBackToReadingPlace("a"), "m-1", "the message whose page it opens with");
  assert.equal(readingPlaceToOpenAt("a"), PLACE);
  assert.equal(panelReturnOf("a")?.scroll?.top, 120, "its side panel too");
  goTo("b", "a");
  assert.equal(goBackToReadingPlace("a"), undefined, "used once");
});

test("a link that did not lead away keeps no place: the chat was left in another way later", () => {
  chatShown("a");
  leaveByLink("gone");
  goTo("a", "b");
  assert.equal(goBackToReadingPlace("a"), undefined);
});
