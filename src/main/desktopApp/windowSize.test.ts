import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import Module from "node:module";
import test from "node:test";
import type { BrowserWindow, Rectangle } from "electron";

/** The User's screen: 1512 wide, its menu bar 33 high. */
const area = { x: 0, y: 33, width: 1512, height: 949 };
const display = { workArea: area, workAreaSize: area };
const screen = Object.assign(new EventEmitter(), {
  getPrimaryDisplay: () => display, getAllDisplays: () => [display], getDisplayMatching: () => display
});
const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = loader._load;
loader._load = (request, ...rest) => request === "electron" ? { screen } : load(request, ...rest);
const { followRoom, setWindowNeedsRoom } = require("./windowSize") as typeof import("./windowSize");

class FakeWindow extends EventEmitter {
  least: number[] = [];
  state: "normal" | "full screen" | "maximized" = "normal";
  constructor(public at: Rectangle) { super(); }
  getBounds = (): Rectangle => this.state === "normal" ? { ...this.at } : { ...area };
  getNormalBounds = (): Rectangle => ({ ...this.at });
  setBounds = (at: Rectangle): void => { this.at = at; };
  setMinimumSize = (...least: number[]): void => { this.least = least; };
  isFullScreen = (): boolean => this.state === "full screen";
  isMaximized = (): boolean => this.state === "maximized";
}

function opened(at: Partial<Rectangle>) {
  const window = new FakeWindow({ x: 0, y: 33, width: 756, height: 900, ...at });
  followRoom(window as unknown as BrowserWindow);
  const needsRoom = (needed: boolean) => setWindowNeedsRoom(window as unknown as BrowserWindow, needed);
  needsRoom(false);
  return { window, needsRoom };
}

test("with no panel the window gets as narrow as 480, with one it is at least 1080", () => {
  const { window, needsRoom } = opened({ width: 1300 });
  assert.deepEqual(window.least, [480, 420]);
  needsRoom(true);
  assert.deepEqual(window.least, [1080, 420]);
  assert.equal(window.at.width, 1300);
  needsRoom(false);
  assert.deepEqual(window.least, [480, 420]);
  assert.equal(window.at.width, 1300);
});

test("a panel opened in a narrow window widens it inside the screen, closed gives its place back", () => {
  const { window, needsRoom } = opened({ x: 756 });
  needsRoom(true);
  assert.deepEqual(window.at, { x: 432, y: 33, width: 1080, height: 900 });
  needsRoom(false);
  assert.deepEqual(window.at, { x: 756, y: 33, width: 756, height: 900 });
});

test("a window the User sized meanwhile keeps that size, one moved keeps its place", () => {
  const { window, needsRoom } = opened({});
  needsRoom(true);
  window.at.width = 1200;
  needsRoom(false);
  assert.equal(window.at.width, 1200);
  window.at.width = 600;
  needsRoom(true);
  window.at.x = 90;
  needsRoom(false);
  assert.deepEqual(window.at, { x: 90, y: 33, width: 600, height: 900 });
});

for (const [state, event] of [["full screen", "leave-full-screen"], ["maximized", "unmaximize"]] as const) {
  test(`what a panel asks for while the window is ${state} is done after it`, () => {
    const { window, needsRoom } = opened({ x: 756 });
    const leave = (): void => {
      window.state = "normal";
      window.emit(event);
    };
    window.state = state;
    needsRoom(true);
    assert.deepEqual([window.at.width, window.least[0]], [756, 756], "the system widens it past the screen's edge");
    leave();
    assert.deepEqual([window.at.x, window.at.width, window.least[0]], [432, 1080, 1080]);
    window.state = state;
    needsRoom(false);
    assert.equal(window.at.width, 1080);
    leave();
    assert.deepEqual([window.at.x, window.at.width], [756, 756]);
  });
}

test("a window that shares a full screen is not asked to be wider than its share", () => {
  const { window, needsRoom } = opened({ width: 1300 });
  window.state = "full screen";
  window.getBounds = () => ({ ...area, width: 756 });
  needsRoom(true);
  assert.deepEqual(window.least, [756, 420]);
});
