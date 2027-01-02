import { screen, type BrowserWindow, type Rectangle } from "electron";
import { ROOMY_WINDOW_WIDTH } from "../../shared/windowRoom";

type WindowSize = Record<"width" | "height" | "minWidth" | "minHeight", number>;

/** The app's own window as it opens. It gets as narrow and as low as a chat
 *  can still be read, so that it stands beside a paper (the User, 2027-01-02). */
export const MAIN_WINDOW_SIZE: WindowSize = { width: 1080, height: 720, minWidth: 480, minHeight: 420 };

/** A window's size where the screen has room for it, and its least size where
 *  the smallest one has: at 150% a 1080p screen leaves 1280x672 above the
 *  Windows taskbar, and a taller window would keep its composer under it. */
export function sizeOnScreen(size: WindowSize): WindowSize {
  const room = screen.getPrimaryDisplay().workAreaSize;
  const rooms = screen.getAllDisplays().map((display) => display.workAreaSize);
  return {
    width: Math.min(size.width, room.width),
    height: Math.min(size.height, room.height),
    minWidth: Math.min(size.minWidth, ...rooms.map(({ width }) => width)),
    minHeight: Math.min(size.minHeight, ...rooms.map(({ height }) => height))
  };
}

/** Its least size again as screens come and go: a laptop taken off a large one. */
export function followScreens(window: BrowserWindow, size: WindowSize): void {
  onScreensChanged(window, () => {
    const { minWidth, minHeight } = sizeOnScreen(size);
    window.setMinimumSize(minWidth, minHeight);
  });
}

function onScreensChanged(window: BrowserWindow, fit: () => void): void {
  screen.on("display-added", fit).on("display-removed", fit).on("display-metrics-changed", fit);
  window.once("closed", () => {
    screen.off("display-added", fit).off("display-removed", fit).off("display-metrics-changed", fit);
  });
}

/** What opening a panel made of the window: where it was, and where it put it. */
interface GrownWindow {
  from: Rectangle;
  to: Rectangle;
}

/** The window made wider where it stands, moved left as far as its screen's right edge asks. */
function widened(at: Rectangle, width: number, area: Rectangle): Rectangle {
  return { ...at, width, x: Math.max(area.x, Math.min(at.x, area.x + area.width - width)) };
}

/** The window at the width it had before it grew; none once the User gave it
 *  another one. Moved meanwhile, it stays where it was put. */
function narrowedBack(at: Rectangle, { from, to }: GrownWindow): Rectangle | undefined {
  if (at.width !== to.width) return undefined;
  return { ...at, width: from.width, x: at.x === to.x ? from.x : at.x };
}

const rooms = new WeakMap<BrowserWindow, (needed: boolean) => void>();

/** The app's window as its page opens and closes what needs room beside the
 *  chat (window-room.ts in the renderer). */
export const setWindowNeedsRoom = (window: BrowserWindow, needed: boolean): void => rooms.get(window)?.(needed);

/** Makes the window as wide as what it shows needs, and narrow again after. */
export function followRoom(window: BrowserWindow): void {
  let needed = false;
  let grown: GrownWindow | undefined;
  const fit = (): void => {
    const at = window.getBounds();
    const { minWidth, minHeight } = sizeOnScreen({ ...MAIN_WINDOW_SIZE, ...(needed ? { minWidth: ROOMY_WINDOW_WIDTH } : {}) });
    if (window.isFullScreen() || window.isMaximized()) {
      // No wider than its share of a full screen, and than it was before: the
      // system would widen it on the way back itself, past the screen's edge.
      window.setMinimumSize(Math.min(minWidth, at.width, window.getNormalBounds().width), minHeight);
      return;
    }
    window.setMinimumSize(minWidth, minHeight);
    if (needed) {
      if (at.width >= minWidth) return;
      window.setBounds(widened(at, minWidth, screen.getDisplayMatching(at).workArea));
      grown = { from: at, to: window.getBounds() };
    } else if (grown) {
      const back = narrowedBack(at, grown);
      grown = undefined;
      if (back) window.setBounds(back);
    }
  };
  rooms.set(window, (next) => {
    needed = next;
    fit();
  });
  window.on("leave-full-screen", fit);
  window.on("unmaximize", fit);
  onScreensChanged(window, fit);
}
