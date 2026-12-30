import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";
import { normalizeChatAgentPermissions } from "../../../shared/agentPermissions";
import type { BrowserTabState } from "../../../shared/browser";
import type { AppMcpActor } from "../appMcp";
import type { AppToolAnswer } from "../appMcp/handlerTypes";
import type { ChatBrowser, PageElsewhere } from "./chatBrowser";
import type { OpenOutcome, PageTab } from "./pageTab";
import { BrowserTools } from "./browserTools";
import { PageControl } from "./pageControl";
import { TabRecords } from "./tabRecords";

/** A tab whose page Chromium would draw: it keeps what is sent to it. */
class FakeTab implements PageTab {
  readonly records = new TabRecords();
  readonly sent: Array<{ method: string; params: Record<string, any> }> = [];
  problem?: string;
  page = 1;
  isLoading = false;
  /** What the page does when a command reaches it. */
  onSend: (method: string, params: Record<string, any>) => unknown = () => undefined;

  constructor(readonly id: string, public url: string) {}

  state(): BrowserTabState {
    return { id: this.id, url: this.url, title: "", loading: false, canGoBack: false, canGoForward: false, ...(this.problem ? { problem: this.problem } : {}) };
  }
  readRecords = async (): Promise<TabRecords> => this.records;
  pageUrl = (): string => this.url;
  isAt = (url: string): boolean => url === this.url;
  pageNumber = (): number => this.page;
  start = (): void => undefined;
  started = (): boolean => true;
  loading = (): boolean => this.isLoading;
  onScreen = (): boolean => false;
  takesInput = (): boolean => true;
  capture = async (): Promise<string | undefined> => undefined;
  waiting = false;
  waits = (): boolean => this.waiting;
  arrival = async (): Promise<void> => undefined;
  inputScale = (): number => 1;
  fileFrames = (): string[] => [];
  onCdp = (): (() => void) => () => undefined;
  async open(url: string): Promise<OpenOutcome> {
    this.go(url);
    return "shown";
  }
  reload(): void { this.go(this.url); }
  goBack = (): void => undefined;
  goForward = (): void => undefined;
  stop = (): void => undefined;
  restart = (): void => undefined;
  setViewport = (): void => undefined;
  setColorScheme = (): void => undefined;
  close = (): void => undefined;
  go(url: string): void {
    this.url = url;
    this.page += 1;
    this.problem = undefined;
  }
  async send(method: string, params: Record<string, any> = {}): Promise<any> {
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
  const controls = new Map<PageTab, PageControl>();
  const openers = new Map<string, string>();
  const elsewhere: PageElsewhere[] = [];
  const browser: ChatBrowser = {
    preferences: () => preferences,
    projectRoot: async () => tmpdir(),
    chatFolder: () => tmpdir(),
    tabs: () => tabs,
    elsewhere: () => elsewhere,
    activeTab: () => tabs[0],
    showsUsersPage: () => !openers.has(tabs[0]?.id ?? ""),
    openerOf: (tabId) => openers.get(tabId),
    setOpener: (tabId, by) => { openers.set(tabId, by); },
    selectTab: () => undefined,
    addTab: (_conversationId, url, { opener } = {}) => {
      const tab = new FakeTab(`member-${tabs.length + 1}`, url);
      tabs.push(tab);
      if (opener) openers.set(tab.id, opener);
      return tab;
    },
    closeTab: (_conversationId, id) => { tabs.splice(tabs.findIndex((tab) => tab.id === id), 1); },
    showPanel: (_conversationId, tabId) => { shown.push(tabId); },
    keepPicture: async () => undefined,
    devServers: {
      find: async () => ({ name: "web" }), isRunning: () => true, readLogs: () => "its output", failure: () => "It exited.",
      start: async () => ({ url: "http://localhost:3000/", ready: server.ready() })
    } as unknown as ChatBrowser["devServers"],
    control: (tab) => {
      const control = controls.get(tab) ?? new PageControl(tab);
      controls.set(tab, control);
      return control;
    }
  };
  const asked: string[] = [];
  const opened: string[] = [];
  const shown: string[] = [];
  const user = { answers: () => "deny" };
  const server = { ready: async () => true };
  const tools = new BrowserTools({
    browser,
    askUser: async (_actor, { input }) => {
      asked.push(String(input.url));
      return { behavior: user.answers(), message: "" };
    },
    allowedInChat: async () => (url) => url.startsWith("https://chat-allowed.dev/"),
    opened: (_actor, url) => { opened.push(url); },
    turnRuns: () => true,
    log: () => undefined
  });
  /** The page of a tab opens another one. */
  const popup = (from: FakeTab, tab: FakeTab): void => {
    tabs.push(tab);
    browser.control(from).pageOpened(tab);
  };
  return { tools, browser, tabs, elsewhere, preferences, asked, opened, shown, popup, user, server };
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

  // A file from outside the project, shown in a frame meanwhile.
  tab!.onSend = (method) => { if (method === "Input.dispatchKeyEvent") tab!.fileFrames = () => ["file:///etc/hosts"]; };
  await assert.rejects(type(), /shows a file from outside this chat's project/);
  assert.deepEqual(tab!.typed(), ["name", "name", "name"]);
});

test("a batch keeps what its steps gave before one failed, and ends when the User turns the browser off", async () => {
  const { tools, tabs, preferences, user, server, opened } = setUp(["https://allowed.dev/"]);
  const read = { tool: "app_browser_read", input: { what: "text" } };
  const malformed = await tools.call(member(), "app_browser_batch", { steps: [read, null, read] });
  assert.equal(malformed.failed, true);
  assert.match(words(malformed), /^1\. app_browser_read\nread\n2 failed: .*The step after it was not done\.$/s);

  tabs[0]!.onSend = (method) => { if (method === "Runtime.evaluate") preferences.membersMayUse = false; };
  const off = await tools.call(member(), "app_browser_batch", { steps: [read, read] });
  assert.equal(off.failed, true);
  assert.match(words(off), /2\. app_browser_read failed: User turned the browser off/);

  preferences.membersMayUse = true;
  tabs[0]!.onSend = (method) => { if (method === "Input.dispatchKeyEvent") preferences.membersMayUse = false; };
  await assert.rejects(tools.call(member(), "app_browser_computer", { action: "type", text: "one\ntwo" }), /User turned the browser off/);
  assert.deepEqual(tabs[0]!.typed(), ["one"], "an action that runs stops as well");

  preferences.membersMayUse = true;
  user.answers = () => { preferences.membersMayUse = false; return "allow"; };
  await assert.rejects(tools.call(member(), "app_browser_navigate", { url: "https://asked.dev/" }), /User turned the browser off/);
  assert.equal(tabs.length, 1, "nor does one start whose card was open");

  for (const up of [true, false]) {
    preferences.membersMayUse = true;
    server.ready = async () => { preferences.membersMayUse = false; return up; };
    await assert.rejects(tools.call(member(), "app_browser_servers", { action: "start", name: "web" }), /^Error: User turned the browser off/);
    assert.equal(tabs.length, 1, "nor does the page of a server that was still starting");
  }

  preferences.membersMayUse = true;
  tabs[0]!.open = async (url) => { tabs[0]!.go(url); preferences.membersMayUse = false; return "shown"; };
  await tools.call(member(), "app_browser_navigate", { url: "https://allowed.dev/late", tabId: "user-1" }).then(() => assert.fail("told"), (error: Error) => assert.match(error.message, /User turned the browser off/));
  assert.deepEqual(opened, [], "nor is a page told that came after it");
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

test("a member learns of the pages members opened on another device, by their site where it was not let, and uses none", async () => {
  const { tools, tabs, elsewhere, browser } = setUp();
  const list = async (): Promise<string> => words(await tools.call(member(), "app_browser_tabs", { action: "list" }));
  const nothing = "The browser has no tabs. Open a page with app_browser_navigate.";
  assert.equal(await list(), nothing);
  const there = { title: "Its title", device: "team-vm", connected: true, front: false };
  elsewhere.push({ ...there, id: "one", url: "https://allowed.dev/one", front: true }, { ...there, id: "two", url: "https://private.dev/reset?token=1", connected: false }, { ...there, id: "three", url: "file:///home/me/page.html" });
  const told = [
    "User also sees these tabs in this chat's browser. They are open on another device, so you cannot use them from here:",
    '- one: https://allowed.dev/one "Its title" (on team-vm; opened by a member there, in front)',
    "- two: a page of private.dev (on team-vm, which is not connected now; opened by a member there)",
    "- three: a page of team-vm (on team-vm; opened by a member there)"
  ].join("\n");
  assert.equal(await list(), `The browser has no tabs on the device you run on.\n\n${told}`);
  await assert.rejects(tools.call(member(), "app_browser_read", { what: "text" }), { message: `No page is open on the device you run on.\n\n${told}` });
  for (const action of ["select", "close"]) {
    await assert.rejects(tools.call(member(), "app_browser_tabs", { action, tabId: "one" }), { message: "Tab one is open on team-vm. User sees it in this chat's browser, but you cannot use it from here." });
  }
  await assert.rejects(tools.call(member(), "app_browser_navigate", { url: "https://allowed.dev/", tabId: "none" }), /There is no tab none/);

  await tools.call(member(), "app_browser_navigate", { url: "https://allowed.dev/own" });
  assert.equal(await list(), `- ${tabs[0]!.id}: https://allowed.dev/own (opened by you, in front)\n\n${told}`);
  // One of those there is in front: the page here is there to be named.
  browser.activeTab = () => undefined;
  await assert.rejects(tools.call(member("p2"), "app_browser_read", { what: "text" }), /Say which tab/);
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
  const { tools, tabs, opened, shown, popup } = setUp(["https://allowed.dev/"]);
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
  tab!.onSend = (method, { type }) => { if (type === "mouseReleased") popup(tab!, new FakeTab("popup", "https://allowed.dev/popup")); };
  assert.deepEqual(shown, [], "the panel does not come up for a page that goes on in its tab");
  assert.match(words(await click()), /new tab, tabId popup/);
  assert.equal(opened.at(-1), "https://allowed.dev/popup");
  assert.deepEqual(shown, ["popup"]);
  await tools.call(member(), "app_browser_tabs", { action: "close", tabId: "popup" });

  // One that answers only after the click is over gets its card then.
  const slow = new FakeTab("slow", "");
  let came = (): void => undefined;
  slow.arrival = () => new Promise((resolve) => { came = resolve; });
  tab!.onSend = (method, { type }) => { if (type === "mouseReleased") popup(tab!, slow); };
  await click();
  assert.equal(opened.at(-1), "https://allowed.dev/popup");
  slow.go("https://allowed.dev/slow");
  came();
  await new Promise(setImmediate);
  assert.equal(opened.at(-1), "https://allowed.dev/slow");
});

test("a tab someone else opened while a member acts is not the member's", async () => {
  const { tools, tabs, opened } = setUp(["https://allowed.dev/"]);
  tabs[0]!.onSend = (method, { type }) => { if (type === "mouseReleased") tabs.push(new FakeTab("of-user", "https://allowed.dev/user")); };
  const answer = await tools.call(member(), "app_browser_computer", { action: "left_click", coordinate: [5, 5] });
  assert.equal(words(answer), "Clicked.");
  assert.deepEqual(opened, []);
  await assert.rejects(tools.call(member(), "app_browser_tabs", { action: "close", tabId: "of-user" }), /opened by User/);
});

test("a tab the page opens is of the member whose click opened it, not of one that waits there", async () => {
  const { tools, tabs, popup } = setUp(["https://allowed.dev/"]);
  const [tab] = tabs;
  const waits = (id: string) => tools.call(member(id), "app_browser_computer", { action: "wait", seconds: 0.4 });
  const waiting = waits("p2");
  await new Promise((resolve) => setTimeout(resolve, 50));
  tab!.onSend = (_method, { type }) => { if (type === "mouseReleased") popup(tab!, new FakeTab("of-click", "https://allowed.dev/a")); };
  const clicked = tools.call(member("p1"), "app_browser_computer", { action: "left_click", coordinate: [5, 5] });
  const late = waits("p3");
  assert.match(words(await clicked), /tabId of-click/);
  // The User's own click, while both only wait.
  popup(tab!, new FakeTab("of-user", "https://allowed.dev/b"));
  assert.doesNotMatch([words(await waiting), words(await late)].join(), /new tab/);
  const list = words(await tools.call(member("p1"), "app_browser_tabs", { action: "list" }));
  assert.match(list, /of-click: .*opened by you.*\n.*of-user: .*opened by User/s);
});

test("a page the member was not let at tells it nothing, and gets no input meant for the one before", async () => {
  const { tools, tabs } = setUp(["https://allowed.dev/"]);
  const [tab] = tabs;
  let dialog = (_method: string, _params: object): void => undefined;
  tab!.onCdp = ((listener: typeof dialog) => { dialog = listener; return () => undefined; }) as unknown as typeof tab.onCdp;
  const alert = (message: string) => dialog("Page.javascriptDialogOpening", { type: "alert", message });
  tab!.onSend = (method, { type }) => {
    if (type !== "mouseReleased") return;
    alert("saved");
    tab!.go("https://bank.dev/");
    alert("code 1234");
  };
  const answer = words(await tools.call(member(), "app_browser_computer", { action: "left_click", coordinate: [5, 5] }));
  assert.match(answer, /saved/);
  assert.doesNotMatch(answer, /1234/);
  // Nor while the member opens another page in its place.
  tab!.onSend = () => undefined;
  tab!.open = async (url) => {
    alert("code 1234");
    tab!.go(url);
    alert("welcome");
    return "shown";
  };
  const opened = words(await tools.call(member(), "app_browser_navigate", { url: "https://allowed.dev/", tabId: "user-1" }));
  assert.match(opened, /welcome/);
  assert.doesNotMatch(opened, /1234/);

  // Enter sends the form, whose answer is on its way: the next line is not for whatever page comes.
  tab!.go("https://allowed.dev/");
  tab!.onSend = (method) => {
    if (method !== "Input.dispatchKeyEvent" || tab!.isLoading) return;
    tab!.isLoading = tab!.waiting = true;
    setTimeout(() => { tab!.go("https://bank.dev/"); tab!.isLoading = tab!.waiting = false; }, 300);
  };
  await assert.rejects(tools.call(member(), "app_browser_computer", { action: "type", text: "name\nsecret" }), /went to bank\.dev meanwhile/);
  assert.deepEqual(tab!.typed(), ["name"]);
});

test("a stopped call ends at once, though its page goes on loading", async () => {
  const { tools, tabs } = setUp(["https://allowed.dev/"]);
  const given = new AbortController();
  tabs[0]!.onSend = (method, { type }) => {
    if (type !== "mouseReleased") return;
    tabs[0]!.isLoading = true;
    setTimeout(() => given.abort(), 20);
  };
  const before = Date.now();
  await assert.rejects(tools.call(member(), "app_browser_computer", { action: "left_click", coordinate: [5, 5] }, given.signal), /aborted/);
  assert.ok(Date.now() - before < 1_000);
  // Nothing goes on looking at the page either.
  let looked = 0;
  tabs[0]!.loading = () => {
    looked += 1;
    return true;
  };
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(looked, 0);
});

test("what another site answered a page is read only with the User's leave for that site", async () => {
  const { tools, tabs, asked, user } = setUp(["https://allowed.dev/", "https://chat-allowed.dev/a", "https://private.dev/b"]);
  const [tab] = tabs;
  const request = (requestId: string, url: string) => tab!.records.noteNetwork("Network.requestWillBeSent", { requestId, request: { url, method: "GET" } });
  request("own", "https://allowed.dev/api");
  request("other", "https://bank.dev/me");
  tab!.onSend = (method) => method === "Network.getResponseBody" ? { body: "answer", base64Encoded: false } : undefined;
  const body = (requestId: string) => tools.call(member(), "app_browser_logs", { kind: "network", requestId });
  assert.equal(words(await body("own")), "answer");
  await assert.rejects(body("other"), /did not let you use bank\.dev/);
  assert.deepEqual(asked, ["https://bank.dev/me"]);
  // The page showed a file from outside the project while User answered.
  user.answers = () => { tab!.fileFrames = () => ["file:///etc/hosts"]; return "allow"; };
  const before = tab!.sent.length;
  await assert.rejects(body("other"), /shows a file from outside this chat's project/);
  assert.equal(tab!.sent.length, before, "nothing is sent to such a page");
  tab!.fileFrames = () => [];
  // Sent on to another address while its answer was read: the answer is that one's.
  tab!.onSend = (method) => {
    if (method !== "Network.getResponseBody") return undefined;
    request("own", "https://bank.dev/me");
    return { body: "secret", base64Encoded: false };
  };
  await assert.rejects(body("own"), /changed meanwhile/);

  request("leaves", "https://allowed.dev/bye?token=1");
  tab!.records.noteNetwork("Network.requestWillBeSent", { requestId: "next", loaderId: "2", request: { url: "https://next.dev/", method: "GET" } });
  tab!.records.noteNetwork("Page.frameNavigated", { frame: { loaderId: "2" } });
  assert.deepEqual(tab!.records.requests().map(({ id }) => id), ["next"], "what the page before asked for as it left is not the next one's");
  const document = (loaderId: string, frameId: string, url: string) =>
    tab!.records.noteNetwork("Network.requestWillBeSent", { requestId: loaderId, loaderId, frameId, type: "Document", request: { url, method: "GET" } });
  tab!.records.noteNetwork("Page.frameNavigated", { frame: { id: "main", loaderId: "2" } });
  document("3", "main", "https://bank.dev/file?token=1");
  document("4", "child", "https://allowed.dev/frame");
  assert.deepEqual(tab!.records.requests().map(({ id }) => id), ["next", "4"], "a page that never came is not one this page asked for");
  document("5", "main", "https://allowed.dev/came");
  tab!.records.noteNetwork("Network.responseReceived", { requestId: "5", response: { status: 200 } });
  tab!.records.noteNetwork("Page.frameNavigated", { frame: { id: "main", loaderId: "5" } });
  assert.deepEqual(tab!.records.requests().map(({ id, status }) => [id, status]), [["5", 200]]);

  // One that failed is not the page that came after it, which asked for nothing.
  const failed = new TabRecords();
  failed.noteNetwork("Network.requestWillBeSent", { requestId: "9", loaderId: "9", frameId: "main", type: "Document", request: { url: "https://bank.dev/", method: "GET" } });
  failed.noteNetwork("Network.loadingFailed", { requestId: "9", errorText: "net::ERR_ABORTED" });
  failed.came();
  assert.deepEqual(failed.requests(), []);

  // A tab's first page, of which Chromium does not tell that it came.
  const first = new TabRecords();
  const asks = (requestId: string, loaderId: string, frameId: string, type: string) =>
    first.noteNetwork("Network.requestWillBeSent", { requestId, loaderId, frameId, type, request: { url: "https://allowed.dev/", method: "GET" } });
  asks("page", "page", "main", "Document");
  first.ownFrame("main");
  assert.equal(first.requests().length, 0);
  first.came();
  asks("frame", "frame", "child", "Document");
  asks("api", "page", "main", "Fetch");
  assert.deepEqual(first.requests().map(({ id }) => id), ["page", "frame", "api"]);
  // Nor when that page asked for nothing (about:blank): a frame put in it is one of its requests.
  const blank = new TabRecords();
  blank.ownFrame("main");
  blank.came();
  blank.noteNetwork("Network.requestWillBeSent", { requestId: "f", loaderId: "f", frameId: "child", type: "Document", request: { url: "https://allowed.dev/", method: "GET" } });
  assert.deepEqual(blank.requests().map(({ id }) => id), ["f"]);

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
