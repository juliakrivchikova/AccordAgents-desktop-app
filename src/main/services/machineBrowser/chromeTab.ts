import { isLocalHost, withoutSignIn, type BrowserColorScheme, type BrowserTabState, type BrowserViewport } from "../../../shared/browser";
import type { PagePoint } from "../../../shared/pageView";
import { loadProblem, lookCommands, UNSEEN_SIZE } from "../browser/pageLooks";
import { pictureSize, type OpenOutcome, type PageTab, type PictureRequest } from "../browser/pageTab";
import { TabRecords } from "../browser/tabRecords";
import type { ChromeEvent } from "./chrome";
import type { ChromePage } from "./chromePages";
import { PageDrag } from "./pageDrag";
import { framesOf, PageGuard, type GuardTold, type PageFrame } from "./pageGuard";
import { pageHead, readResource, type PageHead } from "./pageHead";

const EMPTY_PAGE = "about:blank";
const LOAD_ENDS_MAX_MS = 60_000;
/** What makes a page hear and tell everything the tab needs. */
const SET_UP: ReadonlyArray<[method: string, params?: Record<string, unknown>]> = [
  ["Page.enable"], ["Network.enable"], ["Console.enable"], ["Log.enable"], ["Security.enable"],
  ["Security.setOverrideCertificateErrors", { override: true }],
  // It is one in front of the User for as long as it is there, also behind others.
  ["Emulation.setFocusEmulationEnabled", { enabled: true }]
];
/** Chromium's word for a page whose name and password were not given, or are wrong. */
const NO_SIGN_IN = "ERR_INVALID_AUTH_CREDENTIALS";

/** How large the User sees the page, and how many pixels one of its own is there. */
export interface ShownSize {
  width: number;
  height: number;
  scale: number;
}

/** A dialog the page waits on: alert, confirm, prompt. */
export interface PageDialog {
  type: string;
  message: string;
  defaultPrompt?: string;
}

export interface ChromeTabOptions {
  id: string;
  url: string;
  title?: string;
  /** Of an earlier start: its page was one a member led to. */
  membersPage?: boolean;
  /** One that a page opened: it is there already. */
  page?: ChromePage;
  /** A new page of the machine's Chrome, held back until its `run`. */
  openPage(): Promise<ChromePage>;
  userAgent(): string;
  /** The theme a page is shown in when the tab has none of its own. */
  colorScheme(): BrowserColorScheme | undefined;
  onChanged(): void;
  /** The tab's address changed: its chat's tabs are written down. */
  onNavigated(): void;
  /** What its page would have shown in a window of its own. */
  onTold(told: GuardTold): void;
}

/** An address, and whether a member led the tab there. */
interface Led {
  url: string;
  byMember: boolean;
}

interface Opening extends Led {
  title: string;
  replaced?: boolean;
}

/** One tab of the machine's Chrome, as members' tools and the User use it. It
 *  is to them what BrowserTab is on her own computer; its page starts when it
 *  is first shown or used. */
export class ChromeTab implements PageTab {
  readonly id: string;
  /** MachineBrowserTab.openedAt. */
  openedAt?: number;
  records = new TabRecords();
  /** Its dialog, while the page waits on one. */
  dialog?: PageDialog;
  private closed = false;
  private page?: Promise<ChromePage>;
  /** The same, once it is there. */
  private live?: ChromePage;
  private drag?: PageDrag;
  private guard?: PageGuard;
  /** The page that is there; before the tab starts, the one it will open.
   *  With the sign-in in its address, which nothing outside the tab is given. */
  private url: string;
  private title: string;
  private opening?: Opening;
  /** Settles once the page asked for last came, failed, or turned out to be none. */
  private comes: Promise<OpenOutcome> = Promise.resolve("shown");
  private favicon?: string;
  private problem?: string;
  /** Its page was taken away with the browser, not by a fault of its own. */
  private lost = false;
  /** It did not open without a name and a password. */
  private wantsSignIn = false;
  /** Chromium's name of what the last load failed with. */
  private failure?: string;
  private viewport?: BrowserViewport;
  private colorScheme?: BrowserColorScheme;
  private shown?: ShownSize;
  /** The size it was shown at last: a page nobody looks at keeps it. */
  private size: { width: number; height: number } = UNSEEN_SIZE;
  private pages = 0;
  private busyLoading = false;
  /** The load on its way that has not answered yet, as Chromium numbers it. */
  private coming?: string;
  private history = { back: false, forward: false };
  /** Whether a member led the tab to its page, and to which of those before it. */
  private byMember: boolean;
  private readonly membersUrls = new Set<string>();
  /** The load that began last, until its page is there: whether a member's. */
  private next?: { loader: string; byMember: boolean };
  /** The address asked for, until its load begins. */
  private asked?: Led;
  /** Who acted on the page last since it came. */
  private acts?: "user" | { readonly over: boolean };
  /** It is on its way back or forward within its document. */
  private moving = false;
  /** The addresses of the frames within the page. */
  private readonly frames = new Map<string, string>();
  private readonly errorsTold = new Set<string>();
  private loadEnds: Array<() => void> = [];
  private readonly cdpListeners = new Set<(method: string, params: any) => void>();

  constructor(private readonly options: ChromeTabOptions) {
    this.id = options.id;
    this.url = options.url;
    this.title = options.title ?? "";
    this.byMember = options.membersPage === true;
    if (options.page) this.adopt(options.page);
  }

  state(): BrowserTabState {
    const { url, title } = this.target();
    return {
      id: this.id,
      url: withoutSignIn(url),
      title,
      ...(this.favicon ? { favicon: this.favicon } : {}),
      loading: this.isLoading(),
      canGoBack: this.history.back,
      canGoForward: this.history.forward,
      ...(this.problem ? { problem: this.problem } : {}),
      ...(this.viewport ? { viewport: this.viewport } : {}),
      ...(this.colorScheme ? { colorScheme: this.colorScheme } : {})
    };
  }

  /** MachineBrowserTab.membersPage. */
  membersPage(): boolean {
    return this.target().byMember;
  }

  /** A member's action opened it. */
  openedByMember(): void {
    this.byMember = true;
  }

  /** The User acts on the page, or a member does: where it goes from here is
   *  hers, or of that member's action as long as it goes on. */
  actedOn(by: "user" | { readonly over: boolean }): void {
    this.acts = by;
  }

  pageUrl(): string {
    return withoutSignIn(this.url);
  }

  isAt(url: string): boolean {
    const own = this.target().url;
    return url === own || url === withoutSignIn(own);
  }

  pageNumber(): number {
    return this.pages;
  }

  fileFrames(): string[] {
    return [this.url, ...this.frames.values()].filter((url) => url.startsWith("file:"));
  }

  start(): void {
    void this.started_().catch(() => undefined);
  }

  started(): boolean {
    return this.page !== undefined;
  }

  loading(): boolean {
    this.start();
    return this.isLoading();
  }

  waits(): boolean {
    return this.page !== undefined && (this.live === undefined || this.coming !== undefined);
  }

  arrival(): Promise<unknown> {
    return this.comes;
  }

  goBack(): void {
    this.go(-1);
  }

  goForward(): void {
    this.go(1);
  }

  stop(): void {
    if (this.live) this.tell("Page.stopLoading");
  }

  reload(ignoreCache = false): void {
    // One that failed, crashed or never came has no page to reload: opened again.
    if (this.problem || this.opening || !this.live) void this.goTo(this.target()).catch(() => undefined);
    else this.tell("Page.reload", { ignoreCache });
  }

  restart(): void {
    if (!this.page && !this.problem) return;
    this.problem = undefined;
    this.lost = false;
    this.favicon = undefined;
    this.dropPage();
    this.url = withoutSignIn(this.url);
    this.options.onChanged();
  }

  /** A member's. */
  async open(url: string, signal?: AbortSignal): Promise<OpenOutcome> {
    signal?.throwIfAborted();
    return this.goTo({ url, byMember: true }, signal);
  }

  /** The User's, who does not wait for it: the tab itself says what went wrong. */
  openSoon(url: string): void {
    void this.goTo({ url, byMember: false }).catch(() => undefined);
  }

  private goTo({ url, byMember }: Led, signal?: AbortSignal): Promise<OpenOutcome> {
    if (this.opening) this.opening.replaced = true;
    const opening: Opening = this.opening = { url, title: "", byMember };
    this.problem = undefined;
    this.lost = false;
    // One that starts now opens it by itself.
    if (this.live) this.load(this.live, opening);
    else this.start();
    this.options.onChanged();
    const stop = (): void => { if (this.opening === opening) this.stop(); };
    signal?.addEventListener("abort", stop, { once: true });
    return this.comes.finally(() => signal?.removeEventListener("abort", stop));
  }

  /** The User sees the page at this size, or does not any more. */
  show(size: ShownSize | undefined): void {
    // The User came back to a page that was lost while she looked elsewhere, or at it.
    if (size && !this.shown && this.lost) this.restart();
    const same = size?.width === this.shown?.width && size?.height === this.shown?.height && size?.scale === this.shown?.scale;
    this.shown = size;
    if (size) this.size = { width: size.width, height: size.height };
    if (!same && this.live) void this.applySize(this.live);
  }

  onScreen(): boolean {
    return this.shown !== undefined;
  }

  takesInput(): boolean {
    return true;
  }

  inputScale(): number {
    return 1;
  }

  /** The size of the page, in its own pixels, and how many of the picture's one is. */
  drawn(): ShownSize {
    const { width, height } = this.viewport ?? this.size;
    return { width, height, scale: this.shown?.scale ?? 1 };
  }

  setViewport(viewport: BrowserViewport | undefined): void {
    this.viewport = viewport;
    this.renewLooks();
    this.options.onChanged();
  }

  setColorScheme(colorScheme: BrowserColorScheme | undefined): void {
    this.colorScheme = colorScheme;
    this.renewLooks();
    this.options.onChanged();
  }

  renewLooks(): void {
    if (this.live) void this.applyLooks(this.live);
  }

  async capture({ clip, beyondViewport, ...picture }: PictureRequest): Promise<string | undefined> {
    const drawn = this.drawn();
    const { cssVisualViewport: view } = await this.send("Page.getLayoutMetrics");
    const part = clip ?? { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight };
    if (part.width < 1 || part.height < 1) return undefined;
    // Chromium draws the part anew at the size asked for.
    const { width } = pictureSize({ width: part.width * drawn.scale, height: part.height * drawn.scale }, picture);
    const { data } = await this.send<{ data: string }>("Page.captureScreenshot", {
      format: "jpeg", quality: picture.quality, clip: { ...part, scale: width / (part.width * drawn.scale) }, ...(beyondViewport ? { captureBeyondViewport: true } : {})
    });
    return data || undefined;
  }

  async send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const page = await this.started_();
    // Always on here: a page's file window has no screen to open on.
    if (method === "Page.setInterceptFileChooserDialog") return undefined as T;
    if (method === "Input.dispatchMouseEvent" && await this.drag?.mouse(params)) return undefined as T;
    // A click or a key may raise a dialog, which it then waits for.
    return page.send<T>(method, params, method.startsWith("Input.") ? 0 : undefined);
  }

  /** The User's own files over the page, or let go there (PageDrag). */
  async dragFiles(at: PagePoint | undefined, dropped?: string[]): Promise<void> {
    await this.drag?.files(at, dropped);
  }

  /** Names the document it shows: another page is another. */
  async documentId(): Promise<string> {
    return (await this.send("Page.getFrameTree")).frameTree.frame.loaderId;
  }

  /** Pastes files where the keyboard is now. */
  async pasteHere(): Promise<(files: string[], text?: string) => Promise<void>> {
    await this.started_();
    const { drag, guard } = this;
    const paste = await guard!.pasteHere();
    return (files, text) => drag!.apart(() => paste(files, text));
  }

  onCdp(listener: (method: string, params: any) => void): () => void {
    this.cdpListeners.add(listener);
    return () => this.cdpListeners.delete(listener);
  }

  /** The page's errors nobody caught are only told to one that listens to all
   *  its scripts say, which a page can notice: they are asked for as they are read. */
  async readRecords(): Promise<TabRecords> {
    const page = await this.started_();
    await page.send("Runtime.enable");
    await page.send("Runtime.disable");
    return this.records;
  }

  /** Answers the dialog the page waits on. */
  async answerDialog(accept: boolean, text?: string): Promise<void> {
    await this.live?.send("Page.handleJavaScriptDialog", { accept, ...(text === undefined ? {} : { promptText: text }) });
  }

  /** The dialog is told again: nobody is there to answer it any more. */
  tellDialog(): void {
    if (this.dialog) this.hear("Page.javascriptDialogOpening", this.dialog);
  }

  /** The site that asks for a name and a password before it shows the page. */
  signInSite(): string | undefined {
    return this.problem && this.wantsSignIn ? new URL(this.url).host : undefined;
  }

  signIn(name: string, password: string): void {
    if (!this.signInSite()) return;
    const url = new URL(this.url);
    url.username = encodeURIComponent(name);
    url.password = encodeURIComponent(password);
    // In place of the one that failed: Back leads to the page before it.
    this.tell("Runtime.evaluate", { expression: `location.replace(${JSON.stringify(url.href)})` });
  }

  readResource(url: string, maxBytes: number): Promise<{ bytes: Buffer; type: string }> | undefined {
    return this.live && readResource(this.live, url, maxBytes);
  }

  /** The page as it is there now, for what only a page of a machine needs. */
  livePage(): ChromePage | undefined {
    return this.live;
  }

  close(): void {
    this.closed = true;
    this.dropPage();
  }

  /** Whose page this is: it closed itself, or Chrome ended. */
  has(page: ChromePage): boolean {
    return this.live === page;
  }

  /** Its page is gone with Chrome. It opens again when it is next used;
   *  `problem`: not by itself, and this says why. */
  gone(problem?: string): void {
    if (!this.live) return;
    this.dropPage();
    this.lost = problem !== undefined;
    if (problem) this.fail(problem);
    else this.options.onChanged();
  }

  // ---------------------------------------------------------------------------

  private isLoading(): boolean {
    return this.page !== undefined && (this.live === undefined || this.busyLoading || this.opening !== undefined);
  }

  /** The tab's page, started if it is not yet. */
  private started_(): Promise<ChromePage> {
    if (this.closed) return Promise.reject(new Error("This tab was closed."));
    if (this.page) return this.page;
    // One that crashed starts again when it is opened again, not when it is looked at.
    if (this.problem) return Promise.reject(new Error(this.problem));
    this.records = new TabRecords();
    const page: Promise<ChromePage> = this.page = this.options.openPage().then(async (opened) => {
      if (this.page !== page) {
        opened.close();
        throw new Error("The page was closed.");
      }
      await this.takeOn(opened);
      return opened;
    });
    const target = this.target();
    this.url = "";
    if (target.url) {
      const opening = this.opening ??= target;
      this.comes = page.then((opened) => {
        // Another was asked for while the page started.
        this.load(opened, this.opening ?? opening);
        return this.comes;
      });
      this.comes.catch(() => undefined);
    }
    page.catch((error: Error) => {
      if (this.page !== page) return;
      this.dropPage();
      this.fail(error.message);
    });
    this.options.onChanged();
    return page;
  }

  /** A page that another one opened: until it goes somewhere it is an empty one. */
  private adopt(page: ChromePage): void {
    this.url = EMPTY_PAGE;
    this.page = this.takeOn(page).then(async () => {
      // One opened behind its page is on its way at once, and may be there before it was listened to.
      const { frameTree } = await page.send("Page.getFrameTree");
      const frames = framesOf(frameTree);
      if (this.live === page && this.url === EMPTY_PAGE && frames[0]!.url && frames[0]!.url !== EMPTY_PAGE) for (const frame of frames) this.navigated(page, frame);
      return page;
    });
    this.page.catch(() => undefined);
  }

  /** Listens to a page before it goes on. */
  private async takeOn(page: ChromePage): Promise<void> {
    this.live = page;
    this.records.ownFrame(page.id);
    const drag = this.drag = new PageDrag(page);
    const guard = this.guard = new PageGuard(page, (told) => { if (this.live === page) this.options.onTold(told); });
    page.onEvent((event) => {
      if (this.live !== page) return;
      drag.take(event);
      guard.take(event);
      this.take(page, event);
    });
    await Promise.all([...SET_UP.map(([method, params]) => page.send(method, params)), guard.setUp(), drag.setUp(), this.applyLooks(page), page.run()]);
  }

  private load(page: ChromePage, opening: Opening): void {
    this.failure = undefined;
    this.asked = opening;
    this.comes = page.send<{ errorText?: string; isDownload?: boolean }>("Page.navigate", { url: opening.url }, 0).then(async ({ errorText, isDownload }) => {
      if (opening.replaced) return "replaced";
      this.asked = undefined;
      const aborted = isDownload || errorText === "net::ERR_ABORTED";
      if (this.opening === opening && (aborted || errorText)) {
        this.opening = undefined;
        // A site's certificate is refused before there is a page to say so.
        if (!isDownload && (this.failure || !aborted)) this.failAt(opening, this.failure ?? errorText!);
        else {
          this.options.onChanged();
          return "none";
        }
      }
      await this.loaded();
      // Whoever waited is told the page with its title, which may be on its way still.
      await this.readHistory(page).catch(() => undefined);
      return opening.replaced ? "replaced" : "shown";
    }, (): OpenOutcome => opening.replaced ? "replaced" : "shown");
  }

  /** The page has loaded, or stopped trying. */
  private loaded(): Promise<void> {
    if (!this.busyLoading) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, LOAD_ENDS_MAX_MS);
      timer.unref();
      this.loadEnds.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private endLoad(): void {
    this.busyLoading = false;
    for (const end of this.loadEnds.splice(0)) end();
  }

  private take(page: ChromePage, { method, params }: ChromeEvent): void {
    this.records.noteNetwork(method, params);
    const own = params.frameId === page.id;
    switch (method) {
      case "Page.frameStartedNavigating":
        if (!own) break;
        this.moving = params.navigationType === "historySameDocument";
        if (!this.moving && params.navigationType !== "sameDocument") {
          this.coming = params.loaderId;
          // Chromium may tell of one twice.
          if (params.loaderId !== this.next?.loader) this.next = { loader: params.loaderId, byMember: this.isMembers(params.url, params.navigationType) };
          this.problem = undefined;
          this.failure = undefined;
        }
        break;
      case "Page.frameStartedLoading":
        if (own) this.busyLoading = true;
        this.options.onChanged();
        break;
      case "Page.frameStoppedLoading":
        if (!own) break;
        this.coming = undefined;
        this.endLoad();
        this.options.onChanged();
        break;
      case "Network.loadingFailed":
        if (params.requestId !== this.coming) break;
        this.coming = undefined;
        this.failure ??= params.errorText;
        break;
      case "Page.frameNavigated": this.navigated(page, params.frame); break;
      case "Page.navigatedWithinDocument":
        if (!own) this.frames.set(params.frameId, params.url);
        else this.cameTo(page, params.url, this.isMembers(params.url));
        break;
      case "Page.frameDetached": this.frames.delete(params.frameId); break;
      case "Security.certificateError": this.answerCertificate(page, params); break;
      case "Console.messageAdded": this.noteConsole(params.message.level, params.message.text, params.message.url, params.message.line); break;
      case "Log.entryAdded": this.noteConsole(params.entry.level, params.entry.text, params.entry.url, params.entry.lineNumber); break;
      case "Runtime.exceptionThrown": this.noteError(params); break;
      case "Inspector.targetCrashed":
        // Its next one starts whole: sizes, theme and records are set with it.
        this.dropPage();
        this.fail("The page crashed.");
        return;
      case "Page.javascriptDialogOpening":
        // "Leave site?" has no place to be asked, as on the User's computer.
        if (params.type === "beforeunload") {
          void page.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => undefined);
          return;
        }
        this.dialog = { type: params.type, message: params.message, defaultPrompt: params.defaultPrompt };
        break;
      case "Page.javascriptDialogClosed": this.dialog = undefined; break;
    }
    this.hear(method, params);
  }

  private hear(method: string, params: any): void {
    for (const listener of this.cdpListeners) listener(method, params);
  }

  private navigated(page: ChromePage, frame: PageFrame): void {
    if (frame.id !== page.id) {
      this.frames.set(frame.id, frame.url);
      return;
    }
    this.frames.clear();
    this.coming = undefined;
    if (frame.unreachableUrl) {
      this.opening = undefined;
      // The answer to the address asked for may have said why already.
      if (this.failure || !this.problem) this.failAt({ url: frame.unreachableUrl, byMember: this.cameByMember(frame.unreachableUrl) }, this.failure ?? "ERR_FAILED");
      void this.readHistory(page).catch(() => undefined);
      return;
    }
    // The empty page every tab begins with is not one it shows.
    if (frame.url === EMPTY_PAGE && this.opening && this.opening.url !== EMPTY_PAGE) return;
    this.pages += 1;
    this.records.came();
    this.errorsTold.clear();
    this.favicon = undefined;
    this.title = "";
    this.cameTo(page, frame.url, this.cameByMember(frame.url), frame.urlFragment);
    this.watchHead(page);
  }

  private cameTo(page: ChromePage, url: string, byMember: boolean, fragment = ""): void {
    this.isAtNow({ url, byMember }, url + fragment);
    this.opening = undefined;
    this.options.onNavigated();
    this.options.onChanged();
    void this.readHistory(page).catch(() => undefined);
  }

  /** `whole`: with its `#…`, by which the history knows it. */
  private isAtNow({ url, byMember }: Led, whole = url): void {
    this.url = url;
    this.byMember = byMember;
    if (byMember) this.membersUrls.add(whole);
    else this.membersUrls.delete(whole);
    this.acts = undefined;
    this.moving = false;
  }

  private cameByMember(url: string): boolean {
    const { next } = this;
    this.next = undefined;
    return next?.byMember ?? this.isMembers(url);
  }

  /** Whose doing it is that the page goes there now: `type` as Chromium names it. */
  private isMembers(url: string, type = ""): boolean {
    const { asked, acts } = this;
    // The page still there may go on by itself before that.
    if (asked && sameAddress(asked.url, url)) {
      this.asked = undefined;
      return asked.byMember;
    }
    if (/^re(load|store)/.test(type)) return this.byMember;
    if (this.moving || type.startsWith("history")) return this.membersUrls.has(url);
    // Where the page goes by itself is of whoever led the tab to it.
    return acts !== "user" && (this.byMember || acts?.over === false);
  }

  /** Its title and icon as the page has them now, and as it changes them. */
  private watchHead(page: ChromePage): void {
    const { pages } = this;
    const isThere = (): boolean => this.live === page && this.pages === pages;
    const take = ({ title, favicon }: PageHead): void => {
      if (!isThere()) return;
      if (favicon) this.favicon = favicon;
      if (title !== undefined && title !== this.title) {
        this.title = title;
        this.options.onNavigated();
      }
      this.options.onChanged();
    };
    void pageHead(page, isThere, take).catch(() => undefined);
  }

  private async readHistory(page: ChromePage): Promise<Array<{ id: number }>> {
    const { currentIndex, entries } = await page.send<{ currentIndex: number; entries: Array<{ id: number; url: string; title: string }> }>("Page.getNavigationHistory");
    const first = entries[0]?.url === EMPTY_PAGE && entries.length > 1 ? 1 : 0;
    this.history = { back: currentIndex > first, forward: currentIndex < entries.length - 1 };
    if (this.live === page) {
      if (!this.problem) this.title ||= entries[currentIndex]?.title ?? "";
      this.options.onChanged();
    }
    return [entries[currentIndex - 1], entries[currentIndex + 1]].map((entry) => ({ id: entry?.id ?? -1 }));
  }

  private go(step: -1 | 1): void {
    const page = this.live;
    if (!page) return this.start();
    void this.readHistory(page).then(([back, forward]) => {
      if (step < 0 ? !this.history.back : !this.history.forward) return;
      return page.send("Page.navigateToHistoryEntry", { entryId: (step < 0 ? back : forward)!.id }, 0);
    }).catch(() => undefined);
  }

  /** A dev server's own certificate is self-signed; any other bad one is refused. */
  private answerCertificate(page: ChromePage, { eventId, errorType, requestURL }: { eventId: number; errorType: string; requestURL: string }): void {
    const local = isLocalAddress(requestURL);
    if (!local && this.coming) this.failure = errorType;
    void page.send("Security.handleCertificateError", { eventId, action: local ? "continue" : "cancel" }).catch(() => undefined);
  }

  private noteConsole(level: string, message: string, source = "", line = 0, at?: number): void {
    this.records.noteConsole({ level: level === "log" ? "info" : level === "verbose" ? "debug" : level, message, sourceId: source, lineNumber: line }, at);
  }

  private noteError({ timestamp, exceptionDetails }: { timestamp: number; exceptionDetails: any }): void {
    const id = `${timestamp} ${exceptionDetails.exceptionId}`;
    if (this.errorsTold.has(id)) return;
    this.errorsTold.add(id);
    const said = exceptionDetails.exception?.description ?? exceptionDetails.exception?.value;
    this.noteConsole("error", [exceptionDetails.text, said].filter(Boolean).join(" "), exceptionDetails.url, exceptionDetails.lineNumber + 1, timestamp);
  }

  private failAt(at: Led, failure: string): void {
    const reason = failure.replace(/^net::/, "");
    this.isAtNow(at);
    this.fail(loadProblem(reason, "The machine"), reason === NO_SIGN_IN);
  }

  private fail(problem: string, wantsSignIn = false): void {
    this.problem = problem;
    this.wantsSignIn = wantsSignIn;
    this.failure = undefined;
    this.options.onChanged();
  }

  /** Ends the page and keeps its address: the tab's next use starts it anew. */
  private dropPage(): void {
    const target = this.target();
    const page = this.live;
    this.live = undefined;
    this.page = undefined;
    this.opening = undefined;
    this.coming = undefined;
    this.asked = undefined;
    this.next = undefined;
    this.dialog = undefined;
    this.history = { back: false, forward: false };
    this.frames.clear();
    this.errorsTold.clear();
    this.isAtNow(target);
    this.title = target.title;
    this.endLoad();
    page?.close();
  }

  /** Where the tab is or is going to be: what the User is shown. */
  private target(): Opening {
    return this.opening ?? { url: this.url, title: this.title, byMember: this.byMember };
  }

  private tell(method: string, params?: Record<string, unknown>): void {
    void this.live?.send(method, params).catch(() => undefined);
  }

  private async applyLooks(page: ChromePage): Promise<void> {
    const looks = lookCommands({ viewport: this.viewport, colorScheme: this.colorScheme ?? this.options.colorScheme(), userAgent: this.options.userAgent });
    await Promise.all([this.applySize(page), ...looks.map(([method, params]) => page.send(method, params))]).catch(() => undefined);
  }

  private async applySize(page: ChromePage): Promise<void> {
    const { width, height, scale } = this.drawn();
    await page.send("Emulation.setDeviceMetricsOverride", {
      width, height, deviceScaleFactor: scale, mobile: this.viewport?.mobile === true, screenWidth: width, screenHeight: height
    }).catch(() => undefined);
  }
}

/** Chromium writes an address its own way, and without a sign-in. */
function sameAddress(one: string, other: string): boolean {
  const [a, b] = [one, other].map((url) => URL.canParse(url) ? withoutSignIn(new URL(url).href) : url);
  return a === b;
}

function isLocalAddress(url: string): boolean {
  try {
    return isLocalHost(new URL(url).hostname);
  } catch {
    return false;
  }
}
