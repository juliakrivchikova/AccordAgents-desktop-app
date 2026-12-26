import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import test, { type TestContext } from "node:test";
import type { MachineBrowserNews, MachineBrowserSettings } from "../../../shared/machineBrowser";
import type { PageViewAsk, PageViewNews } from "../../../shared/pageView";
import type { ViewRoom, ViewRoomOptions } from "../viewRoom";
import type { ChromeStart } from "./chrome";
import { MachineBrowser } from "./machineBrowser";

const CHAT = "chat";
const SETTINGS: MachineBrowserSettings = { keepCookies: true, membersMayUse: true, allowedSites: [], timeZone: "Europe/Berlin", languages: ["en"] };

type Command = { id: number; method: string; params: any; sessionId?: string };

/** Speaks Chrome's side of the pipe: pages come and go to addresses, and
 *  whatever else it is told it takes with nothing to say. */
class FakeChrome {
  readonly said: Command[] = [];
  readonly pages = new Map<string, string>();
  readonly child: ChildProcess;
  private readonly out = new PassThrough();
  private count = 0;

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

  goes(targetId: string, url: string): void {
    this.pages.set(targetId, url);
    this.event("Page.frameNavigated", { frame: { id: targetId, url } }, `at-${targetId}`);
  }

  close(targetId: string): void {
    if (this.pages.delete(targetId)) this.event("Target.targetDestroyed", { targetId });
  }

  private take(command: Command): void {
    this.said.push(command);
    const { id, method, params, sessionId } = command;
    const page = sessionId?.replace("at-", "");
    let result: unknown = {};
    switch (method) {
      case "Browser.getVersion": result = { userAgent: "Chrome" }; break;
      case "Browser.close": return this.end();
      case "Target.createTarget": result = { targetId: this.open(undefined, params.url) }; break;
      case "Target.closeTarget": this.close(params.targetId); break;
      case "Page.navigate": this.goes(page!, params.url); break;
      case "Page.getNavigationHistory": result = { currentIndex: 0, entries: [{ id: 1, url: this.pages.get(page!), title: "" }] }; break;
      // Its scripts never answer.
      case "Runtime.callFunctionOn": return;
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

async function machine(t: TestContext) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "machine-browser-"));
  const chromes: FakeChrome[] = [];
  const logs: unknown[] = [];
  const news: MachineBrowserNews[] = [];
  const seen: PageViewNews[] = [];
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
  const see = async (ask: PageViewAsk): Promise<void> => {
    await browser.ask({ type: "view" });
    room.onMessage(ask, Buffer.alloc(0));
  };
  return {
    browser, chromes, dataDir, logs, news, seen, see,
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

test("a deleted chat's pages close, and its tabs are forgotten", async (t) => {
  const { browser, chrome, dataDir, news, open } = await machine(t);
  await open("a", "https://a.example/");
  browser.forgetChat(CHAT);
  await until(() => chrome().pages.size === 0);
  assert.deepEqual(news.at(-1), { type: "chat", chat: { conversationId: CHAT, tabs: [] } });
  await browser.quit();
  assert.ok(!(await readFile(path.join(dataDir, "browser.json"), "utf8")).includes("a.example"));
});
