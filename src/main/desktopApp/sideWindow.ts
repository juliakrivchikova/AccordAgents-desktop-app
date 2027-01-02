import path from "node:path";
import { BrowserWindow } from "electron";

import { MAIN_DIRECTORY } from "../mainDirectory";
import { CRASH_REPORTS_ACTIVE_ARG, crashReportingActive } from "../services/crashReporting";
import { showNewWindow, showOnCreate } from "../services/backgroundTestCopy";
import type { DesktopApp } from "./desktopApp";
import { openExternalUrl, tellFullScreen } from "./windows";
import { followScreens, sizeOnScreen } from "./windowSize";

interface SideWindowOptions {
  title: string;
  size: Parameters<typeof sizeOnScreen>[0];
  /** Where on the screen; none, in its middle. */
  at?: { x: number; y: number };
  /** Names the page, and where it opens. */
  hash: string;
  /** It leaves the keys where they are. */
  isQuiet?: boolean;
}

/** A window of its own on the app's page, beside the app's window: the task board, and papers. */
export function openSideWindow(desktopApp: DesktopApp, { title, size, at, hash, isQuiet = false }: SideWindowOptions): BrowserWindow {
  const window = new BrowserWindow({
    ...sizeOnScreen(size),
    ...(at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}),
    title,
    show: showOnCreate() && !isQuiet,
    backgroundColor: desktopApp.windowBackgroundColor ?? "#f7f7f8",
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 16 } } : {}),
    webPreferences: {
      preload: path.join(MAIN_DIRECTORY, "../preload/index.js"),
      additionalArguments: crashReportingActive() ? [CRASH_REPORTS_ACTIVE_ARG] : [],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  showNewWindow(window);
  if (isQuiet && showOnCreate()) window.showInactive();
  followScreens(window, size);
  tellFullScreen(window);
  // Its own page only: a link out goes to the browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void openExternalUrl(url).catch(() => undefined);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  // Its own name in the Window menu, not the page's (the app's name, as on the main window).
  window.on("page-title-updated", (event) => event.preventDefault());
  loadSidePage(window, hash);
  return window;
}

export function loadSidePage(window: BrowserWindow, hash: string): void {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) void window.loadURL(`${devServerUrl}#${hash}`);
  else void window.loadFile(path.join(MAIN_DIRECTORY, "../../renderer/index.html"), { hash });
}
