import assert from "node:assert/strict";
import test from "node:test";
import type { BrowserWindow } from "electron";
import { bringWindowForward, showNewWindow, showOnCreate, showWindow } from "./backgroundTestCopy";

function fakeWindow(visible: boolean): { window: BrowserWindow; calls: string[] } {
  const calls: string[] = [];
  const window = {
    isDestroyed: () => false,
    isVisible: () => visible,
    show: () => { calls.push("show"); },
    showInactive: () => { calls.push("showInactive"); },
    focus: () => { calls.push("focus"); },
    blur: () => { calls.push("blur"); },
    setOpacity: (opacity: number) => { calls.push(`opacity ${opacity}`); },
    setIgnoreMouseEvents: (ignore: boolean) => { calls.push(`ignoreMouse ${ignore}`); }
  } as unknown as BrowserWindow;
  return { window, calls };
}

function withFlag(value: string | undefined, run: () => void): void {
  const before = process.env.ACCORDAGENTS_QA_BACKGROUND;
  if (value === undefined) delete process.env.ACCORDAGENTS_QA_BACKGROUND;
  else process.env.ACCORDAGENTS_QA_BACKGROUND = value;
  try { run(); } finally {
    if (before === undefined) delete process.env.ACCORDAGENTS_QA_BACKGROUND;
    else process.env.ACCORDAGENTS_QA_BACKGROUND = before;
  }
}

test("the user's own app shows and focuses its windows as before", () => {
  withFlag(undefined, () => {
    assert.equal(showOnCreate(), true);
    const created = fakeWindow(true);
    showNewWindow(created.window);
    assert.deepEqual(created.calls, []);
    const hidden = fakeWindow(false);
    showWindow(hidden.window);
    assert.deepEqual(hidden.calls, ["show"]);
    const forward = fakeWindow(true);
    bringWindowForward(forward.window);
    assert.deepEqual(forward.calls, ["show", "focus"]);
  });
});

test("a background test copy shows its windows invisible and behind the others, never focused", () => {
  withFlag("1", () => {
    assert.equal(showOnCreate(), false);
    const created = fakeWindow(false);
    showNewWindow(created.window);
    assert.deepEqual(created.calls, ["opacity 0", "ignoreMouse true", "showInactive", "blur"]);
    const hidden = fakeWindow(false);
    showWindow(hidden.window);
    assert.deepEqual(hidden.calls, ["opacity 0", "ignoreMouse true", "showInactive", "blur"]);
    const forward = fakeWindow(true);
    bringWindowForward(forward.window, { stealFocus: true });
    assert.deepEqual(forward.calls, ["opacity 0", "ignoreMouse true", "blur"]);
  });
});

test("only the exact value 1 makes a background copy", () => {
  withFlag("0", () => assert.equal(showOnCreate(), true));
  withFlag("", () => assert.equal(showOnCreate(), true));
});
