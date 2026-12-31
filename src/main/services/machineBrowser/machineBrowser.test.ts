import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import test, { type TestContext } from "node:test";
import type { MachineBrowserNews, MachineBrowserSettings, MachineTabCommand } from "../../../shared/machineBrowser";
import type { PageViewAsk, PageViewNews } from "../../../shared/pageView";
import type { ViewRoom, ViewRoomOptions } from "../viewRoom";
import type { ChromeEvent, ChromeStart } from "./chrome";
import type { ChromePage } from "./chromePages";
import { MachineBrowser } from "./machineBrowser";
import { PageGuard, type GuardTold } from "./pageGuard";

const CHAT = "chat";
const SETTINGS: MachineBrowserSettings = { keepCookies: true, membersMayUse: true, allowedSites: [], timeZone: "Europe/Berlin", languages: ["en"] };

type Command = { id: number; method: string; params: any; sessionId?: string };

/** Speaks Chrome's side of the pipe: pages come and go to addresses, and
 *  whatever else it is told it takes with nothing to say. */
class FakeChrome {
  readonly said: Command[] = [];
  /** What it does not answer yet, by a word of the command. */
  readonly holds = new Map<string, () => void>();
  private readonly held: string[] = [];
  /** What has the keyboard is out of sight. */
  unseen = false;
  /** Addresses with no page: a download, one nothing answers at, one whose certificate is refused, or one stopped on its way. */
  readonly without = new Map<string, "download" | "dead" | "refused" | "stopped">();
  /** What Back leads to. */
  past?: string;
  /** The pages it will open again by itself. */
  readonly retries = new Set<string>();
  /** Told to close, it tells of its pages and takes its time to be gone. */
  slow = false;
  readonly pages = new Map<string, string>();
  readonly child: ChildProcess;
  private readonly out = new PassThrough();
  private count = 0;
  private readonly errorPages = new Map<string, NodeJS.Timeout>();

  constructor(readonly start: ChromeStart) {
    let rest = "";
    const stdin = new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        const messages = `${rest}${chunk.toString("utf8")}`.split("\0");
        rest = messages.pop()!;
        for (const message of messages) this.take(JSON.parse(message) as Command);
        done();
      }
    });
    this.child = Object.assign(new EventEmitter(), { stdin, stdout: this.out, stderr: new PassThrough(), exitCode: null }) as unknown as ChildProcess;
    stdin.once("close", () => this.end());
  }

  end(): void {
    this.child.emit("exit", 0);
  }

  event(method: string, params: unknown, sessionId?: string): void {
    this.out.write(`${JSON.stringify({ method, params, sessionId })}\0`);
  }

  /** What a page's script or link opens. */
  open(openerId: string | undefined, url: string): string {
    const targetId = `page-${++this.count}`;
    this.pages.set(targetId, url);
    this.event("Target.attachedToTarget", { sessionId: `at-${targetId}`, targetInfo: { targetId, url, openerId } });
    return targetId;
  }

  /** `type`: what Chrome says of it as it starts. */
  goes(targetId: string, address: string, type = "differentDocument"): void {
    // The page of one that failed before comes before this one or not at all.
    clearTimeout(this.errorPages.get(targetId));
    this.starts(targetId, address, type);
    const [url, fragment] = address.split("#") as [string, string?];
    this.pages.set(targetId, url);
    this.event("Page.frameNavigated", { frame: { id: targetId, url, ...(fragment ? { urlFragment: `#${fragment}` } : {}) } }, `at-${targetId}`);
    this.event("Page.loadEventFired", {}, `at-${targetId}`);
  }

  starts(targetId: string, url: string, navigationType: string): string {
    const loaderId = `load-${++this.count}`;
    this.event("Page.frameStartedNavigating", { frameId: targetId, url, loaderId, navigationType }, `at-${targetId}`);
    return loaderId;
  }

  /** The page changes its own address. */
  rewrites(targetId: string, url: string): void {
    this.event("Page.navigatedWithinDocument", { frameId: targetId, url }, `at-${targetId}`);
  }

  close(targetId: string): void {
    this.loses(targetId);
    if (this.pages.delete(targetId)) this.event("Target.targetDestroyed", { targetId });
  }

  /** The page's process ends: on Linux said of a page that closes too. */
  private loses(targetId: string): void {
    this.event("Inspector.detached", { reason: "Render process gone." }, `at-${targetId}`);
  }

  /** The system ends it: of its pages it says only this. */
  terminated(): void {
    for (const id of this.pages.keys()) this.loses(id);
    this.end();
  }

  /** The error page of an address, which it opens again by itself unless it is stopped once that is there. */
  fails(targetId: string, url: string, settles = true): string {
    const loaderId = this.starts(targetId, url, "differentDocument");
    this.event("Network.loadingFailed", { requestId: loaderId, errorText: "net::ERR_CONNECTION_REFUSED" }, `at-${targetId}`);
    const comes = (): void => {
      this.event("Page.frameNavigated", { frame: { id: targetId, loaderId, url: "chrome-error://chromewebdata/", unreachableUrl: url } }, `at-${targetId}`);
      if (settles) setTimeout(() => {
        this.retries.add(targetId);
        this.event("Page.frameStoppedLoading", { frameId: targetId }, `at-${targetId}`);
      }, 10);
    };
    if (this.held.includes("error page")) this.holds.set("error page", comes);
    else this.errorPages.set(targetId, setTimeout(comes, 1));
    return loaderId;
  }

  /** A load that ends with no page: the one that was there stays. */
  endsWithNone(targetId: string, url: string, type = "differentDocument", refused = false): void {
    const requestId = this.starts(targetId, url, type);
    if (refused) this.event("Security.certificateError", { eventId: 1, errorType: "net::ERR_CERT_DATE_INVALID", requestURL: url }, `at-${targetId}`);
    this.event("Network.loadingFailed", { requestId, errorText: "net::ERR_ABORTED", canceled: true }, `at-${targetId}`);
    this.event("Page.frameStoppedLoading", { frameId: targetId }, `at-${targetId}`);
  }

  /** Commands with this word wait for an answer until it is called. */
  hold(word: string): () => void {
    this.held.push(word);
    return () => {
      this.held.splice(this.held.indexOf(word), 1);
      this.holds.get(word)?.();
      this.holds.delete(word);
    };
  }

  private take(command: Command): void {
    this.said.push(command);
    const word = this.held.find((item) => JSON.stringify(command).includes(item));
    if (word) this.holds.set(word, () => this.answer(command));
    else this.answer(command);
  }

  private answer(command: Command): void {
    const { id, method, params, sessionId } = command;
    const page = sessionId?.replace("at-", "");
    let result: unknown = {};
    switch (method) {
      case "Browser.getVersion": result = { userAgent: "Chrome" }; break;
      case "Browser.close":
        if (!this.slow) return this.end();
        for (const page of this.pages.keys()) this.close(page);
        setTimeout(() => this.end(), 700);
        return;
      case "Target.createTarget": result = { targetId: this.open(undefined, params.url) }; break;
      case "Target.closeTarget": this.close(params.targetId); break;
      case "Page.stopLoading": this.retries.delete(page!); break;
      case "Page.navigate": {
        const { href } = new URL(params.url);
        const none = this.without.get(href);
        if (none === "dead") {
          this.fails(page!, href);
          result = { errorText: "net::ERR_CONNECTION_REFUSED" };
        } else if (none) {
          this.endsWithNone(page!, href, undefined, none === "refused");
          result = { errorText: "net::ERR_ABORTED", isDownload: none === "download" };
        } else if (href.startsWith(`${this.pages.get(page!)}#`)) setImmediate(() => this.rewrites(page!, href.replace(/#:~:.*$/, "")));
        else {
          this.goes(page!, href);
          result = { loaderId: "load" };
        }
        break;
      }
      case "Page.getFrameTree": result = { frameTree: { frame: { id: page, url: this.pages.get(page!), loaderId: this.pages.get(page!) } } }; break;
      case "Page.getNavigationHistory": result = { currentIndex: this.past ? 1 : 0, entries: [this.past, this.pages.get(page!)].filter(Boolean).map((url, id) => ({ id, url, title: "" })) }; break;
      case "DOM.describeNode": result = { node: { frameId: page } }; break;
      case "DOM.getContentQuads": result = { quads: this.unseen ? [] : [[0, 0, 10, 0, 10, 10, 0, 10]] }; break;
      case "Page.getLayoutMetrics": result = { cssLayoutViewport: { clientWidth: 800, clientHeight: 600 } }; break;
      case "Runtime.callFunctionOn": result = { result: { value: true } }; break;
      case "Runtime.evaluate":
        // Nothing is copied, and its title and icon stay as they are.
        if (/^workshop\.changed|^\(\(told/.test(params.expression)) return;
        result = { result: {} };
    }
    this.out.write(`${JSON.stringify({ id, result, sessionId })}\0`);
  }
}

async function until(what: () => unknown): Promise<void> {
  for (let left = 200; !what(); left -= 1) {
    assert.ok(left > 0, `waited in vain for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** `before`: the folder of a program that ran there before. */
async function machine(t: TestContext, before?: string) {
  const dataDir = before ?? await mkdtemp(path.join(tmpdir(), "machine-browser-"));
  const chromes: FakeChrome[] = [];
  const logs: unknown[] = [];
  const news: MachineBrowserNews[] = [];
  const seen: PageViewNews[] = [];
  const broken = { chrome: false };
  let room!: Pick<ViewRoomOptions, "onMessage" | "onPeer">;
  const browser = new MachineBrowser({
    dataDir, projectRoot: async () => dataDir, chatFolder: () => dataDir, supported: () => true,
    tell: (told) => { news.push(told); return true; },
    openViewRoom: async (handlers) => {
      room = handlers;
      return { send: (body: PageViewNews) => seen.push(body), close: () => undefined } as unknown as ViewRoom;
    },
    log: (...entry) => logs.push(entry),
    launch: (start) => {
      if (broken.chrome) throw new Error("no browser came");
      const chrome = new FakeChrome(start);
      chromes.push(chrome);
      return chrome.child;
    },
    askHelper: async () => undefined
  });
  browser.apply(SETTINGS);
  t.after(async () => {
    await browser.quit();
    await rm(dataDir, { recursive: true, force: true });
  });
  const see = async (ask: PageViewAsk, bytes = ""): Promise<void> => {
    await browser.ask({ type: "view" });
    room.onMessage(ask, Buffer.from(bytes));
  };
  const tell = (command: MachineTabCommand, tabId = "a"): Promise<unknown> => browser.ask({ type: "tab", conversationId: CHAT, tabId, command });
  return {
    browser, broken, chromes, dataDir, logs, news, seen, see, tell,
    chrome: () => chromes.at(-1)!,
    urls: () => browser.tabs(CHAT).map((tab) => tab.pageUrl()),
    watch: (tabId: string, view = 1) => see({ type: "watch", view, conversationId: CHAT, tabId, width: 800, height: 600, scale: 2, video: false }),
    open: async (id: string, url: string) => {
      await browser.ask({ type: "new-tab", conversationId: CHAT, tabId: id, url });
      await until(() => chromes.at(-1) && [...chromes.at(-1)!.pages.values()].includes(url));
    }
  };
}

test("what the User types reaches the page she looks at, and is in no log, news or file", async (t) => {
  const { browser, chrome, dataDir, logs, news, seen, see, watch, open } = await machine(t);
  await open("a", "https://a.example/");
  await watch("a");
  const secret = "hunter2";
  for (const text of secret) await see({ type: "input", input: { type: "key", down: true, key: text, code: "", keyCode: 0, location: 0, repeat: false, modifiers: 0, text } });
  await see({ type: "input", input: { type: "text", text: `${secret}!` } });
  await until(() => chrome().said.some(({ method }) => method === "Input.insertText"));
  assert.equal(chrome().said.filter(({ method }) => method === "Input.dispatchKeyEvent").map(({ params }) => params.text).join(""), secret);
  assert.ok(browser.inUse());
  await browser.quit();
  const files = await readdir(dataDir, { recursive: true, withFileTypes: true });
  assert.ok(files.some((file) => file.isFile()));
  for (const file of files) if (file.isFile()) assert.ok(!(await readFile(path.join(file.parentPath, file.name), "utf8")).includes(secret), file.name);
  assert.ok(!JSON.stringify([logs, news, seen]).includes(secret));
});

test("a tab she looks at before it is there is shown once it comes", async (t) => {
  const { chrome, watch, open } = await machine(t);
  await watch("late");
  await open("late", "https://late.example/");
  await until(() => chrome().said.some(({ method }) => method === "Page.startScreencast"));
});

test("a page's sign-in window is a tab that belongs to it; one for another application is none", async (t) => {
  const { browser, chrome, news, watch, open, urls } = await machine(t);
  await open("a", "https://a.example/");
  await watch("a");
  const [page] = chrome().pages.keys();
  chrome().event("Page.windowOpen", { url: "https://login.example/", windowFeatures: ["popup"] }, `at-${page}`);
  const popup = chrome().open(page, "https://login.example/");
  await until(() => browser.tabs(CHAT).length === 2);
  chrome().goes(popup, "https://login.example/");
  await until(() => urls()[1] === "https://login.example/");
  const told = () => news.filter((item) => item.type === "chat").at(-1)!.chat.tabs;
  await until(() => told()[1]?.windowOf === "a");
  chrome().close(popup);
  await until(() => told().length === 1);

  chrome().event("Page.windowOpen", { url: "mailto:a@b.example", windowFeatures: [] }, `at-${page}`);
  const mail = chrome().open(page, "about:blank");
  await until(() => !chrome().pages.has(mail));
  assert.equal(browser.tabs(CHAT).length, 1);
  // A link opened behind the page says nothing of itself: it is not that one,
  // and it may be there before the page was listened to.
  await browser.tabs(CHAT)[0]!.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "middle" });
  chrome().open(undefined, "https://behind.example/");
  await until(() => urls()[1] === "https://behind.example/");
});

test("a browser that does not start is told in the tab, and ends nothing", async (t) => {
  const { browser, broken, tell } = await machine(t);
  broken.chrome = true;
  await browser.ask({ type: "new-tab", conversationId: CHAT, tabId: "a", url: "https://a.example/" });
  const problem = () => browser.tabs(CHAT)[0]!.state().problem;
  for (const command of [{ type: "reload" }, { type: "open", address: "https://b.example/" }] satisfies MachineTabCommand[]) {
    await until(problem);
    await tell(command);
    assert.equal(problem(), undefined);
  }
  await until(problem);
  broken.chrome = false;
  await tell({ type: "reload" });
  await until(() => browser.tabs(CHAT)[0]!.pageUrl() === "https://b.example/" && !problem());
});

test("what follows a paste waits for it, and each step of a time reaches its field", async (t) => {
  const { chrome, see, seen, watch, open } = await machine(t);
  await open("a", "https://a.example/");
  await watch("a");
  await until(() => chrome().said.some(({ params }) => params.expression?.includes("globalThis.workshop")));
  const written = chrome().hold("workshop.put");
  await see({ type: "input", input: { type: "paste", text: "large" } });
  await see({ type: "input", input: { type: "text", text: "after" } });
  await new Promise((resolve) => setTimeout(resolve, 700));
  const inserted = () => chrome().said.filter(({ method }) => method.startsWith("Input.")).map(({ params }) => params.commands?.[0] ?? params.text).filter(Boolean);
  assert.deepEqual(inserted(), []);
  written();
  await until(() => inserted().length === 2);
  assert.deepEqual(inserted(), ["paste", "after"]);

  const [page] = chrome().pages.keys();
  const field = { type: "picker", picker: { kind: "time", place: { x: 0, y: 0, width: 1, height: 1 }, value: "", fontSize: 12, rtl: false } };
  chrome().event("Runtime.bindingCalled", { name: "accordagentsTold", payload: JSON.stringify(field), executionContextId: 1 }, `at-${page}`);
  const told = () => seen.find((news) => news.type === "picker");
  await until(told);
  for (const value of ["10:00", "10:30"]) await see({ type: "picked", id: told()!.picker.id, value });
  await until(() => chrome().said.filter(({ params }) => params.expression?.startsWith("accordagentsPick")).length === 2);

  // She may pick from suggestions that change under her hand; they go with their page.
  const suggest = (text: string): void => chrome().event("Runtime.bindingCalled", { name: "accordagentsTold", payload: JSON.stringify({ ...field, picker: { ...field.picker, kind: "suggestions", options: [{ text }] } }), executionContextId: 1 }, `at-${page}`);
  const suggestions = () => seen.flatMap((news) => news.type === "picker" && news.picker.kind === "suggestions" ? [news.picker.id] : []);
  suggest("Apple");
  await until(() => suggestions().length === 1);
  suggest("Apricot");
  await until(() => suggestions().length === 2);
  await see({ type: "picked", id: suggestions()[0]!, value: "Apple" });
  await until(() => chrome().said.some(({ params }) => params.expression === `accordagentsPick("Apple")`));
  chrome().goes(page!, "https://b.example/");
  await until(() => seen.some((news) => news.type === "suggestions-over"));
});

test("the page she looks at opens again after Chrome ended, but not over and over", async (t) => {
  const { browser, chromes, watch, open } = await machine(t);
  await open("a", "https://a.example/");
  await watch("a");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60_000 });
  chromes[0]!.end();
  await until(() => chromes[1]?.pages.size);
  await until(() => [...chromes[1]!.pages.values()][0] === "https://a.example/");
  chromes[1]!.end();
  await until(() => browser.tabs(CHAT)[0]!.state().problem);
  assert.equal(chromes.length, 2);
  await browser.ask({ type: "tab", conversationId: CHAT, tabId: "a", command: { type: "reload" } });
  await until(() => chromes[2]?.pages.size);
});

test("sign-ins that are not kept start empty with the program and stay while it runs", async (t) => {
  const { browser, chromes, open } = await machine(t);
  await open("a", "https://a.example/");
  for (const keepCookies of [false, true, false]) {
    browser.apply({ ...SETTINGS, keepCookies });
    await browser.tabs(CHAT)[0]!.send("Page.enable");
  }
  assert.deepEqual(chromes.map(({ start }) => start.profile), ["kept", "fresh", "kept", "temporary"]);
});

test("a page a member opened while the computer was away is told of as they meet, also by the program started again", async (t) => {
  const { browser, dataDir, news, open } = await machine(t);
  await open("a", "https://a.example/");
  browser.showPanel(CHAT, "a");
  news.length = 0;
  const openedAt = (from: MachineBrowser): unknown => {
    from.greet();
    const told = news.at(-1)!;
    return told.type === "chats" && told.chats[0]?.tabs[0]?.openedAt;
  };
  const told = openedAt(browser);
  assert.equal(typeof told, "number");
  await browser.quit();
  assert.equal(openedAt(new MachineBrowser({
    dataDir, projectRoot: async () => dataDir, chatFolder: () => dataDir, supported: () => true, tell: (item) => { news.push(item); return true; },
    openViewRoom: async () => { throw new Error("nobody looks"); }, log: () => undefined
  })), told);
});

test("whose a page is goes by who led the tab to it: a member, or the User", async (t) => {
  const { browser, chrome, news, open, see, tell, watch } = await machine(t);
  await open("a", "https://hers.example/");
  const tab = browser.tabs(CHAT)[0]!;
  const control = browser.control(tab);
  const [target] = chrome().pages.keys();
  const membersPage = (): unknown => {
    browser.greet();
    const told = news.at(-1)!;
    return told.type === "chats" && told.chats[0]!.tabs[0]!.membersPage;
  };
  const at = async (url: string, how: () => unknown = () => chrome().goes(target!, url)): Promise<unknown> => {
    await how();
    await until(() => tab.pageUrl() === url);
    return membersPage();
  };
  const clicks = (): number => chrome().said.filter(({ params }) => params?.type === "mousePressed").length;
  const click = async (): Promise<void> => {
    const before = clicks();
    await see({ type: "input", input: { type: "mouse", action: "down", x: 1, y: 1, button: 0, buttons: 1, clicks: 1, modifiers: 0 } });
    await until(() => clicks() > before);
  };
  const act = (then: () => unknown): Promise<unknown> => control.acting(async () => { await control.runCode("1"); await then(); }, { refusal: () => undefined, hears: () => true });
  await until(() => tab.pageUrl());
  assert.equal(membersPage(), false);

  // What a member did on her page ends with its action: she loads it again, or it goes on by itself.
  // A look at it leads nowhere.
  await act(() => undefined);
  assert.equal(await at("https://hers.example/", () => chrome().goes(target!, "https://hers.example/", "reload")), false);
  await act(() => undefined);
  assert.equal(await at("https://hers.example/later"), false);
  await control.acting(async () => {
    await control.scroll({ x: 1, y: 1 }, 0, 10);
    await at("https://hers.example/#read", () => chrome().rewrites(target!, "https://hers.example/#read"));
  }, { refusal: () => undefined, hears: () => true });
  assert.equal(membersPage(), false);
  // Her page stays while a member's address is on its way, and when that has no page to show.
  browser.showPanel(CHAT, "a");
  const answer = chrome().hold("file.zip");
  const opened = tab.open("https://files.example/file.zip");
  assert.equal(membersPage(), true);
  await until(() => chrome().holds.size);
  // It goes on meanwhile, which changes nothing about where the tab is going.
  assert.equal(await at("https://hers.example/inbox", () => chrome().rewrites(target!, "https://hers.example/inbox")), true);
  chrome().starts(target!, "https://files.example/file.zip", "differentDocument");
  chrome().without.set("https://files.example/file.zip", "download");
  answer();
  await opened;
  assert.equal(membersPage(), false);

  // She clicks while a member's page is on its way: it is a member's still, and so is where it goes by itself.
  await watch("a");
  const slow = chrome().hold("slow.example");
  const coming = tab.open("https://slow.example/");
  await click();
  assert.equal(await at("https://slow.example/", async () => { slow(); await coming; }), true);
  assert.equal(await at("https://slow.example/start"), true);
  assert.equal(await at("https://slow.example/start#top", () => chrome().rewrites(target!, "https://slow.example/start#top")), true);
  await click();
  assert.equal(await at("https://slow.example/start", () => chrome().goes(target!, "https://slow.example/start", "reload")), true);
  await click();
  assert.equal(await at("https://slow.example/account"), false);
  assert.equal(await at("https://slow.example/start", () => chrome().goes(target!, "https://slow.example/start", "historyDifferentDocument")), true);
  assert.equal(await at("https://app.example/", () => tab.open("https://app.example/#/board")), true);
  assert.equal(await at("https://hers.example/", () => tell({ type: "open", address: "https://hers.example/" })), false);
  assert.equal(await at("https://app.example/", () => chrome().goes(target!, "https://app.example/#/board", "historyDifferentDocument")), true);
  // An app that changes its address in place: hers after her click, a member's again after a member's.
  await click();
  const app = (part: string, how = "sameDocument") => at(`https://slow.example/${part}`, () => {
    chrome().starts(target!, `https://slow.example/${part}`, how);
    chrome().rewrites(target!, `https://slow.example/${part}`);
  });
  assert.equal(await app("#hers"), false);
  await act(() => app("#board"));
  assert.equal(membersPage(), true);
  assert.equal(await app("#hers", "historySameDocument"), false);
  assert.equal(await app("#board", "historySameDocument"), true);
  assert.equal(await at("https://other.example/", () => tell({ type: "open", address: "https://other.example" })), false);
  assert.equal(await at("https://slow.example/", () => chrome().goes(target!, "https://slow.example/#board", "historyDifferentDocument")), true);

  // The same address again, of her own.
  assert.equal(await at("https://slow.example/", () => tell({ type: "open", address: "https://slow.example/" })), false);
  assert.equal(await at("https://slow.example/account"), false);
  // She opens another address while a member's action goes on.
  await act(async () => {
    await at("https://bank.example/", () => tell({ type: "open", address: "https://bank.example/" }));
    assert.equal(await at("https://bank.example/account"), false);
  });
  // A member's click leads on from there, to a page that is never quite loaded too.
  chrome().event("Page.frameStartedLoading", { frameId: target }, `at-${target}`);
  await act(() => at("https://slow.example/help"));
  assert.equal(membersPage(), true);
  // A page that does not come is of whoever asked for it.
  assert.equal(await at("https://hers.example/", () => tell({ type: "open", address: "https://hers.example/" })), false);
  const never = chrome().hold("dead.example");
  void tab.open("https://dead.example/").catch(() => undefined);
  await until(() => chrome().holds.has("dead.example"));
  chrome().end();
  await until(() => !tab.started());
  assert.deepEqual([tab.state().url, membersPage()], ["https://dead.example/", true]);
  never();
});

test("a page that did not open says why until one comes, whatever ends with no page meanwhile", async (t) => {
  const { browser, chrome, open, tell } = await machine(t);
  await open("a", "https://a.example/");
  const tab = browser.tabs(CHAT)[0]!;
  const [target] = chrome().pages.keys();
  const shows = (): unknown => [tab.state().url, /^Nothing answers/.test(tab.state().problem ?? "")];
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));
  for (const url of ["https://dead.example/", "https://dead.example/again"]) chrome().without.set(url, "dead");
  chrome().without.set("https://files.example/file.zip", "download").set("https://slow.example/", "stopped");
  await tell({ type: "open", address: "https://dead.example" });
  await until(() => tab.state().problem);
  await settled();
  // Chrome is told not to try it again by itself; one that does all the same finds nothing.
  assert.equal(chrome().retries.size, 0);
  chrome().endsWithNone(target!, "https://dead.example/", "reload");
  await settled();
  assert.deepEqual(shows(), ["https://dead.example", true]);
  for (const url of ["https://files.example/file.zip", "https://slow.example/"]) {
    assert.equal(await tab.open(url), "none");
    await settled();
    assert.deepEqual(shows(), ["https://dead.example", true]);
  }
  // On its way back she stops it.
  const requestId = chrome().starts(target!, "https://a.example/", "historyDifferentDocument");
  await until(() => !tab.state().problem);
  chrome().event("Network.loadingFailed", { requestId, errorText: "net::ERR_ABORTED", canceled: true }, `at-${target}`);
  chrome().event("Page.frameStoppedLoading", { frameId: target }, `at-${target}`);
  await until(() => tab.state().problem);
  // Another that does not open either; and at last one that does.
  await tell({ type: "open", address: "https://dead.example/again" });
  await until(() => tab.state().problem && tab.state().url === "https://dead.example/again");
  chrome().without.clear();
  await tell({ type: "reload" });
  await until(() => !tab.state().problem && !tab.state().loading && tab.pageUrl() === "https://dead.example/again");
  chrome().endsWithNone(target!, "https://a.example/");
  await settled();
  assert.deepEqual(shows(), ["https://dead.example/again", false]);
  // Back from one that did not open, while another was on its way.
  await tell({ type: "open", address: "https://a.example/" });
  chrome().without.set("https://dead.example/", "dead").set("https://slow.example/", "stopped");
  await tell({ type: "open", address: "https://dead.example/" });
  await until(() => tab.state().problem);
  await settled();
  const answer = chrome().hold("slow.example");
  await tell({ type: "open", address: "https://slow.example/" });
  await until(() => chrome().holds.size);
  answer();
  chrome().starts(target!, "https://a.example/", "historyDifferentDocument");
  await settled();
  chrome().event("Page.frameNavigated", { frame: { id: target, url: "https://a.example/" } }, `at-${target}`);
  await settled();
  assert.deepEqual(shows(), ["https://a.example/", false]);
});

test("a page that did not open gives way to the next one asked for, and to nothing the page before it does", async (t) => {
  const { browser, chrome, open, tell } = await machine(t);
  await open("a", "https://a.example/");
  const tab = browser.tabs(CHAT)[0]!;
  const [target] = chrome().pages.keys();
  const shows = (): unknown => [tab.state().url, tab.state().problem !== undefined];
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));
  // The page before one whose certificate was refused is there still, and writes its own address on.
  chrome().without.set("https://expired.example/", "refused").set("https://dead.example/", "dead");
  const refuse = chrome().hold("expired.example");
  await tell({ type: "open", address: "https://expired.example/" });
  await until(() => chrome().holds.size);
  chrome().past = "https://a.example/";
  chrome().rewrites(target!, "https://a.example/#2");
  await until(() => tab.pageUrl() === "https://a.example/#2" && tab.state().canGoBack);
  assert.deepEqual(shows(), ["https://expired.example/", false]);
  refuse();
  await until(() => tab.state().problem);
  chrome().rewrites(target!, "https://a.example/#3");
  await settled();
  assert.deepEqual(shows(), ["https://expired.example/", true]);
  chrome().starts(target!, "https://a.example/#1", "historySameDocument");
  chrome().rewrites(target!, "https://a.example/#1");
  await until(() => !tab.state().problem);
  assert.deepEqual(shows(), ["https://a.example/#1", false]);
  // An address within that page, which Chrome tells of without the text to look for.
  await tell({ type: "open", address: "https://expired.example/" });
  await until(() => tab.state().problem);
  await tell({ type: "open", address: "https://a.example/#:~:text=word" });
  await settled();
  assert.deepEqual([shows(), tab.state().loading], [["https://a.example/", false], false]);
  // She opens another as a member's one fails: the error page of that one comes, and settles, on the way.
  const next = async (): Promise<() => void> => {
    const [answer, errorPage] = ["next.example", "error page"].map((word) => chrome().hold(word)) as [() => void, () => void];
    void tab.open("https://dead.example/");
    await until(() => tab.state().problem);
    await tell({ type: "open", address: "https://next.example/" });
    await until(() => chrome().holds.has("next.example"));
    errorPage();
    await until(() => chrome().retries.size);
    await settled();
    assert.deepEqual([shows(), chrome().retries.size], [["https://next.example/", false], 1]);
    return answer;
  };
  (await next())();
  await until(() => tab.pageUrl() === "https://next.example/");
  await settled();
  assert.deepEqual([shows(), tab.membersPage()], [["https://next.example/", false], false]);
  chrome().retries.clear();
  const answer = await next();
  chrome().without.set("https://next.example/", "download");
  answer();
  await until(() => tab.state().problem);
  await settled();
  assert.deepEqual([shows(), tab.membersPage(), chrome().retries.size], [["https://dead.example/", true], true, 0]);
  assert.match(tab.state().problem!, /^Nothing answers/);
  // Of two that fail with a download in between, whose end comes before the second one's error page.
  chrome().without.set("https://dead.example/2", "dead");
  const errorPage = chrome().hold("error page");
  void tab.open("https://dead.example/2");
  assert.equal(await tab.open("https://next.example/"), "none");
  errorPage();
  await settled();
  assert.deepEqual(shows(), ["https://dead.example/2", true]);
  assert.match(tab.state().problem!, /^Nothing answers/);
  // Forward where there is no page, as another is stopped.
  const requestId = chrome().starts(target!, "https://a.example/", "differentDocument");
  await until(() => !tab.state().problem);
  const history = chrome().hold("getNavigationHistory");
  await tell({ type: "forward" });
  chrome().event("Network.loadingFailed", { requestId, errorText: "net::ERR_ABORTED", canceled: true }, `at-${target}`);
  chrome().event("Page.frameStoppedLoading", { frameId: target }, `at-${target}`);
  await settled();
  history();
  await until(() => tab.state().problem);
  // Back, pressed as soon as she reads that, also before the error page is there: Chrome is not told to stop then.
  await settled();
  const late = chrome().hold("error page");
  const stops = (): number => chrome().said.filter(({ method }) => method === "Page.stopLoading").length;
  void tab.open("https://dead.example/");
  await until(() => tab.state().problem);
  const before = stops();
  await tell({ type: "back" });
  await until(() => chrome().said.at(-1)!.method === "Page.navigateToHistoryEntry");
  late();
  await settled();
  assert.equal(stops(), before);
  chrome().fails(target!, "https://dead.example/", false);
  await settled();
  await tell({ type: "back" });
  chrome().event("Page.frameStoppedLoading", { frameId: target }, `at-${target}`);
  await until(() => chrome().said.at(-1)!.method === "Page.navigateToHistoryEntry");
  await settled();
  assert.equal(chrome().said.at(-1)!.method, "Page.navigateToHistoryEntry");
  // Back to a page Chrome still has whole: it says that it stopped loading before that page is there.
  chrome().starts(target!, "https://a.example/", "historyDifferentDocument");
  chrome().event("Page.frameStoppedLoading", { frameId: target }, `at-${target}`);
  await until(() => !tab.state().problem);
  await settled();
  assert.deepEqual(shows(), ["https://dead.example/", false]);
});

test("tabs and their addresses outlive the program, however slowly its Chrome closes", async (t) => {
  const { browser, chrome, chromes, dataDir, open, tell, watch } = await machine(t);
  await open("a", "https://a.example/");
  await open("b", "https://b.example/");
  const page = [...chrome().pages.keys()].at(-1)!;
  await open("c", "https://c.example/");
  await browser.ask({ type: "new-tab", conversationId: CHAT, tabId: "closed", url: "https://closed.example/" });
  await tell({ type: "close" }, "closed");
  await watch("a");
  const written = async (url: string): Promise<void> => {
    for (let left = 100; !(await readFile(path.join(dataDir, "browser.json"), "utf8").catch(() => "")).includes(url); left -= 1) {
      assert.ok(left > 0, `${url} was not written`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  // Where a tab is counts also when that did not come, or not yet; not where one with a page may go.
  chrome().fails(page, "https://dead.example/");
  await written("https://dead.example/");
  const answer = chrome().hold("slow.example");
  await tell({ type: "open", address: "https://slow.example/file.zip" }, "c");
  await browser.ask({ type: "new-tab", conversationId: CHAT, tabId: "d", url: "" });
  await tell({ type: "open", address: "https://slow.example/" }, "d");
  await written("https://slow.example/");
  // Of one on its way Chrome says that it will not come.
  chrome().without.set("https://slow.example/", "download");
  setTimeout(answer, 50);
  chrome().slow = true;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60_000 });
  await browser.quit();
  assert.equal(chromes.length, 1);
  const tabs = [["a", "https://a.example/"], ["b", "https://dead.example/"], ["c", "https://c.example/"], ["d", "https://slow.example/"]];
  const after = await machine(t, dataDir);
  assert.deepEqual(after.browser.tabs(CHAT).map((tab) => [tab.id, tab.state().url]).sort(), tabs);
  // One that goes without a word is not started again for the page she looks at.
  await after.watch("a");
  await until(() => after.chromes.length && [...after.chrome().pages.values()].includes("https://a.example/"));
  t.mock.timers.setTime(Date.now() + 60_000);
  await after.browser.quit();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(after.chromes.length, 1);
  assert.equal((await machine(t, dataDir)).browser.tabs(CHAT).length, 4);
});

test("Chrome that is ended takes no tab along, a page that closes does, alone", async (t) => {
  const { browser, chrome, chromes, open, urls, watch } = await machine(t);
  await open("a", "https://a.example/");
  await open("b", "https://b.example/");
  await watch("a");
  const [page] = chrome().pages.keys();
  const popup = chrome().open(page, "https://login.example/");
  await until(() => browser.tabs(CHAT).length === 3);
  chrome().close(popup);
  await until(() => browser.tabs(CHAT).length === 2);
  await open("c", "https://c.example/");
  assert.equal(chromes.length, 1);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60_000 });
  chrome().terminated();
  await until(() => chromes.length === 2);
  await browser.ask({ type: "tab", conversationId: CHAT, tabId: "c", command: { type: "reload" } });
  for (const url of ["https://a.example/", "https://c.example/"]) await until(() => [...chrome().pages.values()].includes(url));
  assert.deepEqual(urls().sort(), ["https://a.example/", "https://b.example/", "https://c.example/"]);
  // Nor does one that is closed for another storage, whose pages go while the next one has its own.
  chrome().slow = true;
  browser.apply({ ...SETTINGS, keepCookies: false });
  await until(() => chromes.length === 3 && [...chrome().pages.values()].includes("https://a.example/"));
  assert.equal(urls().length, 3);
  assert.ok(!chrome().said.some(({ method }) => method === "Browser.close"));
});

test("a tab of an earlier start keeps its address when what is opened in it has no page", async (t) => {
  const first = await machine(t);
  await first.open("a", "https://a.example/");
  await first.browser.quit();
  const { browser, chrome, chromes, open, tell } = await machine(t, first.dataDir);
  const tab = browser.tabs(CHAT)[0]!;
  await open("b", "https://b.example/");
  chrome().without.set("https://files.example/file.zip", "download");
  assert.equal(await tab.open("https://files.example/file.zip"), "none");
  // Its page opens in place of the one that was none.
  await until(() => tab.pageUrl() === "https://a.example/");
  // So it does when Chrome is gone while that one is on its way: it is opened again, and is none.
  chrome().hold("file.zip");
  void tab.open("https://files.example/file.zip");
  await until(() => chrome().holds.size);
  chrome().terminated();
  await until(() => !tab.started());
  assert.equal(tab.state().url, "https://files.example/file.zip");
  await tell({ type: "reload" });
  await until(() => chromes.length === 2);
  chrome().without.set("https://files.example/file.zip", "download");
  await until(() => tab.pageUrl() === "https://a.example/");
  // One asked for while its page is set up is opened once, in place of its own.
  await browser.quit();
  const early = await machine(t, first.dataDir);
  const begun = early.browser.tabs(CHAT).find(({ id }) => id === "a")!;
  await early.open("e", "https://e.example/");
  const setUp = early.chrome().hold("setOverrideCertificateErrors");
  begun.start();
  await until(() => early.chrome().holds.size);
  const replaced = begun.open("https://files.example/file.zip");
  await early.tell({ type: "open", address: "https://b.example/2" });
  setUp();
  assert.equal(await replaced, "replaced");
  await until(() => begun.pageUrl() === "https://b.example/2");
  assert.deepEqual(early.chrome().said.filter(({ method }) => method === "Page.navigate").map(({ params }) => params.url), ["https://e.example/", "https://b.example/2"]);
  await early.tell({ type: "open", address: "https://a.example/" });
  await until(() => begun.pageUrl() === "https://a.example/");
  // A page dropped as it is set up, for another storage, opens nothing any more.
  const setUpAgain = early.chrome().hold("setOverrideCertificateErrors");
  const dropped = early.browser.tabs(CHAT).find(({ id }) => id === "b")!;
  dropped.start();
  await until(() => early.chrome().holds.size);
  early.chrome().slow = true;
  setUpAgain();
  early.browser.apply({ ...SETTINGS, keepCookies: false });
  dropped.start();
  await until(() => early.chromes.length === 2 && dropped.pageUrl() === "https://b.example/");
  assert.ok(!early.chromes[0]!.said.some(({ method, params }) => method === "Page.navigate" && params.url === "https://b.example/"));
  // One stopped on its way says that it is not there, and is opened again by Reload.
  await early.browser.quit();
  const again = await machine(t, first.dataDir);
  const stopped = again.browser.tabs(CHAT).find(({ id }) => id === "a")!;
  await again.open("c", "https://c.example/");
  again.chrome().without.set("https://a.example/", "stopped");
  stopped.start();
  await stopped.send("Page.enable");
  await stopped.arrival();
  assert.deepEqual([stopped.state().url, stopped.state().loading], ["https://a.example/", false]);
  assert.match(stopped.state().problem ?? "", /^The page did not open/);
  again.chrome().without.clear();
  await again.tell({ type: "reload" });
  await until(() => !stopped.state().problem && stopped.pageUrl() === "https://a.example/");
  // An address that is a download by now is no page's.
  await again.browser.quit();
  const last = await machine(t, first.dataDir);
  await last.open("d", "https://d.example/");
  last.chrome().without.set("https://a.example/", "download");
  const gone = last.browser.tabs(CHAT).find(({ id }) => id === "a")!;
  gone.start();
  await until(() => gone.state().url === "");
  assert.deepEqual([gone.state().problem, gone.state().loading], [undefined, false]);
});

test("a deleted chat's pages close, and its tabs are forgotten", async (t) => {
  const { browser, chrome, dataDir, news, open, watch } = await machine(t);
  await open("a", "https://a.example/");
  await watch("a");
  browser.forgetChat(CHAT);
  await until(() => chrome().pages.size === 0);
  assert.deepEqual(news.at(-1), { type: "chat", chat: { conversationId: CHAT, tabs: [] } });
  browser.greet();
  assert.deepEqual(news.at(-1), { type: "chats", chats: [] });
  await browser.quit();
  assert.ok(!(await readFile(path.join(dataDir, "browser.json"), "utf8")).includes("a.example"));
});

test("what she gives a page stands on the machine as it was, and nowhere else; it goes with its tab", async (t) => {
  const { browser, chrome, dataDir, seen, see, watch, open } = await machine(t);
  await open("a", "https://a.example/");
  await watch("a");
  const give = (id: number, name: string, bytes = ""): Promise<void> => see({ type: "file", id, index: 0, name }, bytes);
  await see({ type: "drop", id: -1, at: { x: 1, y: 2 } });
  for (const name of ["Trip/", "Trip/empty/"]) await give(-1, name);
  await give(-1, "Trip/days/1.txt", "one ");
  // What she types after a paste waits for its file, which comes beside the folder.
  await see({ type: "paste-files", id: -2, text: "Notes" });
  await see({ type: "input", input: { type: "text", text: "after" } });
  await give(-2, "Notes/note.txt", "note");
  // Her picture of the page begins again.
  await watch("a", 2);
  await give(-1, "Trip/days/1.txt", "two");
  await give(-1, "Trip/../../../../out.txt", "out");
  // Longer than Linux takes, in bytes.
  await give(-1, `Trip/${"я".repeat(200)}.txt`, "long");
  await see({ type: "files", id: -1, count: 1 });
  const dropped = () => chrome().said.find(({ params }) => params.type === "drop")?.params.data.files as string[] | undefined;
  await until(dropped);
  const done = () => chrome().said.map(({ method, params }) => method === "Input.insertText" ? params.text : params.type === "drop" || method === "DOM.setFileInputFiles" ? path.basename((params.data ?? params).files[0]) : undefined).filter(Boolean);
  assert.deepEqual(done(), ["Trip"]);
  await see({ type: "files", id: -2, count: 1 });
  await until(() => done().includes("after"));
  // The files, the text the page left to the browser, and what she typed.
  assert.deepEqual(done(), ["Trip", "Notes", "Notes", "after"]);
  chrome().unseen = true;
  await see({ type: "drag", at: { x: 1, y: 2 } });
  await see({ type: "paste-files", id: -6 });
  await give(-6, "far.txt", "x");
  await see({ type: "files", id: -6, count: 1 });
  await until(() => done().at(-1) === "far.txt");
  // Files that were over the page meanwhile come over it anew.
  await see({ type: "drag", at: { x: 3, y: 4 } });
  await until(() => chrome().said.some(({ params }) => params.type === "dragEnter" && params.x === 3));

  const [trip] = dropped()!;
  assert.equal(await readFile(path.join(trip!, "days/1.txt"), "utf8"), "one two");
  assert.deepEqual((await readdir(trip!)).sort(), ["days", "empty", "out.txt", `${"я".repeat(125)}.txt`]);
  assert.ok(trip!.startsWith(dataDir));
  await see({ type: "drop", id: -4, at: { x: 1, y: 2 } });
  await give(-4, "private.txt", "x");
  chrome().goes([...chrome().pages.keys()][0]!, "https://b.example/");
  await see({ type: "files", id: -4, count: 1 });
  const given = () => seen.filter((news) => news.type === "given").map(({ id, failed }) => [id, failed]);
  await until(() => given().length === 4);
  assert.deepEqual(given(), [[-1, undefined], [-2, undefined], [-6, undefined], [-4, "page"]]);
  // She pastes a file and opens another page before it is here: the page takes her keys again.
  await see({ type: "paste-files", id: -5, text: "late.txt" });
  await until(() => chrome().said.filter(({ method }) => method === "DOM.describeNode").length === 2);
  chrome().goes([...chrome().pages.keys()][0]!, "https://a.example/");
  await see({ type: "input", input: { type: "text", text: "again" } });
  await until(() => done().includes("again"));
  await see({ type: "drop", id: -3, at: { x: 1, y: 2 } });
  for (let left = 20; left > 0; left -= 1) await give(-3, `Late/${left}.txt`, "x");
  await until(() => seen.some((news) => news.type === "kept" && news.id === -3));
  browser.forgetChat(CHAT);
  await until(() => !existsSync(trip!));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(await readdir(path.dirname(path.dirname(trip!))), []);
  assert.ok(!JSON.stringify(chrome().said).includes("private.txt"));
});

test("a list in a frame only the keyboard came to opens where the frame is, whatever sites are around it", async () => {
  const told: GuardTold[] = [];
  /** By its session: what Chrome knows of the frames it holds. The far one is another site's; the inner one is in it. */
  const known: Record<string, Record<string, [x: number, y: number]>> = { page: { far: [30, 50] }, "at-far": { inner: [5, 7] } };
  const send = (session: string) => async (method: string, params: any = {}): Promise<any> => {
    switch (method) {
      case "Runtime.evaluate": return { result: { objectId: "inner" } };
      case "DOM.describeNode": return { node: { frameId: params.objectId } };
      case "DOM.getFrameOwner": return { backendNodeId: known[session]![params.frameId]! };
      case "DOM.getBoxModel": return { model: { content: params.backendNodeId } };
    }
    return {};
  };
  let hear!: (event: ChromeEvent) => void;
  const page = { id: "main", send: send("page"), frame: (session: string, listener: typeof hear) => { hear = listener; return send(session); } } as unknown as ChromePage;
  const guard = new PageGuard(page, (news) => told.push(news));
  guard.take({ method: "Target.attachedToTarget", params: { sessionId: "at-far", targetInfo: { targetId: "far" } } });
  const say = (executionContextId: number, news: object): void => hear({ method: "Runtime.bindingCalled", params: { name: "accordagentsTold", payload: JSON.stringify(news), executionContextId } });
  say(1, { type: "picker", picker: {} });
  await until(() => told.length);
  assert.deepEqual(told[0]!.type === "picker" && told[0]!.origin, { x: 35, y: 57 });
  // One she left for this list has nothing to say of it.
  say(2, { type: "suggestions-over" });
  assert.equal(told.length, 1);
  say(1, { type: "suggestions-over" });
  assert.equal(told.length, 2);
});
