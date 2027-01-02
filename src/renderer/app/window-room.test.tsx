import assert from "node:assert/strict";
import test from "node:test";
import { useLayoutEffect } from "react";
import { act, create } from "react-test-renderer";

import { setWindowRoomFullScreen, useWindowRoom } from "./window-room";

const asked: boolean[] = [];
/** What the chat's panels measure as they open. */
const measured: string[] = [];
window.consensus = { setWindowNeedsRoom: (needed: boolean) => { asked.push(needed); } } as unknown as typeof window.consensus;
Object.defineProperty(window.screen, "availWidth", { value: 1512 });

/** The window as wide as this on the screen, at the View menu's zoom. */
function sized(width: number, zoom = 1.25): void {
  window.outerWidth = width;
  window.innerWidth = width / zoom;
  window.dispatchEvent(new Event("resize"));
}

const Chat = ({ panel }: { panel: boolean }): null => {
  useLayoutEffect(() => { if (panel) measured.push(document.documentElement.style.width); }, [panel]);
  useWindowRoom(panel);
  return null;
};

test("a chat is laid out at once for the width its panel gets, and for its own after", async () => {
  const laidOutFor = (): string => document.documentElement.style.width;
  sized(600);
  let view!: ReturnType<typeof create>;
  const show = (id: string, panel: boolean): Promise<void> => act(async () => {
    if (view) view.update(<Chat key={id} panel={panel} />);
    else view = create(<Chat key={id} panel={panel} />);
  });
  await show("one", false);
  await show("one", true);
  assert.deepEqual([asked, measured], [[false, true], ["864px"]]);
  sized(1080);
  assert.equal(laidOutFor(), "", "the window is that wide now");

  await show("two", true);
  assert.deepEqual(asked, [false, true], "from one panel to another the window keeps its width");

  await show("two", false);
  assert.deepEqual([asked, laidOutFor()], [[false, true, false], "480px"]);
  sized(600);

  await show("two", true);
  sized(1080);
  sized(1300);
  await show("two", false);
  assert.equal(laidOutFor(), "", "the width the User gave it meanwhile stays");

  setWindowRoomFullScreen(true);
  sized(756);
  await show("three", true);
  assert.equal(laidOutFor(), "", "sharing a full screen the window cannot grow, and nothing is cut off");
});
