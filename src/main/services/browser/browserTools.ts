import { setTimeout as delay } from "node:timers/promises";
import { effectiveChatAgentPermissionsForProvider, normalizeChatAgentMode, normalizeChatAgentPermissions } from "../../../shared/agentPermissions";
import { BROWSER_VIEWPORT_PRESETS, browserPageAddress, browserSite, type BrowserViewport } from "../../../shared/browser";
import {
  APP_BROWSER_BATCH_TOOL, APP_BROWSER_COMPUTER_TOOL, APP_BROWSER_FILL_TOOL, APP_BROWSER_LOGS_TOOL, APP_BROWSER_NAVIGATE_TOOL, APP_BROWSER_READ_TOOL,
  APP_BROWSER_RESIZE_TOOL, APP_BROWSER_SCRIPT_TOOL, APP_BROWSER_SERVERS_TOOL, APP_BROWSER_TABS_TOOL, APP_BROWSER_UPLOAD_TOOL, isAppBrowserTool,
  type AppBrowserToolName
} from "../../../shared/appMcpToolContracts";
import type { AppMcpActor } from "../appMcp";
import type { AppBrowserTools, AppToolAnswer, AppToolPart } from "../appMcp/handlerTypes";
import { resolveRepoFile } from "../repoFile";
import { abortable } from "./abortable";
import type { ChatBrowser } from "./chatBrowser";
import { readAddress, readViewport } from "./browserRequests";
import { boolean, fields, finite, given, oneOf, optional, string, whole, within, type Fields } from "./inputFields";
import { clickModifiers } from "./keyPresses";
import { devServerCommandLine, type DevServerConfig } from "./launchConfig";
import { MemberAccess, memberKey, turnKey, type MemberAccessDependencies } from "./memberAccess";
import { LOAD_WAIT_MS, NOT_ANSWERED, type PageControl, type PagePoint } from "./pageControl";
import type { PageTab } from "./pageTab";
import { consoleLines, cutText, elsewhereText, goneText, lastLines, requestLines, scriptValueText, siteName, tabElsewhere, tabLine } from "./toolTexts";

const DEFAULT_LOG_LINES = 50;
const FOUND_ELEMENTS_MAX = 20;
/** One tick of a wheel, in the page's pixels. */
const WHEEL_TICK = 100;
const WAIT_MAX_SECONDS = 30;
const WAIT_POLL_MS = 200;
/** A server that builds before it answers is waited for this long, then left to go on. */
const SERVER_WAIT_MS = 120_000;
/** A page draws itself for a moment after it has loaded. */
const PICTURE_DELAY_MS = 1_000;
/** A page narrower than this is shown as a phone's. */
const TABLET_WIDTH = BROWSER_VIEWPORT_PRESETS.tablet.width;

const CLICKS = {
  left_click: { button: "left", count: 1 },
  right_click: { button: "right", count: 1 },
  double_click: { button: "left", count: 2 },
  triple_click: { button: "left", count: 3 }
} as const;
const COMPUTER_ACTIONS = [
  "screenshot", "zoom", "left_click", "right_click", "double_click", "triple_click", "hover", "left_click_drag", "scroll", "scroll_to", "type", "key", "wait"
] as const;

/** One call as it runs: who asked, where, and until when it is waited for. */
interface Call {
  actor: AppMcpActor;
  input: Fields;
  /** The folder the chat works in. */
  root: string;
  signal?: AbortSignal;
}

/** A page the member may act on. */
interface Page {
  tab: PageTab;
  control: PageControl;
}

export interface BrowserToolsDependencies extends Pick<MemberAccessDependencies, "askUser" | "allowedInChat" | "turnRuns"> {
  browser: ChatBrowser;
  /** A page a member opened, for the reply it is writing. */
  opened(actor: AppMcpActor, url: string): void;
  log(event: string, payload: Record<string, unknown>): void;
}

function say(text: string): AppToolPart[] {
  return [{ type: "text", text }];
}

function point(value: unknown, name: string): PagePoint {
  if (!Array.isArray(value) || value.length !== 2) throw new Error(`"${name}" must be [x, y].`);
  return { x: finite(value[0], name), y: finite(value[1], name) };
}

/** The app_browser_* tools of a chat's members, over the browser the User
 *  sees (browserService.ts). */
export class BrowserTools implements AppBrowserTools {
  private readonly access: MemberAccess;
  /** The tab each member used last. */
  private readonly lastTabs = new Map<string, string>();
  /** The address each tab's card in the chat names. */
  private readonly cards = new WeakMap<PageTab, string>();
  /** Tabs a member's click or key took to a page without a card yet, each with whose turn it was. */
  private readonly led = new WeakMap<PageTab, string>();

  constructor(private readonly deps: BrowserToolsDependencies) {
    const { askUser, allowedInChat, turnRuns } = deps;
    this.access = new MemberAccess({ offered: () => this.offered(), allowedSites: () => deps.browser.preferences().allowedSites, askUser, allowedInChat, turnRuns });
  }

  offered(): boolean {
    return this.deps.browser.preferences().membersMayUse;
  }

  async call(actor: AppMcpActor, toolName: AppBrowserToolName, request: unknown, signal?: AbortSignal): Promise<AppToolAnswer> {
    const call: Call = { actor, input: fields(request ?? {}), root: await this.rootOf(actor), signal };
    await this.access.readChatLeaves(actor);
    if (toolName === APP_BROWSER_BATCH_TOOL) return this.batch(call);
    return { parts: await this.run(toolName, call), failed: false };
  }

  /** The folder the member works in, as its own commands do (runPathForParticipant). */
  private async rootOf(actor: AppMcpActor): Promise<string> {
    const { repoRead } = effectiveChatAgentPermissionsForProvider(undefined, normalizeChatAgentMode(actor.agentMode), normalizeChatAgentPermissions(actor.runPermissions));
    return repoRead ? this.deps.browser.projectRoot(actor.conversationId) : this.deps.browser.chatFolder(actor.conversationId);
  }

  private async run(toolName: Exclude<AppBrowserToolName, typeof APP_BROWSER_BATCH_TOOL>, call: Call): Promise<AppToolPart[]> {
    call.signal?.throwIfAborted();
    this.access.requireOffered();
    switch (toolName) {
      case APP_BROWSER_SERVERS_TOOL: return this.servers(call);
      case APP_BROWSER_TABS_TOOL: return this.tabs(call);
      case APP_BROWSER_NAVIGATE_TOOL: return this.navigate(call);
      case APP_BROWSER_READ_TOOL: return this.onPage(call, (page) => this.read(call, page));
      case APP_BROWSER_COMPUTER_TOOL: return this.onPage(call, (page) => this.computer(call, page));
      case APP_BROWSER_FILL_TOOL: return this.onPage(call, (page) => this.fill(call, page));
      case APP_BROWSER_SCRIPT_TOOL: return this.onPage(call, (page) => this.script(call, page));
      case APP_BROWSER_LOGS_TOOL: return this.logs(call, await this.atPage(call));
      case APP_BROWSER_RESIZE_TOOL: return this.onPage(call, (page) => this.resize(call, page));
      case APP_BROWSER_UPLOAD_TOOL: return this.onPage(call, (page) => this.upload(call, page));
    }
  }

  // --- dev servers -----------------------------------------------------------

  private async servers(call: Call): Promise<AppToolPart[]> {
    const { devServers } = this.deps.browser;
    const { root, input } = call;
    const action = oneOf(input.action, ["list", "start", "stop", "logs"], "action");
    if (action === "list") {
      const { configPath, problem, servers } = await devServers.list(root);
      // What runs is told whatever became of the file.
      if (problem && servers.length === 0) throw new Error(problem);
      if (!configPath && servers.length === 0) return say("The project has no .claude/launch.json, so it lists no dev servers.");
      return say([problem, JSON.stringify(servers, null, 2)].filter(Boolean).join("\n\n"));
    }
    const name = string(input.name, "name");
    if (action === "start" && root !== await this.deps.browser.projectRoot(call.actor.conversationId)) {
      // The User's panel, where she would stop it, has the servers of the chat's project.
      throw new Error("You have no access to this chat's project, so you start no servers in it.");
    }
    if (action === "start") return this.startServer(call, await devServers.find(root, name));
    // One that runs outlives its entry in the file.
    if (!devServers.known(root, name)) await devServers.find(root, name);
    if (action === "stop") {
      await devServers.stop(root, name);
      return say(`Stopped "${name}".`);
    }
    const search = optional(input.search, "search", string)?.toLowerCase();
    const lines = devServers.readLogs(root, name).split("\n").filter((line) => line.trim() && (!search || line.toLowerCase().includes(search)));
    return say(lastLines(lines, optional(input.lines, "lines", whole(1)) ?? DEFAULT_LOG_LINES) || "It wrote nothing.");
  }

  private async startServer(call: Call, server: DevServerConfig): Promise<AppToolPart[]> {
    const { devServers } = this.deps.browser;
    const { actor, root, signal } = call;
    const command = devServerCommandLine(server, root);
    if (command && !devServers.isRunning(root, server.name)) {
      await this.access.requireCommand(actor, command, `Start the dev server ${server.name} (${command})`, signal);
    }
    const { url, ready } = await devServers.start(root, server);
    // Given up on, it goes on: it stops from the User's list, by its name here, or with the app.
    const up = await abortable(Promise.race([ready, delay(SERVER_WAIT_MS, "starting" as const, { ref: false })]), signal);
    this.access.requireOffered();
    const output = up === true ? "" : lastLines(devServers.readLogs(root, server.name).trim().split("\n"), DEFAULT_LOG_LINES);
    if (up === "starting") {
      return say([`"${server.name}" runs, but nothing answers at ${url} yet. Read its logs in a while, then open the page.`, output].filter(Boolean).join("\n\n"));
    }
    if (!up) throw new Error([`"${server.name}" did not start. ${devServers.failure(root, server.name) ?? "It was stopped."}`, output].filter(Boolean).join("\n\n"));
    return this.openPage(call, url, this.tabForServer(call, url));
  }

  // --- tabs ------------------------------------------------------------------

  private async tabs(call: Call): Promise<AppToolPart[]> {
    const { browser } = this.deps;
    const { input, actor: { conversationId } } = call;
    const action = oneOf(input.action, ["list", "new", "select", "close"], "action");
    switch (action) {
      case "list": {
        const front = browser.activeTab(conversationId);
        const states = browser.tabs(conversationId).map((tab) => ({ ...tab.state(), front: tab === front, opener: this.openerOf(call, tab) }));
        const lines = states.map((state) => tabLine({ ...state, known: this.access.mayUse(call.actor, state.url, call.root) }));
        return say(lines.length ? [lines.join("\n"), this.elsewhere(call)].filter(Boolean).join("\n\n") : this.nothingHere(call, "The browser has no tabs", "Open a page with app_browser_navigate."));
      }
      case "new": {
        const address = optional(input.url, "url", readAddress);
        if (address) return this.openPage(call, pageAddress(address));
        const tab = this.newTab(call, "");
        return say(`Opened an empty tab, tabId ${tab.id}.`);
      }
      case "select": {
        const tab = this.tabById(call, string(input.tabId, "tabId"));
        browser.selectTab(conversationId, tab.id);
        this.lastTabs.set(memberKey(call.actor), tab.id);
        return say(`Tab ${tab.id} is in front.`);
      }
      case "close": {
        const tab = this.tabById(call, string(input.tabId, "tabId"));
        if (!this.isOwn(call, tab)) throw new Error(`This tab was opened by ${this.openerOf(call, tab)}: leave it open.`);
        browser.closeTab(conversationId, tab.id);
        return say(`Closed tab ${tab.id}.`);
      }
    }
  }

  /** The pages members opened on other devices, in words; empty without any. */
  private elsewhere({ actor, root }: Call): string {
    const pages = this.deps.browser.elsewhere(actor.conversationId).map((page) => ({ ...page, known: this.access.mayUse(actor, page.url, root) }));
    return pages.length ? elsewhereText(pages) : "";
  }

  /** Nothing is open here: `advice` what to do, unless User has pages of other devices before her. */
  private nothingHere(call: Call, nothing: string, advice: string): string {
    const elsewhere = this.elsewhere(call);
    return elsewhere ? `${nothing} on the device you run on.\n\n${elsewhere}` : `${nothing}. ${advice}`;
  }

  private tabById(call: Call, tabId: string): PageTab {
    const { browser } = this.deps;
    const { conversationId } = call.actor;
    const tab = browser.tabs(conversationId).find((item) => item.id === tabId);
    if (tab) return tab;
    const there = browser.elsewhere(conversationId).find(({ id }) => id === tabId);
    throw new Error(there ? tabElsewhere(there) : `There is no tab ${tabId}. List them with app_browser_tabs.`);
  }

  /** The tab a call names, else the member's last one, else the one in front. */
  private targetTab(call: Call): PageTab | undefined {
    const named = optional(call.input.tabId, "tabId", string);
    if (named) return this.tabById(call, named);
    return this.lastTab(call) ?? this.deps.browser.activeTab(call.actor.conversationId);
  }

  private lastTab(call: Call): PageTab | undefined {
    const id = this.lastTabs.get(memberKey(call.actor));
    return this.deps.browser.tabs(call.actor.conversationId).find((tab) => tab.id === id);
  }

  /** The tab a dev server's page opens in again: the member's own one. */
  private tabForServer(call: Call, url: string): PageTab | undefined {
    const site = browserSite(url);
    return this.deps.browser.tabs(call.actor.conversationId).find((tab) => this.isOwn(call, tab) && browserSite(tab.state().url) === site);
  }

  private isOwn(call: Call, tab: PageTab): boolean {
    return this.deps.browser.openerOf(tab.id) === memberKey(call.actor);
  }

  private openerOf(call: Call, tab: PageTab): string {
    return this.isOwn(call, tab) ? "you" : this.deps.browser.openerOf(tab.id) ? "another member" : "User";
  }

  /** A tab of the member's own: in front, unless User reads a page of hers there. */
  private newTab(call: Call, url: string): PageTab {
    const { browser } = this.deps;
    const { conversationId } = call.actor;
    const tab = browser.addTab(conversationId, url, { background: browser.showsUsersPage(conversationId), opener: memberKey(call.actor) });
    this.lastTabs.set(memberKey(call.actor), tab.id);
    return tab;
  }

  // --- pages -----------------------------------------------------------------

  private async navigate(call: Call): Promise<AppToolPart[]> {
    const address = readAddress(call.input.url, "url");
    if (address === "back" || address === "forward" || address === "reload") return this.moveInHistory(call, address);
    const named = optional(call.input.tabId, "tabId", string);
    const last = this.lastTab(call);
    return this.openPage(call, pageAddress(address), named ? this.tabById(call, named) : last && this.isOwn(call, last) ? last : undefined);
  }

  /** Of a page that did not open as well: it may be there by now, or the one before it is. */
  private async moveInHistory(call: Call, move: "back" | "forward" | "reload"): Promise<AppToolPart[]> {
    const tab = this.openTab(call);
    const { url, problem } = tab.state();
    if (move === "reload" || !problem) await this.access.requirePage(call.actor, url, call.root, call.signal);
    this.lastTabs.set(memberKey(call.actor), tab.id);
    const { canGoBack, canGoForward } = tab.state();
    if (move === "back" && !canGoBack || move === "forward" && !canGoForward) throw new Error(`There is no page to go ${move} to.`);
    const control = this.deps.browser.control(tab);
    const before = tab.pageNumber();
    const { notes } = await control.acting(async () => {
      if (move === "reload") tab.reload();
      else if (move === "back") tab.goBack();
      else tab.goForward();
      await control.settle();
    }, { signal: call.signal, refusal: () => this.access.turnedOff(), hears: () => !this.refusal(call, tab) });
    if (tab.pageNumber() === before && tab.state().loading) throw new Error(NOT_ANSWERED);
    return [...await this.opened(call, tab), ...notes.flatMap(say)];
  }

  private async openPage(call: Call, url: string, reused?: PageTab): Promise<AppToolPart[]> {
    const { browser } = this.deps;
    const { actor, signal } = call;
    await this.access.requirePage(actor, url, call.root, signal);
    // The tab may have been closed while User answered.
    const tab = reused && browser.tabs(actor.conversationId).includes(reused) ? reused : this.newTab(call, "");
    this.lastTabs.set(memberKey(actor), tab.id);
    browser.showPanel(actor.conversationId, tab.id);
    const before = tab.pageNumber();
    // Whose page was there before does not matter: nothing of it is read.
    const { value: outcome, notes } = await browser.control(tab).acting(
      () => Promise.race([tab.open(url, signal), delay(LOAD_WAIT_MS, "slow" as const, { ref: false })]),
      { signal, refusal: () => this.access.turnedOff(), hears: () => !this.refusal(call, tab) }
    );
    if (outcome === "slow" && tab.pageNumber() === before) {
      this.led.set(tab, turnKey(actor));
      throw new Error(NOT_ANSWERED);
    }
    if (outcome === "replaced") throw new Error(`Another page was opened in this tab before ${url} came.`);
    if (outcome === "none") throw new Error(`${url} has no page to show: it is a download, or its answer is empty.`);
    return [...await this.opened(call, tab), ...notes.flatMap(say)];
  }

  /** What a page opened as; one that led to another site is asked about first. */
  private async opened(call: Call, tab: PageTab): Promise<AppToolPart[]> {
    const url = await this.arrive(call, tab);
    this.addCard(call, tab, url);
    const { title } = tab.state();
    return say(`Opened ${url}${title ? `, titled ${JSON.stringify(title)}` : ""}, in tab ${tab.id}.`);
  }

  private addCard(call: Call, tab: PageTab, url: string): void {
    this.led.delete(tab);
    this.cards.set(tab, url);
    this.keepPicture(call, tab, PICTURE_DELAY_MS);
    this.deps.opened(call.actor, url);
  }

  /** A page the member's own action led to is one it opened, once it may use it. */
  private addCardOfLed(call: Call, tab: PageTab): void {
    const url = tab.pageUrl();
    if (this.led.get(tab) !== turnKey(call.actor) || !tab.started() || !url || url === "about:blank" || tab.state().problem) return;
    if (!this.refusal(call, tab)) this.addCard(call, tab, url);
  }

  /** Why the member may not act on what the tab shows now, or be told of it. */
  private refusal({ actor, root }: Call, tab: PageTab): string | undefined {
    return this.access.refusal(actor, { url: tab.pageUrl(), files: tab.fileFrames() }, root);
  }

  /** Waits for the page the tab is on the way to and lets the member at it:
   *  an allowed address may lead to another site's. Answers with its address. */
  private async arrive(call: Call, tab: PageTab): Promise<string> {
    const arrived = await this.access.requireArrivedPage(call.actor, async () => {
      // Its tab may be one of an earlier start, whose page loads only now.
      tab.start();
      await this.deps.browser.control(tab).loaded(call.signal);
      const { problem, url } = tab.state();
      if (problem) throw new Error(`${problem} (${this.nameOf(call, url)})`);
      if (!tab.pageUrl() || tab.waits()) throw new Error(NOT_ANSWERED);
      return tab.pageUrl();
    }, call.root, call.signal);
    const refusal = this.refusal(call, tab);
    if (refusal) throw new Error(refusal);
    return arrived;
  }

  /** An address as the member may know it. */
  private nameOf(call: Call, url: string): string {
    return this.access.mayUse(call.actor, url, call.root) ? url : siteName(url);
  }

  /** The page as the reply's card shows it, unless another came to the tab meanwhile. */
  private keepPicture(call: Call, tab: PageTab, delayMs = 0): void {
    const url = this.cards.get(tab);
    if (!url || url !== tab.pageUrl()) return;
    const page = tab.pageNumber();
    setTimeout(() => {
      void this.deps.browser.keepPicture(call.actor.conversationId, tab, { url, page })
        .catch((error: Error) => this.deps.log("browser.picture-not-kept", { message: error.message }));
    }, delayMs).unref();
  }

  private openTab(call: Call): PageTab {
    const tab = this.targetTab(call);
    if (tab?.state().url) return tab;
    const others = this.deps.browser.tabs(call.actor.conversationId).some((item) => item.state().url);
    throw new Error(others ? "Say which tab: app_browser_tabs lists them, name one by its tabId. Or open a page with app_browser_navigate."
      : this.nothingHere(call, "No page is open", "Open one with app_browser_navigate."));
  }

  /** The page of the call's tab, once the member may use it: whose page it is
   *  now counts, not whose it was. */
  private async atPage(call: Call): Promise<Page> {
    const { actor, root, signal } = call;
    const tab = this.openTab(call);
    const { url, problem } = tab.state();
    if (problem) throw new Error(`The page is not there: ${problem} (${this.nameOf(call, url)})`);
    await this.access.requirePage(actor, url, root, signal);
    this.lastTabs.set(memberKey(actor), tab.id);
    await this.arrive(call, tab);
    this.addCardOfLed(call, tab);
    return { tab, control: this.deps.browser.control(tab) };
  }

  private async onPage(call: Call, act: (page: Page) => Promise<AppToolPart[]>): Promise<AppToolPart[]> {
    const page = await this.atPage(call);
    return this.acting(call, page, () => act(page));
  }

  /** Acts on that page, for as long as it is one the member may use. */
  private async acting(call: Call, { tab, control }: Page, act: () => Promise<AppToolPart[]>): Promise<AppToolPart[]> {
    const { actor, signal } = call;
    const before = tab.pageUrl();
    const tabs: PageTab[] = [];
    try {
      const { value, notes } = await control.acting(act, {
        signal,
        refusal: () => this.refusal(call, tab),
        hears: () => !this.refusal(call, tab),
        opened: (item) => {
          tabs.push(item);
          this.deps.browser.setOpener(item.id, memberKey(actor));
          this.deps.browser.showPanel(actor.conversationId, item.id);
        }
      });
      return [...value, ...notes.flatMap(say), ...tabs.flatMap(({ id }) => say(`It opened a new tab, tabId ${id}.`))];
    } finally {
      for (const item of tab.pageUrl() === before ? tabs : [tab, ...tabs]) {
        this.led.set(item, turnKey(actor));
        this.addCardOfLed(call, item);
        // One still on its way gets its card as it comes.
        void item.arrival().then(() => this.addCardOfLed(call, item));
      }
    }
  }

  private async read({ input }: Call, { control }: Page): Promise<AppToolPart[]> {
    const what = oneOf(input.what, ["elements", "interactive", "text", "find"], "what");
    const maxChars = optional(input.maxChars, "maxChars", whole(1));
    switch (what) {
      case "text": return say(cutText(await control.run<string>("text"), maxChars) || "The page has no text.");
      case "find": {
        const query = string(input.query, "query");
        const { lines, total } = await control.run<{ lines: string[]; total: number }>("find", { query, limit: FOUND_ELEMENTS_MAX });
        if (total === 0) return say(`Nothing on the page has "${query}".`);
        return say(cutText([...lines, ...(total > lines.length ? [`${total - lines.length} more match: use a longer query.`] : [])].join("\n"), maxChars));
      }
      case "elements":
      case "interactive": {
        const ref = optional(input.ref, "ref", string);
        const tree = await control.run<string>("tree", { interactiveOnly: what === "interactive", ref });
        return say(cutText(tree, maxChars) || "The page has no such elements.");
      }
    }
  }

  private async computer(call: Call, { control, tab }: Page): Promise<AppToolPart[]> {
    const { input } = call;
    const action = oneOf(input.action, COMPUTER_ACTIONS, "action");
    const at = async (): Promise<PagePoint> => {
      const ref = optional(input.ref, "ref", string);
      return ref ? control.run<PagePoint>("locate", { ref }) : control.fromPicture(point(input.coordinate, "coordinate"));
    };
    switch (action) {
      case "screenshot": {
        const data = await control.screenshot();
        this.keepPicture(call, tab);
        return [{ type: "image", data, mimeType: "image/jpeg" }];
      }
      case "zoom": {
        const region = input.region;
        if (!Array.isArray(region) || region.length !== 4) throw new Error(`"region" must be [x0, y0, x1, y1].`);
        const [x0, y0, x1, y1] = region.map((side) => finite(side, "region")) as [number, number, number, number];
        if (x1 <= x0 || y1 <= y0) throw new Error(`"region" must go from its top left corner to its bottom right one.`);
        return [{ type: "image", data: await control.screenshot({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }), mimeType: "image/jpeg" }];
      }
      case "left_click":
      case "right_click":
      case "double_click":
      case "triple_click":
        await control.click(await at(), { ...CLICKS[action], modifiers: clickModifiers(optional(input.modifiers, "modifiers", string)) });
        return say("Clicked.");
      case "hover":
        await control.hover(await at());
        return say("The pointer is there.");
      case "left_click_drag":
        await control.drag(control.fromPicture(point(input.startCoordinate, "startCoordinate")), control.fromPicture(point(input.coordinate, "coordinate")));
        return say("Dragged.");
      case "scroll": {
        const direction = oneOf(input.direction, ["up", "down", "left", "right"], "direction");
        const by = (optional(input.amount, "amount", whole(1, 10)) ?? 3) * WHEEL_TICK * (direction === "up" || direction === "left" ? -1 : 1);
        const sideways = direction === "left" || direction === "right";
        const place = !given(input.coordinate) && !given(input.ref) ? await control.center() : await at();
        await control.scroll(place, sideways ? by : 0, sideways ? 0 : by);
        return say(`Scrolled ${direction}.`);
      }
      case "scroll_to":
        await control.run("locate", { ref: string(input.ref, "ref") });
        return say("It is in view.");
      case "type":
        await control.type(string(input.text, "text"));
        return say("Typed.");
      case "key":
        await control.press(string(input.text, "text"), optional(input.repeat, "repeat", whole(1, 100)));
        return say("Pressed.");
      case "wait": return this.wait(call, { control, tab });
    }
  }

  private async wait(call: Call, { control, tab }: Page): Promise<AppToolPart[]> {
    const { input, signal } = call;
    const text = optional(input.untilText, "untilText", string);
    const seconds = optional(input.seconds, "seconds", within(0, WAIT_MAX_SECONDS)) ?? (text ? WAIT_MAX_SECONDS : 1);
    if (!text) {
      await delay(seconds * 1000, undefined, { signal });
      return say(`Waited ${seconds} s.`);
    }
    // A page that goes to another one while it is read is read again there.
    const shown = (): Promise<boolean> => control.run<boolean>("hasText", { text }).catch((error: Error) => {
      const { problem } = tab.state();
      if (problem || !tab.started()) throw error;
      control.check();
      return false;
    });
    const until = Date.now() + seconds * 1000;
    while (!await shown()) {
      if (Date.now() >= until) throw new Error(`The page did not show "${text}" within ${seconds} s.`);
      await delay(WAIT_POLL_MS, undefined, { signal });
      const { problem } = tab.state();
      if (problem) throw new Error(problem);
    }
    return say(`The page shows "${text}".`);
  }

  private async script({ input }: Call, { control }: Page): Promise<AppToolPart[]> {
    const value = await control.runCode(string(input.code, "code"));
    await control.settle();
    return say(cutText(scriptValueText(value)));
  }

  private async fill({ input }: Call, { control }: Page): Promise<AppToolPart[]> {
    const { value } = input;
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") throw new Error(`"value" must be a text, a number, true or false.`);
    const line = await control.run<string>("fill", { ref: string(input.ref, "ref"), value });
    await control.settle();
    return say(`Filled: ${line}`);
  }

  private async logs(call: Call, page: Page): Promise<AppToolPart[]> {
    const { actor, input, root, signal } = call;
    const { tab, control } = page;
    const kind = oneOf(input.kind, ["console", "network"], "kind");
    const requestId = optional(input.requestId, "requestId", string);
    if (kind === "network" && requestId) {
      const request = tab.records.request(requestId);
      if (!request) throw new Error(`The page made no request ${requestId}. List them first, without a requestId.`);
      // A page cannot read what another site answered it: that is the other site's page.
      await this.access.requirePage(actor, request.url, root, signal);
      return this.acting(call, page, async () => {
        const body = await control.responseBody(requestId);
        // Sent on to another address while User answered, it has that one's answer.
        if (tab.records.request(requestId) !== request) throw new Error(`The request ${requestId} changed meanwhile. List them again.`);
        return say(cutText(body) || "The response has no body.");
      });
    }
    const records = kind === "console" ? await tab.readRecords() : tab.records;
    // It may be another page by now, whose words these are.
    const refusal = this.refusal(call, tab);
    if (refusal) throw new Error(refusal);
    const lines = (kind === "console" ? consoleLines : requestLines)(records, {
      onlyErrors: optional(input.onlyErrors, "onlyErrors", boolean) ?? false,
      search: optional(input.search, "search", string)
    });
    const shown = lastLines(lines, optional(input.limit, "limit", whole(1)) ?? DEFAULT_LOG_LINES);
    return say(goneText(records, kind) + (shown || (kind === "console" ? "The console is empty." : "No requests.")));
  }

  private async resize({ input }: Call, { tab, control }: Page): Promise<AppToolPart[]> {
    const device = optional(input.device, "device", (value, name) => oneOf(value, ["mobile", "tablet", "desktop"], name));
    const scheme = optional(input.colorScheme, "colorScheme", (value, name) => oneOf(value, ["light", "dark", "system"], name));
    const sized = given(input.width) || given(input.height);
    if (!device && !scheme && !sized) throw new Error("Name a device, a width and height, or a colorScheme.");
    const size: BrowserViewport | undefined = sized
      ? readViewport({ width: input.width, height: input.height, mobile: Number(input.width) < TABLET_WIDTH })
      : device && device !== "desktop" ? BROWSER_VIEWPORT_PRESETS[device] : undefined;
    if (scheme) tab.setColorScheme(scheme === "system" ? undefined : scheme);
    if (device || sized) tab.setViewport(size);
    await control.settle();
    const { width, height } = await control.run<{ width: number; height: number }>("size");
    return say(`The page is ${width}x${height}${scheme ? `, in the ${scheme} theme` : ""}. A page that read its size or device when it loaded needs a reload.`);
  }

  private async upload({ input, root }: Call, { control }: Page): Promise<AppToolPart[]> {
    if (!Array.isArray(input.paths) || input.paths.length === 0) throw new Error(`"paths" must list the files.`);
    const files = await Promise.all(input.paths.map(async (item) => {
      const named = string(item, "paths");
      const file = await resolveRepoFile(root, named);
      if (file.ok) return file.absolutePath;
      throw new Error(file.reason === "outside-repo" ? `${named} is outside this chat's project.` : `There is no file ${named}.`);
    }));
    await control.setFiles(string(input.ref, "ref"), files);
    await control.settle();
    return say(`Gave the page ${files.length === 1 ? "the file" : `${files.length} files`}.`);
  }

  /** One step after another, until one fails: what the ones before it gave is kept. */
  private async batch(call: Call): Promise<AppToolAnswer> {
    const { steps } = call.input;
    if (!Array.isArray(steps) || steps.length === 0) throw new Error(`"steps" must list the steps.`);
    const parts: AppToolPart[] = [];
    for (const [index, item] of steps.entries()) {
      let name = String(index + 1);
      try {
        const { tool, input } = fields(item);
        name += `. ${String(tool)}`;
        if (!isAppBrowserTool(tool) || tool === APP_BROWSER_BATCH_TOOL) throw new Error("This is not a browser tool a step can use.");
        parts.push(...say(name), ...await this.run(tool, { ...call, input: fields(input ?? {}) }));
      } catch (error) {
        call.signal?.throwIfAborted();
        const left = steps.length - index - 1;
        parts.push(...say(`${name} failed: ${(error as Error).message}${left ? ` The ${left === 1 ? "step" : `${left} steps`} after it ${left === 1 ? "was" : "were"} not done.` : ""}`));
        return { parts, failed: true };
      }
    }
    return { parts, failed: false };
  }
}

function pageAddress(input: string): string {
  const url = browserPageAddress(input);
  if (!url) throw new Error(`"${input}" is not a page's address.`);
  return url;
}
