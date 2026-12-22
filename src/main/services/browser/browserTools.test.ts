import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";
import { normalizeChatAgentPermissions } from "../../../shared/agentPermissions";
import type { BrowserTabState } from "../../../shared/browser";
import type { AppMcpActor } from "../appMcp";
import type { AppToolAnswer } from "../appMcp/handlerTypes";
import type { BrowserService } from "./browserService";
import type { BrowserTab, OpenOutcome } from "./browserTab";
import { BrowserTools } from "./browserTools";
import { PageControl } from "./pageControl";
import { TabRecords } from "./tabRecords";

/** A tab whose page Chromium would draw: it keeps what is sent to it. */
class FakeTab {
  readonly records = new TabRecords();
  readonly sent: Array<{ method: string; params: Record<string, any> }> = [];
  problem?: string;
  page = 1;
  /** What the page does when a command reaches it. */
  onSend: (method: string, params: Record<string, any>) => unknown = () => undefined;

  constructor(readonly id: string, public url: string) {}

  state(): BrowserTabState {
    return { id: this.id, url: this.url, title: "", loading: false, canGoBack: false, canGoForward: false, ...(this.problem ? { problem: this.problem } : {}) };
  }
  pageUrl = (): string => this.url;
  pageNumber = (): number => this.page;
  started = (): boolean => true;
  onScreen = (): boolean => false;
  wasPainted = (): boolean => true;
  waits = (): boolean => false;
  inputScale = (): number => 1;
  fileFrames = (): string[] => [];
  onCdp = (): (() => void) => () => undefined;
  contents = () => ({ isLoadingMainFrame: () => false, navigationHistory: { canGoBack: () => false, canGoForward: () => false } });
  async open(url: string): Promise<OpenOutcome> {
    this.go(url);
    return "shown";
  }
  reload(): void { this.go(this.url); }
  go(url: string): void {
    this.url = url;
    this.page += 1;
    this.problem = undefined;
  }
  async send(method: string, params: Record<string, any> = {}): Promise<unknown> {
    this.sent.push({ method, params });
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    return this.onSend(method, params) ?? { result: { value: "read" } };
  }
  typed = (): string[] => this.sent.filter(({ method }) => method === "Input.insertText").map(({ params }) => params.text);
}

function setUp(urls: string[] = []) {
  const tabs = urls.map((url, index) => new FakeTab(`user-${index + 1}`, url));
  const preferences = { keepCookies: true, membersMayUse: true, allowedSites: ["allowed.dev"] };
  const controls = new Map<unknown, PageControl>();
  const browser = {
    preferences: () => preferences,
    projectRoot: async () => tmpdir(),
    chatFolder: () => tmpdir(),
    tabs: () => tabs,
    activeTab: () => tabs[0],
    addTab: (_conversationId: string, url: string) => {
      const tab = new FakeTab(`member-${tabs.length + 1}`, url);
      tabs.push(tab);
      return tab;
    },
    closeTab: (_conversationId: string, id: string) => { tabs.splice(tabs.findIndex((tab) => tab.id === id), 1); },
    showPanel: () => undefined,
    keepPicture: async () => undefined,
    control: (tab: unknown) => {
      if (!controls.has(tab)) controls.set(tab, new PageControl(tab as BrowserTab, () => undefined));
      return controls.get(tab);
    }
  } as unknown as BrowserService;
  const asked: string[] = [];
  const opened: string[] = [];
  const tools = new BrowserTools({
    browser,
    askUser: async (_actor, { input }) => {
      asked.push(String(input.url));
      return { behavior: "deny", message: "" };
    },
    allowedInChat: async () => (url) => url.startsWith("https://chat-allowed.dev/"),
    opened: (_actor, url) => { opened.push(url); },
    log: () => undefined
  });
  return { tools, tabs, preferences, asked, opened };
}

const member = (participantId = "p1"): AppMcpActor => ({
  conversationId: "c", participantId, runId: "r", agentMode: "default", runPermissions: normalizeChatAgentPermissions(undefined)
} as unknown as AppMcpActor);
const words = ({ parts }: AppToolAnswer): string => parts.map((part) => part.type === "text" ? part.text : "(picture)").join("\n");

test("what is typed stops where Enter led to another site, or where the call was given up", async () => {
  const { tools, tabs } = setUp(["https://allowed.dev/login"]);
  const [tab] = tabs;
  const type = (signal?: AbortSignal) => tools.call(member(), "app_browser_computer", { action: "type", text: "name\nsecret" }, signal);
  tab!.onSend = (method) => { if (method === "Input.dispatchKeyEvent") tab!.go("https://elsewhere.dev/"); };
  await assert.rejects(type(), /went to elsewhere\.dev meanwhile/);
  assert.deepEqual(tab!.typed(), ["name"]);

  tab!.go("https://allowed.dev/login");
  const given = new AbortController();
  tab!.onSend = (method) => { if (method === "Input.dispatchKeyEvent") given.abort(); };
  await assert.rejects(type(given.signal), /aborted/);
  assert.deepEqual(tab!.typed(), ["name", "name"]);
});

test("a batch keeps what its steps gave before one failed, and ends when the User turns the browser off", async () => {
  const { tools, tabs, preferences } = setUp(["https://allowed.dev/"]);
  const read = { tool: "app_browser_read", input: { what: "text" } };
  const malformed = await tools.call(member(), "app_browser_batch", { steps: [read, null, read] });
  assert.equal(malformed.failed, true);
  assert.match(words(malformed), /^1\. app_browser_read\nread\n2 failed: .*The step after it was not done\.$/s);

  tabs[0]!.onSend = () => { preferences.membersMayUse = false; };
  const off = await tools.call(member(), "app_browser_batch", { steps: [read, read] });
  assert.equal(off.failed, true);
  assert.match(words(off), /2\. app_browser_read failed: User turned the browser off/);
});

test("a member closes and takes over only tabs of its own", async () => {
  const { tools, tabs } = setUp(["https://allowed.dev/mine"]);
  await tools.call(member("p1"), "app_browser_navigate", { url: "https://allowed.dev/one" });
  const own = tabs[1]!.id;
  assert.match(words(await tools.call(member("p2"), "app_browser_tabs", { action: "list" })), /user-1: .*opened by User.*\n.*opened by another member/s);
  await assert.rejects(tools.call(member("p2"), "app_browser_tabs", { action: "close", tabId: own }), /opened by another member/);
  await assert.rejects(tools.call(member("p1"), "app_browser_tabs", { action: "close", tabId: "user-1" }), /opened by User/);
  await tools.call(member("p2"), "app_browser_navigate", { url: "https://allowed.dev/two" });
  assert.deepEqual(tabs.map(({ url }) => url), ["https://allowed.dev/mine", "https://allowed.dev/one", "https://allowed.dev/two"]);
  await tools.call(member("p1"), "app_browser_tabs", { action: "close", tabId: own });
  assert.equal(tabs.length, 2);
});

test("of a page that did not open a member learns only its site; one it may use it opens again", async () => {
  const { tools, tabs, asked } = setUp(["https://private.dev/reset?token=1"]);
  const [tab] = tabs;
  tab!.problem = "The page crashed.";
  const refused = await tools.call(member(), "app_browser_read", { what: "text" }).catch((error: Error) => error.message);
  assert.match(String(refused), /The page crashed\. \(private\.dev\)$/);
  await assert.rejects(tools.call(member(), "app_browser_navigate", { url: "reload" }), /did not let you use private\.dev/);
  assert.deepEqual(asked, ["https://private.dev/reset?token=1"]);
  tab!.url = "https://allowed.dev/x";
  assert.match(words(await tools.call(member(), "app_browser_navigate", { url: "reload" })), /Opened https:\/\/allowed\.dev\/x/);
});

test("a page a member's click led to gets its card, one of another site only once the member may use it", async () => {
  const { tools, tabs, opened } = setUp(["https://allowed.dev/"]);
  const [tab] = tabs;
  const click = () => tools.call(member(), "app_browser_computer", { action: "left_click", coordinate: [5, 5] });
  const read = () => tools.call(member(), "app_browser_read", { what: "text" });
  await read();
  assert.deepEqual(opened, [], "the User's own page is not one a member opened");
  tab!.onSend = (method, { type }) => { if (type === "mouseReleased") tab!.go("https://allowed.dev/next"); };
  await click();
  assert.deepEqual(opened, ["https://allowed.dev/next"]);

  tab!.onSend = (method, { type }) => { if (type === "mouseReleased") tab!.go("https://elsewhere.dev/"); };
  await click();
  await assert.rejects(read(), /did not let you use elsewhere\.dev/);
  assert.equal(opened.length, 1);

  tab!.go("https://allowed.dev/");
  tab!.onSend = (method, { type }) => { if (type === "mouseReleased") tabs.push(new FakeTab("popup", "https://allowed.dev/popup")); };
  assert.match(words(await click()), /new tab, tabId popup/);
  assert.equal(opened.at(-1), "https://allowed.dev/popup");
  await tools.call(member(), "app_browser_tabs", { action: "close", tabId: "popup" });
});

test("what another site answered a page is read only with the User's leave for that site", async () => {
  const { tools, tabs, asked } = setUp(["https://allowed.dev/", "https://chat-allowed.dev/a", "https://private.dev/b"]);
  const [tab] = tabs;
  const request = (requestId: string, url: string) => tab!.records.noteNetwork("Network.requestWillBeSent", { requestId, request: { url, method: "GET" } });
  request("own", "https://allowed.dev/api");
  request("other", "https://bank.dev/me");
  tab!.onSend = (method) => method === "Network.getResponseBody" ? { body: "answer", base64Encoded: false } : undefined;
  const body = (requestId: string) => tools.call(member(), "app_browser_logs", { kind: "network", requestId });
  assert.equal(words(await body("own")), "answer");
  await assert.rejects(body("other"), /did not let you use bank\.dev/);
  assert.deepEqual(asked, ["https://bank.dev/me"]);

  const list = words(await tools.call(member(), "app_browser_tabs", { action: "list" }));
  assert.match(list, /user-2: https:\/\/chat-allowed\.dev\/a/, "a site allowed for the chat is named before it is used");
  assert.match(list, /user-3: a page of private\.dev/);
});

test("a value out of its range is refused; one a client filled with null is left out", async () => {
  const { tools } = setUp(["https://allowed.dev/"]);
  const call = (tool: "app_browser_computer" | "app_browser_read" | "app_browser_logs" | "app_browser_navigate", input: object) => tools.call(member(), tool, input);
  await assert.rejects(call("app_browser_computer", { action: "key", text: "a", repeat: 1e9 }), /"repeat" must be from 1 to 100/);
  await assert.rejects(call("app_browser_computer", { action: "scroll", direction: "down", amount: 0 }), /"amount" must be from 1 to 10/);
  await assert.rejects(call("app_browser_read", { what: "text", maxChars: 1.5 }), /"maxChars" must be a whole number/);
  await assert.rejects(call("app_browser_logs", { kind: "network", requestId: "of-another-page" }), /made no request/);
  await assert.rejects(call("app_browser_navigate", { url: "two words" }), /not a page's address/);
  assert.equal(words(await call("app_browser_computer", { action: "scroll", direction: "down", coordinate: null, ref: null, amount: null })), "Scrolled down.");
});
