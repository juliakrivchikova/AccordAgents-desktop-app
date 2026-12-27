import { nativeImage, WebContentsView, type BrowserWindow, type LoadURLOptions, type Rectangle, type Session, type WebContents } from "electron";
import { withoutSignIn, type BrowserColorScheme, type BrowserTabState, type BrowserViewport } from "../../../shared/browser";
import { readFavicon } from "./browserSession";
import { SuggestionsPlace } from "./suggestionsPlace";
import { pictureSize, type OpenOutcome, type PageTab, type PictureRequest } from "./pageTab";
import { loadProblem, lookCommands, UNSEEN_SIZE } from "./pageLooks";
import { hostPage, type PageHost } from "./tabContents";
import { TabRecords } from "./tabRecords";

/** The panel draws the page's place with the same corners (--ui-radius-8). */
const PANEL_RADIUS = 8;
const COMMAND_TIMEOUT_MS = 30_000;
/** Chromium's code for a load another one replaced: nothing went wrong. */
const ERR_ABORTED = -3;
/** What Chromium draws a picture with, before it is made the size asked for. */
const CAPTURE_QUALITY = 90;

export interface BrowserTabOptions {
  id: string;
  url: string;
  title?: string;
  /** What its first page is asked for with. */
  request?: LoadURLOptions;
  /** The storage its page starts in: the one the User keeps cookies in, or not. */
  session: () => Session;
  host: PageHost;
  onChanged: () => void;
  /** The tab's address changed: its chat's tabs are written down. */
  onNavigated: () => void;
}

interface Opening {
  url: string;
  title: string;
  replaced?: boolean;
}

/** One tab. Its page starts when it is first shown or used, so the tabs of
 *  chats nobody opened cost nothing. */
export class BrowserTab implements PageTab {
  readonly id: string;
  records = new TabRecords();
  private view?: WebContentsView;
  private suggestions?: SuggestionsPlace;
  private closed = false;
  /** The page that is there; before the tab starts, the one it will open.
   *  With the sign-in in its address, which nothing outside the tab is given. */
  private url: string;
  private title: string;
  /** What is on its way: until it answers, the page before it is there. */
  private opening?: Opening;
  /** Settles once the page asked for last came, failed, or turned out to be none. */
  private comes: Promise<OpenOutcome> = Promise.resolve("shown");
  private request?: LoadURLOptions;
  private favicon?: string;
  private iconRead?: AbortController;
  private problem?: string;
  private viewport?: BrowserViewport;
  private colorScheme?: BrowserColorScheme;
  /** Counts the pages it has shown, to tell one from the next. */
  private pages = 0;
  /** Whether the page was drawn once. Of one never in a window Chromium has
   *  no picture, and it drops the clicks on it. */
  private painted = false;
  /** The first pictures of a page never shown, one after another. */
  private painting: Promise<unknown> = Promise.resolve();
  private window?: BrowserWindow;
  /** How much smaller than its viewport the page is drawn. */
  private scale = 1;
  private readonly cdpListeners = new Set<(method: string, params: any) => void>();

  private readonly options: Omit<BrowserTabOptions, "request">;

  constructor({ request, ...options }: BrowserTabOptions) {
    this.options = options;
    this.id = options.id;
    this.url = options.url;
    this.title = options.title ?? "";
    this.request = request;
  }

  state(): BrowserTabState {
    const contents = this.liveContents();
    const { url, title } = this.target();
    return {
      id: this.id,
      url: withoutSignIn(url),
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

  /** It hears all its page says as it is said. */
  async readRecords(): Promise<TabRecords> {
    return this.records;
  }

  pageUrl(): string {
    return withoutSignIn(this.url);
  }

  /** Whether a link to this address leads to what the tab shows already. With
   *  a sign-in of its own, only to a page asked for with the same one. */
  isAt(url: string): boolean {
    const own = this.target().url;
    return url === own || url === withoutSignIn(own);
  }

  pageNumber(): number {
    return this.pages;
  }

  fileFrames(): string[] {
    return (this.liveContents()?.mainFrame.framesInSubtree ?? []).map((frame) => frame.url).filter((url) => url.startsWith("file:"));
  }

  start(): void {
    this.contents();
  }

  loading(): boolean {
    return this.contents().isLoadingMainFrame();
  }

  goBack(): void {
    this.contents().navigationHistory.goBack();
  }

  goForward(): void {
    this.contents().navigationHistory.goForward();
  }

  stop(): void {
    this.contents().stop();
  }

  /** The tab's page, started if it is not yet. */
  contents(): WebContents {
    if (this.closed) throw new Error("This tab was closed.");
    const live = this.liveContents();
    if (live) return live;
    // One that crashed starts again when it is opened again, not when it is looked at.
    if (this.problem) throw new Error(this.problem);
    // A page that closed itself leaves its dead view behind.
    this.detach();
    const view = new WebContentsView({
      webPreferences: { session: this.options.session(), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true,
        // The session's preload (browserPage.ts) in a page's frames too; none of them gets Node.
        nodeIntegrationInSubFrames: true }
    });
    this.view = view;
    this.suggestions = new SuggestionsPlace(view.webContents,
      () => this.view === view && this.window && !this.window.isDestroyed() ? { window: this.window, area: view.getBounds(), scale: this.scale } : undefined, this.options.host.window);
    this.records = new TabRecords();
    this.painted = false;
    view.setBounds({ x: 0, y: 0, ...UNSEEN_SIZE });
    view.setBorderRadius(PANEL_RADIUS);
    // A page without a background of its own is white, as in any browser.
    view.setBackgroundColor("#ffffff");
    this.listen(view.webContents);
    hostPage(view.webContents, this.options.host);
    void this.applyEmulation();
    const { url, title } = this.target();
    this.url = "";
    if (url) {
      this.opening ??= { url, title };
      this.load(view.webContents, this.opening);
    }
    return view.webContents;
  }

  /** Opens an address and waits until its page loaded or failed; given up by
   *  `signal`, it does not come any more. */
  async open(url: string, signal?: AbortSignal): Promise<OpenOutcome> {
    signal?.throwIfAborted();
    if (this.opening) this.opening.replaced = true;
    const opening: Opening = this.opening = { url, title: "" };
    this.request = undefined;
    this.problem = undefined;
    // One that starts now opens it by itself.
    if (this.liveContents()) this.load(this.contents(), this.opening);
    else this.contents();
    const stop = (): void => { if (this.opening === opening) this.liveContents()?.stop(); };
    signal?.addEventListener("abort", stop, { once: true });
    return this.comes.finally(() => signal?.removeEventListener("abort", stop));
  }

  private load(contents: WebContents, opening: Opening): void {
    const { request } = this;
    // A form is sent once: the tab's next start only opens its address.
    this.request = undefined;
    // A failure is told by did-fail-load; a rejected load here says the same.
    this.comes = contents.loadURL(opening.url, request).catch(() => undefined).then(() => {
      if (opening.replaced) return "replaced";
      if (this.opening !== opening) return "shown";
      this.opening = undefined;
      this.options.onChanged();
      return "none";
    });
  }

  arrival(): Promise<unknown> {
    return this.comes;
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
    }
    const scale = this.viewport ? Math.min(1, area.width / this.viewport.width, area.height / this.viewport.height) : 1;
    const width = this.viewport ? Math.floor(this.viewport.width * scale) : area.width;
    const height = this.viewport ? Math.floor(this.viewport.height * scale) : area.height;
    view.setBounds({ x: area.x + Math.floor((area.width - width) / 2), y: area.y, width, height });
    if (scale !== this.scale) {
      this.scale = scale;
      void this.applyViewport();
    }
    this.suggestions?.update();
  }

  detach(): void {
    const { window } = this;
    this.window = undefined;
    if (this.view) this.takeOff(window, this.view);
  }

  private takeOff(window: BrowserWindow | undefined, view: WebContentsView): void {
    if (window && !window.isDestroyed()) window.contentView.removeChildView(view);
    // Electron leaves it the window's.
    this.suggestions?.update();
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

  started(): boolean {
    return this.liveContents() !== undefined;
  }

  /** Until it answers, Chromium holds back every command to the page that is there. */
  waits(): boolean {
    return this.liveContents()?.isWaitingForResponse() ?? false;
  }

  onScreen(): boolean {
    return this.window !== undefined;
  }

  inputScale(): number {
    return this.scale;
  }

  reload(ignoreCache = false): void {
    // One that failed, crashed or never came has no page to reload: opened again.
    if (this.problem || this.opening) void this.open(this.target().url);
    else if (ignoreCache) this.contents().reloadIgnoringCache();
    else this.contents().reload();
  }

  /** Starts the page again, in the storage the User keeps now, when it is next
   *  used. A sign-in in its address was for the storage before: it is not used again. */
  restart(): void {
    if (!this.view && !this.problem) return;
    this.problem = undefined;
    this.favicon = undefined;
    this.dropPage();
    this.url = withoutSignIn(this.url);
    this.options.onChanged();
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

  async capture(picture: PictureRequest): Promise<string | undefined> {
    const { clip, beyondViewport, quality } = picture;
    const { data } = await this.whilePaintable(() => this.send<{ data: string }>("Page.captureScreenshot", {
      format: "jpeg", quality: CAPTURE_QUALITY, ...(clip ? { clip: { ...clip, scale: 1 } } : {}), ...(beyondViewport ? { captureBeyondViewport: true } : {})
    }));
    const image = nativeImage.createFromBuffer(Buffer.from(data, "base64"));
    if (image.isEmpty()) return undefined;
    return image.resize({ ...pictureSize(image.getSize(), picture), quality: "best" }).toJPEG(quality).toString("base64");
  }

  takesInput(): boolean {
    return this.painted;
  }

  /** Makes the page one that can be pictured for as long as `use` runs. */
  private async whilePaintable<T>(use: () => Promise<T>): Promise<T> {
    this.contents();
    if (this.painted) return use();
    // One at a time: the first to end takes the page off the window.
    const picture = this.painting.then(() => this.painted || this.window ? use() : this.inCorner(this.options.host.window(), use));
    this.painting = picture.then(() => undefined, () => undefined);
    const value = await picture;
    this.painted = true;
    return value;
  }

  close(): void {
    this.closed = true;
    this.dropPage();
  }

  /** Ends the page and keeps its address: the tab's next use starts it anew. */
  private dropPage(): void {
    const { url, title } = this.target();
    const contents = this.liveContents();
    this.detach();
    this.iconRead?.abort();
    this.view = undefined;
    this.opening = undefined;
    this.url = url;
    this.title = title;
    // Not within an event of its own.
    setImmediate(() => { if (contents && !contents.isDestroyed()) contents.close({ waitForBeforeUnload: false }); });
  }

  /** A page never shown is put at the window's very corner, one pixel of it. */
  private async inCorner<T>(window: BrowserWindow | undefined, use: () => Promise<T>): Promise<T> {
    if (!window) throw new Error("The app's window is closed, so the page cannot be pictured.");
    this.contents();
    const view = this.view!;
    const { width, height } = window.contentView.getBounds();
    const size = view.getBounds();
    view.setBounds({ ...size, x: width - 1, y: height - 1 });
    window.contentView.addChildView(view);
    try {
      return await use();
    } finally {
      // Shown in the panel meanwhile: it stays where the panel put it.
      if (!this.window) this.takeOff(window, view);
    }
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
    // A page's target is named as its own frame is; told at once, though no page is there yet.
    const { records } = this;
    void cdp.sendCommand("Target.getTargetInfo").then(({ targetInfo }) => records.ownFrame(targetInfo.targetId)).catch(() => undefined);
  }

  private listen(contents: WebContents): void {
    const { onNavigated } = this.options;
    // One that was dropped has nothing to say about the tab.
    const isPage = (): boolean => this.view?.webContents === contents;
    const onChanged = (): void => { if (isPage()) this.options.onChanged(); };
    contents.debugger.on("message", (_event, method, params) => {
      if (!isPage()) return;
      this.records.noteNetwork(method, params);
      for (const listener of this.cdpListeners) listener(method, params);
    });
    this.attach(contents.debugger);
    contents.on("console-message", (message) => { if (isPage()) this.records.noteConsole(message); });
    // Clicked by the User it has the focus itself, and loses it as any page does.
    contents.on("focus", () => { if (isPage()) void this.send("Emulation.setFocusEmulationEnabled", { enabled: false }).catch(() => undefined); });
    contents.on("did-start-loading", onChanged);
    contents.on("did-stop-loading", onChanged);
    contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument && isPage()) this.problem = undefined;
    });
    const navigated = (url: string): void => {
      this.url = url;
      this.opening = undefined;
      onNavigated();
      onChanged();
    };
    contents.on("did-navigate", (_event, url) => {
      if (!isPage()) return;
      this.pages += 1;
      this.records.came();
      this.iconRead?.abort();
      this.favicon = undefined;
      this.title = "";
      navigated(url);
    });
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => { if (isMainFrame && isPage()) navigated(url); });
    contents.on("page-title-updated", (_event, title) => {
      if (!isPage()) return;
      this.title = title;
      onNavigated();
      onChanged();
    });
    contents.on("page-favicon-updated", (_event, urls) => {
      if (!isPage()) return;
      this.iconRead?.abort();
      const read = this.iconRead = new AbortController();
      void readFavicon(contents.session, urls[0] ?? "", read.signal).catch(() => undefined).then((favicon) => {
        if (!favicon || read.signal.aborted) return;
        this.favicon = favicon;
        onChanged();
      });
    });
    contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED || !isPage()) return;
      this.url = url || this.target().url;
      this.opening = undefined;
      this.fail(loadProblem(description || String(code), "This computer"));
    });
    contents.on("render-process-gone", (_event, details) => {
      if (details.reason === "clean-exit" || !isPage()) return;
      // Its next one starts whole: sizes, theme and records are set with it.
      this.dropPage();
      this.fail("The page crashed.");
    });
  }

  private fail(problem: string): void {
    this.problem = problem;
    this.detach();
    this.options.onChanged();
  }

  private async applyEmulation(): Promise<void> {
    const looks = lookCommands({ viewport: this.viewport, colorScheme: this.colorScheme, userAgent: () => this.contents().session.getUserAgent() });
    await Promise.all([this.applyViewport(), ...looks.map(([method, params]) => this.send(method, params))]).catch(() => undefined);
  }

  private applyViewport(): Promise<unknown> {
    return (this.viewport
      ? this.send("Emulation.setDeviceMetricsOverride", { ...this.viewport, deviceScaleFactor: 0, scale: this.scale })
      : this.send("Emulation.clearDeviceMetricsOverride")).catch(() => undefined);
  }
}
