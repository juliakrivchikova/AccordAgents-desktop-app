import { BaseWindow, type BrowserWindow, type Rectangle, type WebContents } from "electron";

const SUGGESTIONS_CHANNEL = "browser-page:suggestions";

/** Electron takes a corner beyond the page's edge for one at the edge. */
const within = (part: number): number => Math.min(1, Math.max(0, part));

interface ShownPage {
  window: BrowserWindow;
  /** Where in the window. */
  area: Rectangle;
  /** Of how much its size it is drawn. */
  scale: number;
}

/**
 * Electron puts the suggestions of a text field (a datalist) as if its page
 * began at the corner of its window and was drawn in full size
 * (ShowAutofillPopup in its electron_autofill_driver.cc), so those of a page in
 * the panel came up far from the field, over the chat. While such a field has
 * the keyboard, the page belongs to an unseen window which lets every click
 * through and lies so that they come up under the field: right over the page,
 * or, over one drawn smaller, with the field's place in both at one point. A
 * field in a frame of such a page is taken for one of the page itself.
 *
 * A page off the screen, or in a window the User does not work in now, shows
 * no suggestions: it belongs to no window, and nothing comes up over her work
 * while a member fills in a form.
 */
export class SuggestionsPlace {
  /** The field that has the keyboard: its frame, and its lower left corner in parts of what the frame shows. */
  private field?: { frame: string; x: number; y: number };
  /** The page fills the screen, and leaves it through the window it belongs to. */
  private fullScreen = false;
  /** The unseen window. */
  private place?: BaseWindow;
  /** Unseen windows with a system dialog on them (macOS), such as a page's file chooser: it would go with its window. */
  private readonly withDialog = new Set<BaseWindow>();
  /** The window that shows the field: moved, or left for another, it has the suggestions follow. */
  private followed?: BrowserWindow;

  constructor(private readonly contents: WebContents, private readonly shown: () => ShownPage | undefined, appWindow: () => BrowserWindow | undefined) {
    contents.ipc.on(SUGGESTIONS_CHANNEL, ({ processId, frameId }, x?: number, y?: number) => {
      const frame = `${processId}:${frameId}`;
      if (Number.isFinite(x) && Number.isFinite(y)) this.field = { frame, x: within(x!), y: within(y!) };
      // One that lost the keyboard may say so after another got it.
      else if (this.field?.frame === frame) this.field = undefined;
      this.update();
    });
    contents.on("did-navigate", () => {
      this.field = undefined;
      this.update();
    });
    for (const [event, fullScreen] of [["enter-html-full-screen", true], ["leave-html-full-screen", false]] as const) {
      contents.on(event as "did-navigate", () => {
        this.fullScreen = fullScreen;
        this.update();
      });
    }
    // A page's alert is always the app window's: gone with the unseen one, it
    // would leave the page waiting for good, and without a window it stops the
    // whole app. Electron's own listener, the next one, takes the window at once.
    contents.prependListener("-run-dialog" as "did-navigate", () => {
      this.belongTo(appWindow());
      queueMicrotask(this.update);
    });
  }

  /** The page was put elsewhere or taken off its window, or a field got or lost the keyboard. */
  readonly update = (): void => {
    const { place } = this;
    const field = this.fullScreen ? undefined : this.field;
    const page = this.shown();
    this.follow(field && page?.window);
    if (page && field && page.window.isFocused()) this.lay(page, field);
    else this.place = undefined;
    this.belongTo(this.place ?? (field ? undefined : page?.window));
    if (place && place !== this.place && !this.withDialog.has(place) && !place.isDestroyed()) place.destroy();
  };

  private follow(window: BrowserWindow | undefined): void {
    if (window === this.followed) return;
    for (const event of ["move", "focus", "blur"] as const) {
      // On macOS the unseen window moves with its parent by itself.
      if (this.followed && !this.followed.isDestroyed()) this.followed.off(event as "move", this.update);
      window?.on(event as "move", this.update);
    }
    this.followed = window;
  }

  private lay({ window, area, scale }: ShownPage, field: { x: number; y: number }): void {
    const { x, y } = window.getContentBounds();
    const width = Math.round(area.width / scale);
    const height = Math.round(area.height / scale);
    const bounds = {
      x: Math.round(x + area.x + field.x * (area.width - width)), y: Math.round(y + area.y + field.y * (area.height - height)), width, height
    };
    if (this.place) return this.place.setBounds(bounds);
    const place = this.place = new BaseWindow({
      ...bounds, parent: window, show: false, title: "", frame: false, transparent: true, hasShadow: false,
      focusable: false, skipTaskbar: true, resizable: false, fullscreenable: false, enableLargerThanScreen: true
    });
    place.excludedFromShownWindowsMenu = true;
    place.on("sheet-begin", () => this.withDialog.add(place));
    place.on("sheet-end", () => {
      this.withDialog.delete(place);
      if (place !== this.place) setImmediate(() => { if (!place.isDestroyed()) place.destroy(); });
    });
    place.showInactive();
    // Only once shown: before it, Windows keeps the window white over the page.
    place.setIgnoreMouseEvents(true);
  }

  /** By what Electron's own BrowserView sets it with. */
  private belongTo(window: BaseWindow | undefined): void {
    const contents: WebContents & { _setOwnerWindow?(window: BaseWindow | null): void } = this.contents;
    if (!contents.isDestroyed()) contents._setOwnerWindow?.(window && !window.isDestroyed() ? window : null);
  }
}
