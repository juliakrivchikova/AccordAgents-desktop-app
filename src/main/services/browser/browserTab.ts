import { WebContentsView, type BrowserWindow, type Rectangle, type Session, type WebContents } from "electron";
import type { BrowserColorScheme, BrowserTabState, BrowserViewport } from "../../../shared/browser";
import { readFavicon } from "./browserSession";
import { hostPage, type PageHost } from "./tabContents";
import { TabRecords } from "./tabRecords";

/** A tab nobody has looked at yet is as large as this. */
const UNSEEN_SIZE = { width: 1280, height: 800 };
/** The panel draws the page's place with the same corners (--ui-radius-8). */
const PANEL_RADIUS = 8;
const COMMAND_TIMEOUT_MS = 30_000;
/** Chromium's code for a load another one replaced: nothing went wrong. */
const ERR_ABORTED = -3;

export interface BrowserTabOptions {
  id: string;
  url: string;
  title?: string;
  session: Session;
  host: PageHost;
  onChanged: () => void;
  /** The tab's address changed: its chat's tabs are written down. */
  onNavigated: () => void;
}

/** One tab. Its page starts when it is first shown or used, so the tabs of
 *  chats nobody opened cost nothing. */
export class BrowserTab {
  readonly id: string;
  readonly records = new TabRecords();
  private view?: WebContentsView;
  private closed = false;
  /** The page that is there; before the tab starts, the one it will open. */
  private url: string;
  private title: string;
  /** What is on its way: until it answers, the page before it is there. */
  private opening?: { url: string; title: string };
  private favicon?: string;
  private problem?: string;
  private viewport?: BrowserViewport;
  private colorScheme?: BrowserColorScheme;
  /** Chromium gives a page's picture only once it was in a window. */
  private painted = false;
  private window?: BrowserWindow;
  /** How much smaller than its viewport the page is drawn. */
  private scale = 1;
  private readonly cdpListeners = new Set<(method: string, params: any) => void>();

  constructor(private readonly options: BrowserTabOptions) {
    this.id = options.id;
    this.url = options.url;
    this.title = options.title ?? "";
  }

  state(): BrowserTabState {
    const contents = this.liveContents();
    const { url, title } = this.target();
    return {
      id: this.id,
      url,
      title,
      ...(this.favicon ? { favicon: this.favicon } : {}),
      loading: contents?.isLoadingMainFrame() ?? false,
      canGoBack: contents?.navigationHistory.canGoBack() ?? false,
      canGoForward: contents?.navigationHistory.canGoForward() ?? false,
      ...(this.problem ? { problem: this.problem } : {}),
      ...(this.viewport ? { viewport: this.viewport } : {}),
      ...(this.colorScheme ? { colorScheme: this.colorScheme } : {})
    };
  }

  /** The address of the page that is there now, which is whose page is read
   *  and used; `state().url` may already be the one asked for after it. */
  pageUrl(): string {
    return this.url;
  }

  /** The local files the page shows in frames. */
  fileFrames(): string[] {
    return (this.liveContents()?.mainFrame.framesInSubtree ?? []).map((frame) => frame.url).filter((url) => url.startsWith("file:"));
  }

  /** The tab's page, started if it is not yet. */
  contents(): WebContents {
    if (this.closed) throw new Error("This tab was closed.");
    const live = this.liveContents();
    if (live) return live;
    // A page that closed itself leaves its dead view behind.
    this.detach();
    const view = new WebContentsView({
      webPreferences: { session: this.options.session, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true }
    });
    this.view = view;
    this.painted = false;
    view.setBounds({ x: 0, y: 0, ...UNSEEN_SIZE });
    view.setBorderRadius(PANEL_RADIUS);
    // A page without a background of its own is white, as in any browser.
    view.setBackgroundColor("#ffffff");
    this.listen(view.webContents);
    hostPage(view.webContents, this.options.host);
    this.records.watchConsole(view.webContents);
    void this.applyEmulation();
    const { url, title } = this.target();
    this.url = "";
    if (url) {
      this.opening ??= { url, title };
      void view.webContents.loadURL(url).catch(() => undefined);
    }
    return view.webContents;
  }

  /** Opens an address and waits until its page loaded or failed. False when
   *  it has no page (a download, an empty answer): the one before it stays. */
  async open(url: string): Promise<boolean> {
    const opening = { url, title: "" };
    this.opening = opening;
    this.problem = undefined;
    const started = !this.liveContents();
    const contents = this.contents();
    if (started) await loaded(contents);
    // A failure is told by did-fail-load; a rejected load here says the same.
    else await contents.loadURL(url).catch(() => undefined);
    if (this.opening !== opening) return true;
    this.opening = undefined;
    this.options.onChanged();
    return false;
  }

  /** Draws the page in the window at `area`, or takes it off the window.
   *  A page in a viewport larger than the area is shown smaller. */
  place(window: BrowserWindow | undefined, area: Rectangle | undefined): void {
    if (!window || !area || !this.target().url || this.problem) {
      this.detach();
      return;
    }
    this.contents();
    const view = this.view!;
    if (this.window !== window) {
      this.detach();
      window.contentView.addChildView(view);
      this.window = window;
      this.painted = true;
    }
    const scale = this.viewport ? Math.min(1, area.width / this.viewport.width, area.height / this.viewport.height) : 1;
    const width = this.viewport ? Math.floor(this.viewport.width * scale) : area.width;
    const height = this.viewport ? Math.floor(this.viewport.height * scale) : area.height;
    view.setBounds({ x: area.x + Math.floor((area.width - width) / 2), y: area.y, width, height });
    if (scale !== this.scale) {
      this.scale = scale;
      void this.applyViewport();
    }
  }

  detach(): void {
    if (this.view && this.window && !this.window.isDestroyed()) this.window.contentView.removeChildView(this.view);
    this.window = undefined;
  }

  setViewport(viewport: BrowserViewport | undefined): void {
    this.viewport = viewport;
    this.scale = 1;
    const { width, height } = viewport ?? UNSEEN_SIZE;
    if (!this.window) this.view?.setBounds({ x: 0, y: 0, width, height });
    void this.applyEmulation();
    this.options.onChanged();
  }

  setColorScheme(colorScheme: BrowserColorScheme | undefined): void {
    this.colorScheme = colorScheme;
    void this.applyEmulation();
    this.options.onChanged();
  }

  /** Where the page is drawn, in the window's own pixels. */
  bounds(): Rectangle {
    return this.view?.getBounds() ?? { x: 0, y: 0, width: 0, height: 0 };
  }

  /** Whether its page runs (one of a chat not opened yet does not). */
  started(): boolean {
    return this.liveContents() !== undefined;
  }

  /** Whether the User sees the page now. */
  onScreen(): boolean {
    return this.window !== undefined;
  }

  /** What a coordinate of the page is on the drawn, maybe smaller, view. */
  inputScale(): number {
    return this.scale;
  }

  reload(): void {
    // One that failed, crashed or never came has no page to reload: opened again.
    if (this.problem || this.opening) void this.open(this.target().url);
    else this.contents().reload();
  }

  async send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const cdp = this.contents().debugger;
    this.attach(cdp);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`The page did not answer within ${COMMAND_TIMEOUT_MS / 1000} seconds.`)), COMMAND_TIMEOUT_MS);
    });
    return Promise.race([cdp.sendCommand(method, params), timeout]).finally(() => clearTimeout(timer)) as Promise<T>;
  }

  onCdp(listener: (method: string, params: any) => void): () => void {
    this.cdpListeners.add(listener);
    return () => this.cdpListeners.delete(listener);
  }

  /** Makes the page one that can be pictured: a page never shown is put at
   *  the window's very corner (one pixel of it) for as long as `use` runs. */
  async whilePaintable<T>(window: BrowserWindow | undefined, use: () => Promise<T>): Promise<T> {
    this.contents();
    const view = this.view!;
    if (this.painted) return use();
    if (!window) throw new Error("The app's window is closed, so the page cannot be pictured.");
    const { width, height } = window.contentView.getBounds();
    const size = view.getBounds();
    view.setBounds({ ...size, x: width - 1, y: height - 1 });
    window.contentView.addChildView(view);
    try {
      return await use();
    } finally {
      this.painted = true;
      // Shown in the panel meanwhile: it stays where the panel put it.
      if (!this.window && !window.isDestroyed()) window.contentView.removeChildView(view);
    }
  }

  close(): void {
    this.closed = true;
    this.detach();
    const contents = this.liveContents();
    this.view = undefined;
    contents?.close({ waitForBeforeUnload: false });
  }

  /** Where the tab is or is going to be: what the User is shown. */
  private target(): { url: string; title: string } {
    return this.opening ?? { url: this.url, title: this.title };
  }

  private liveContents(): WebContents | undefined {
    const contents = this.view?.webContents;
    return contents && !contents.isDestroyed() ? contents : undefined;
  }

  private attach(cdp: Electron.Debugger): void {
    if (cdp.isAttached()) return;
    cdp.attach("1.3");
    void cdp.sendCommand("Page.enable").catch(() => undefined);
    void cdp.sendCommand("Network.enable").catch(() => undefined);
  }

  private listen(contents: WebContents): void {
    const { onChanged, onNavigated } = this.options;
    contents.debugger.on("message", (_event, method, params) => {
      if (method.startsWith("Network.")) this.records.noteNetwork(method, params);
      for (const listener of this.cdpListeners) listener(method, params);
    });
    this.attach(contents.debugger);
    contents.on("did-start-loading", onChanged);
    contents.on("did-stop-loading", onChanged);
    contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (!isMainFrame || isSameDocument) return;
      this.records.clear();
      if (this.problem) this.problem = undefined;
    });
    const navigated = (url: string): void => {
      this.url = url;
      this.opening = undefined;
      onNavigated();
      onChanged();
    };
    contents.on("did-navigate", (_event, url) => {
      this.favicon = undefined;
      this.title = "";
      navigated(url);
    });
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => { if (isMainFrame) navigated(url); });
    contents.on("page-title-updated", (_event, title) => { this.title = title; onNavigated(); onChanged(); });
    contents.on("page-favicon-updated", (_event, urls) => {
      const page = this.url;
      void readFavicon(this.options.session, urls[0] ?? "").catch(() => undefined).then((favicon) => {
        if (!favicon || this.url !== page) return;
        this.favicon = favicon;
        onChanged();
      });
    });
    contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return;
      this.url = url || this.target().url;
      this.opening = undefined;
      this.fail(loadProblem(description, code));
    });
    contents.on("render-process-gone", (_event, details) => {
      if (details.reason !== "clean-exit") this.fail("The page crashed.");
    });
  }

  private fail(problem: string): void {
    this.problem = problem;
    this.detach();
    this.options.onChanged();
  }

  private async applyEmulation(): Promise<void> {
    const mobile = this.viewport?.mobile === true;
    await Promise.all([
      this.applyViewport(),
      this.send("Emulation.setTouchEmulationEnabled", { enabled: mobile, ...(mobile ? { maxTouchPoints: 5 } : {}) }),
      this.send("Emulation.setUserAgentOverride", { userAgent: mobile ? mobileUserAgent(this.options.session.getUserAgent()) : "" }),
      this.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: this.colorScheme ?? "" }] })
    ]).catch(() => undefined);
  }

  private applyViewport(): Promise<unknown> {
    return (this.viewport
      ? this.send("Emulation.setDeviceMetricsOverride", { ...this.viewport, deviceScaleFactor: 0, scale: this.scale })
      : this.send("Emulation.clearDeviceMetricsOverride")).catch(() => undefined);
  }
}

function loaded(contents: WebContents): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      contents.off("did-stop-loading", done);
      contents.off("destroyed", done);
      resolve();
    };
    contents.once("did-stop-loading", done);
    contents.once("destroyed", done);
  });
}

function loadProblem(description: string, code: number): string {
  switch (description) {
    case "ERR_CONNECTION_REFUSED": return "Nothing answers at this address. If it is a dev server, start it.";
    case "ERR_NAME_NOT_RESOLVED": return "This site could not be found.";
    case "ERR_INTERNET_DISCONNECTED": return "This computer is offline.";
    case "ERR_FILE_NOT_FOUND": return "This file does not exist.";
    default: return `The page did not open (${description || code}).`;
  }
}

/** Android Chrome's user agent, with this browser's own version. */
function mobileUserAgent(desktop: string): string {
  const version = /Chrome\/(\d+)/.exec(desktop)?.[1] ?? "120";
  return `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Mobile Safari/537.36`;
}
