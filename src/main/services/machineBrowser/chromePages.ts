import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isBrowserPageUrl } from "../../../shared/browser";
import { MACHINE_BROWSER_DOWNLOADS } from "../machineBrowserScripts";
import { WORKSHOP_ORIGIN } from "./workshop";
import { Chrome, ChromeMissing, type ChromeEvent, type ChromeLaunch, type ChromeStart } from "./chrome";

/** Its last page closed: Chrome is kept for the next one this long. */
const EMPTY_CLOSE_MS = 10_000;
const MEMORY_CHECK_MS = 2_000;
/** Below this part of the machine's memory the system stops answering before it ends anything. */
const MEMORY_LEFT_MIN = 0.05;
/** What a page may not do, and is not asked about: as the browser on the
 *  User's own computer, which allows full screen, copying and holding the pointer. */
const REFUSED_PERMISSIONS = [
  "geolocation", "notifications", "camera", "microphone", "midi", "clipboard-read", "background-sync", "idle-detection", "window-management", "local-fonts",
  "storage-access", "screen-wake-lock", "payment-handler", "accelerometer", "speaker-selection", "display-capture", "persistent-storage", "nfc",
  "local-network-access", "keyboard-lock"
];
const ONLY_PAGES = [{ type: "page" }, { exclude: true }];
/** Bit of a CDP input event's `modifiers`. */
const CTRL = 2;
const SHIFT = 8;

const NOTHING = { url: "", window: false };

/** One page of the machine's Chrome, through its own session. */
export class ChromePage {
  private listener: (event: ChromeEvent) => void = () => undefined;
  /** The page it opens next. `window`: with a size of its own, not a tab. */
  opens = NOTHING;

  constructor(private readonly chrome: Chrome, /** Its main frame's as well. */ readonly id: string, private readonly sessionId: string,
    private readonly sent: (page: ChromePage, method: string, params: Record<string, unknown>) => void) {
    chrome.onSession(sessionId, (event) => {
      this.noteWindow(event);
      this.listener(event);
    });
  }

  /** `timeoutMs`: 0 waits as long as the page is there. */
  send<T = any>(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    this.sent(this, method, params);
    return this.chrome.send<T>(method, params, this.sessionId, timeoutMs);
  }

  onEvent(listener: (event: ChromeEvent) => void): void {
    this.listener = listener;
  }

  /** A frame of another site has a session of its own. */
  frame(sessionId: string, listener: (event: ChromeEvent) => void): <T = any>(method: string, params?: Record<string, unknown>) => Promise<T> {
    this.chrome.onSession(sessionId, (event) => {
      this.noteWindow(event);
      listener(event);
    });
    return (method, params) => this.chrome.send(method, params, sessionId);
  }

  /** It was held back until it was listened to. */
  run(): Promise<unknown> {
    return this.send("Runtime.runIfWaitingForDebugger");
  }

  close(): void {
    // One that is still held back holds its opener back as well.
    void this.run().catch(() => undefined);
    void this.chrome.send("Target.closeTarget", { targetId: this.id }).catch(() => undefined);
  }

  /** A tab has a toolbar. */
  private noteWindow({ method, params }: ChromeEvent): void {
    if (method === "Page.windowOpen") this.opens = { url: params.url, window: !params.windowFeatures.includes("toolbar") };
  }
}

export interface ChromePagesDependencies {
  /** How Chrome starts now: with the User's settings. */
  start(): ChromeStart;
  /** Puts Chrome on a machine that has none. */
  install(): Promise<void>;
  launch?: ChromeLaunch;
  /** A page opened another one, which waits for its `run`. */
  opened(opener: ChromePage, page: ChromePage, options: { background: boolean; window: boolean }): void;
  closed(page: ChromePage): void;
  /** Chrome is gone with every page it had. `shortOfMemory`: closed so that
   *  the machine goes on. `afterMs`: how long it ran. */
  ended(options: { shortOfMemory: boolean; afterMs: number }): void;
  /** A page's download is in the Downloads folder, or did not get there. */
  saved(page: ChromePage | undefined, name: string, done: boolean): void;
  log(event: string, payload: Record<string, unknown>): void;
}

/** The machine's Chrome with the pages it has: it starts with the first one
 *  and closes after the last. */
export class ChromePages {
  /** The browser's own user agent. */
  userAgent = "";
  private readonly pages = new Map<string, ChromePage>();
  private readonly downloads = new Map<string, { page?: ChromePage; name: string }>();
  private running?: Promise<Chrome>;
  /** The one before, on its way out: the next starts after it. */
  private ending: Promise<unknown> = Promise.resolve();
  /** One page is made after another: the one that comes is the one asked for. */
  private making: Promise<unknown> = Promise.resolve();
  private asked = 0;
  private emptyTimer?: NodeJS.Timeout;
  /** The page that got a click or a key last, and whether what it opens stays behind it. */
  private used?: { page: ChromePage; behind: boolean };

  constructor(private readonly deps: ChromePagesDependencies) {}

  isRunning(): boolean {
    return this.running !== undefined;
  }

  /** A new empty page, which waits for its `run`. */
  async open(): Promise<ChromePage> {
    this.asked += 1;
    const made = this.making.then(async () => {
      const chrome = await this.started();
      const { targetId } = await chrome.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
      const page = this.pages.get(targetId);
      if (!page) throw new Error("The page closed as it opened.");
      return page;
    });
    this.making = made.catch(() => undefined);
    return made.finally(() => {
      this.asked -= 1;
      this.closeWhenEmpty();
    });
  }

  /** A page of the program's own, which may use the clipboard. */
  async openWorkshop(): Promise<ChromePage> {
    const page = await this.open();
    const chrome = await this.started();
    await Promise.all(["clipboard-read", "clipboard-write"].map((name) =>
      chrome.send("Browser.setPermission", { permission: { name }, setting: "granted", origin: WORKSHOP_ORIGIN })));
    return page;
  }

  /** Ends Chrome, its sign-ins written down first; the next one starts once
   *  `then` is done. */
  close(then?: () => Promise<void>): Promise<void> {
    clearTimeout(this.emptyTimer);
    const { running, ending } = this;
    this.running = undefined;
    const closed = ending.then(async () => {
      const chrome = await running?.catch(() => undefined);
      await chrome?.close();
      await then?.();
    });
    this.ending = closed.catch(() => undefined);
    return closed;
  }

  // ---------------------------------------------------------------------------

  private started(): Promise<Chrome> {
    if (!this.running) {
      const over = (): void => { if (this.running === running) this.running = undefined; };
      const running = this.running = this.start(over);
      running.catch(over);
    }
    return this.running;
  }

  private async start(over: () => void): Promise<Chrome> {
    await this.ending;
    const at = Date.now();
    const launch = (): Promise<Chrome> => Chrome.start(this.deps.start(), this.deps.launch);
    const chrome = await launch().catch(async (error: Error) => {
      if (!(error instanceof ChromeMissing)) throw error;
      await this.deps.install();
      return launch();
    });
    let shortOfMemory = false;
    const endedBefore = endedForMemory();
    const stopWatching = watchMemory(() => {
      shortOfMemory = true;
      this.deps.log("machine-browser.short-of-memory", { pages: this.pages.size });
      chrome.kill();
    });
    void chrome.gone.then(() => {
      stopWatching();
      over();
      this.pages.clear();
      this.downloads.clear();
      this.used = undefined;
      // The system may be quicker than the watch.
      const how = { shortOfMemory: shortOfMemory || endedForMemory() > endedBefore, afterMs: Date.now() - at };
      this.deps.log("machine-browser.ended", how);
      this.deps.ended(how);
    });
    try {
      await this.setUp(chrome);
    } catch (error) {
      chrome.kill();
      throw error;
    }
    this.deps.log("machine-browser.started", { ms: Date.now() - at });
    return chrome;
  }

  private async setUp(chrome: Chrome): Promise<void> {
    chrome.onEvent((event) => this.take(chrome, event));
    this.userAgent = (await chrome.send<{ userAgent: string }>("Browser.getVersion")).userAgent;
    // One this version does not know, it does not give either.
    await Promise.all(REFUSED_PERMISSIONS.map((name) => chrome.send("Browser.setPermission", { permission: { name }, setting: "denied" }).catch(() => undefined)));
    await chrome.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: MACHINE_BROWSER_DOWNLOADS, eventsEnabled: true });
    await chrome.send("Target.setDiscoverTargets", { discover: true, filter: ONLY_PAGES });
    await chrome.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: ONLY_PAGES });
  }

  private take(chrome: Chrome, { method, params }: ChromeEvent): void {
    switch (method) {
      case "Target.attachedToTarget": return this.attached(chrome, params);
      case "Target.targetDestroyed": {
        const page = this.pages.get(params.targetId);
        if (!page) return;
        this.pages.delete(params.targetId);
        this.deps.closed(page);
        this.closeWhenEmpty();
        return;
      }
      case "Browser.downloadWillBegin": {
        this.downloads.set(params.guid, { page: this.pages.get(params.frameId) ?? this.used?.page, name: params.suggestedFilename });
        return;
      }
      case "Browser.downloadProgress": {
        const download = this.downloads.get(params.guid);
        if (!download || params.state === "inProgress") return;
        this.downloads.delete(params.guid);
        this.deps.saved(download.page, params.filePath ? path.basename(params.filePath) : download.name, params.state === "completed");
      }
    }
  }

  private attached(chrome: Chrome, { sessionId, targetInfo }: { sessionId: string; targetInfo: { targetId: string; url: string; openerId?: string } }): void {
    const page = new ChromePage(chrome, targetInfo.targetId, sessionId, (used, method, params) => this.noteUse(used, method, params));
    this.pages.set(page.id, page);
    if (this.asked > 0 && !targetInfo.openerId && targetInfo.url === "about:blank") return;
    // A link opened behind the page does not say which page it was on.
    const opener = (targetInfo.openerId ? this.pages.get(targetInfo.openerId) : undefined) ?? this.used?.page;
    if (!opener) return page.close();
    const { url, window } = opener.opens;
    opener.opens = NOTHING;
    // One for another application has nothing to show.
    if (url && !isBrowserPageUrl(url) && !url.startsWith("blob:")) return page.close();
    this.deps.opened(opener, page, { background: this.used?.page === opener && this.used.behind, window });
  }

  private noteUse(page: ChromePage, method: string, params: Record<string, unknown>): void {
    if (method !== "Input.dispatchKeyEvent" && !(method === "Input.dispatchMouseEvent" && params.type === "mousePressed")) return;
    const modifiers = Number(params.modifiers ?? 0);
    this.used = { page, behind: params.button === "middle" || (modifiers & CTRL) !== 0 && (modifiers & SHIFT) === 0 };
  }

  private closeWhenEmpty(): void {
    clearTimeout(this.emptyTimer);
    if (this.pages.size > 0 || this.asked > 0 || !this.running) return;
    this.emptyTimer = setTimeout(() => {
      if (this.pages.size === 0 && this.asked === 0) void this.close();
    }, EMPTY_CLOSE_MS);
    this.emptyTimer.unref();
  }
}

/** How many programs the system ended since it started because no memory was left. */
function endedForMemory(): number {
  try {
    return Number(/^oom_kill (\d+)$/m.exec(readFileSync("/proc/vmstat", "utf8"))?.[1] ?? 0);
  } catch {
    return 0;
  }
}

/** Calls back once the machine is about to run out of memory. */
function watchMemory(short: () => void): () => void {
  const timer = setInterval(() => {
    void readFile("/proc/meminfo", "utf8").then((text) => {
      const kilobytes = (name: string): number => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0);
      if (kilobytes("MemAvailable") + kilobytes("SwapFree") >= kilobytes("MemTotal") * MEMORY_LEFT_MIN) return;
      clearInterval(timer);
      short();
    }).catch(() => undefined);
  }, MEMORY_CHECK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
