import { app, type BrowserWindow } from "electron";

/**
 * A test copy of the app started with ACCORDAGENTS_QA_BACKGROUND=1 never takes
 * the focus: on macOS it runs with no Dock icon and may not become the active
 * app (launcher.ts), and its windows open behind every other window. Members'
 * QA copies, started while the User worked, took her keyboard and clicks as
 * they opened, and their windows look like hers (2026-12-03); its windows are
 * also invisible (see showBehind). An app started
 * from the active app may take the focus even with its window shown inactive,
 * so the activation policy is what keeps it out. The page still paints and
 * answers CDP behind the others when the copy runs with the backgrounding
 * flags of docs/inspecting-the-desktop-app.md.
 */
export function backgroundTestCopy(): boolean {
  return process.env.ACCORDAGENTS_QA_BACKGROUND === "1";
}

/** For a new window's `show` option: at once, except in a background copy,
 *  where showNewWindow shows it behind the others. */
export function showOnCreate(): boolean {
  return !backgroundTestCopy();
}

/** Call right after making a window with `show: showOnCreate()`. */
export function showNewWindow(window: BrowserWindow): void {
  if (backgroundTestCopy()) showBehind(window);
}

/** Shows a window that is not on screen, without focusing it (a background
 *  copy: behind the others). */
export function showWindow(window: BrowserWindow): void {
  if (backgroundTestCopy()) showBehind(window);
  else window.show();
}

/** Shows a window and brings it forward with the focus, taking it from other
 *  apps too when stealFocus is set; in a background copy, shows it behind the
 *  others without activating the app. */
export function bringWindowForward(window: BrowserWindow, options: { stealFocus?: boolean } = {}): void {
  if (backgroundTestCopy()) {
    showBehind(window);
    return;
  }
  window.show();
  if (options.stealFocus && process.platform === "darwin") app.focus({ steal: true });
  window.focus();
}

function showBehind(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  // Behind her windows it still showed wherever they did not cover the screen
  // and drew her eye (the User, 2026-12-07): a test copy's window is fully
  // transparent and lets clicks through to what is under it. The page paints
  // as before, so CDP screenshots, clicks and typing are unaffected. Set before
  // showing, so it never flashes.
  window.setOpacity(0);
  window.setIgnoreMouseEvents(true);
  // showInactive orders the window in without activating the app; blur() then
  // puts it behind every other window (on macOS Electron orders it back).
  if (!window.isVisible()) window.showInactive();
  window.blur();
}

/** How much of a window shows; a background copy's never does. */
export function fadeWindow(window: BrowserWindow, opacity: number): void {
  if (!backgroundTestCopy() && window.getOpacity() !== opacity) window.setOpacity(opacity);
}
