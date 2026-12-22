import { realpath } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BROWSER_VIEWPORT_PRESETS, browserAddress, browserSite, type BrowserViewport } from "../../../shared/browser";
import {
  APP_BROWSER_BATCH_TOOL, APP_BROWSER_COMPUTER_TOOL, APP_BROWSER_FILL_TOOL, APP_BROWSER_LOGS_TOOL, APP_BROWSER_NAVIGATE_TOOL, APP_BROWSER_READ_TOOL,
  APP_BROWSER_RESIZE_TOOL, APP_BROWSER_SCRIPT_TOOL, APP_BROWSER_SERVERS_TOOL, APP_BROWSER_TABS_TOOL, APP_BROWSER_UPLOAD_TOOL, isAppBrowserTool,
  type AppBrowserToolName
} from "../../../shared/appMcpToolContracts";
import type { AppMcpActor } from "../appMcp";
import type { AppBrowserTools, AppToolPart } from "../appMcp/handlerTypes";
import { isPathInside } from "../repoFile";
import type { BrowserService } from "./browserService";
import type { BrowserTab } from "./browserTab";
import { readViewport } from "./browserRequests";
import { boolean, fields, finite, oneOf, optional, string, type Fields } from "./inputFields";
import { clickModifiers } from "./keyPresses";
import { devServerCommandLine } from "./launchConfig";
import { MemberAccess, memberKey, type AskUser } from "./memberAccess";
import type { PageControl, PagePoint } from "./pageControl";
import { consoleLines, cutText, requestLines, scriptValueText, tabLine } from "./toolTexts";

const DEFAULT_LOG_LINES = 50;
const FOUND_ELEMENTS_MAX = 20;
/** One tick of a wheel, in the page's pixels. */
const WHEEL_TICK = 100;
const WAIT_MAX_SECONDS = 30;
const WAIT_POLL_MS = 200;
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
  tab: BrowserTab;
  control: PageControl;
}

export interface BrowserToolsDependencies {
  browser: BrowserService;
  askUser: AskUser;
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
  /** Tabs members opened; the others are the User's. */
  private readonly memberTabs = new Set<string>();

  constructor(private readonly deps: BrowserToolsDependencies) {
    this.access = new MemberAccess({ allowedSites: () => deps.browser.preferences().allowedSites, askUser: deps.askUser });
  }

  offered(): boolean {
    return this.deps.browser.preferences().membersMayUse;
  }

  async call(actor: AppMcpActor, toolName: AppBrowserToolName, request: unknown, signal?: AbortSignal): Promise<AppToolPart[]> {
    if (!this.offered()) throw new Error("User turned the browser off for members (Settings → General).");
    const root = await this.deps.browser.projectRoot(actor.conversationId);
    return this.run(toolName, { actor, input: fields(request ?? {}), root, signal });
  }

  private run(toolName: AppBrowserToolName, call: Call): Promise<AppToolPart[]> {
    call.signal?.throwIfAborted();
    switch (toolName) {
      case APP_BROWSER_SERVERS_TOOL: return this.servers(call);
      case APP_BROWSER_TABS_TOOL: return this.tabs(call);
      case APP_BROWSER_NAVIGATE_TOOL: return this.navigate(call);
      case APP_BROWSER_READ_TOOL: return this.onPage(call, (page) => this.read(call, page));
      case APP_BROWSER_COMPUTER_TOOL: return this.onPage(call, (page) => this.computer(call, page));
      case APP_BROWSER_FILL_TOOL: return this.onPage(call, (page) => this.fill(call, page));
      case APP_BROWSER_SCRIPT_TOOL: return this.onPage(call, (page) => this.script(call, page));
      case APP_BROWSER_LOGS_TOOL: return this.onPage(call, (page) => this.logs(call, page));
      case APP_BROWSER_RESIZE_TOOL: return this.onPage(call, (page) => this.resize(call, page));
      case APP_BROWSER_UPLOAD_TOOL: return this.onPage(call, (page) => this.upload(call, page));
      case APP_BROWSER_BATCH_TOOL: return this.batch(call);
    }
  }

  // --- dev servers -----------------------------------------------------------

  private async servers(call: Call): Promise<AppToolPart[]> {
    const { devServers } = this.deps.browser;
    const { root, input } = call;
    const action = oneOf(input.action, ["list", "start", "stop", "logs"], "action");
    if (action === "list") {
      const { configPath, problem, servers } = await devServers.list(root);
      if (problem) throw new Error(problem);
      return say(configPath ? JSON.stringify(servers, null, 2) : "The project has no .claude/launch.json, so it lists no dev servers.");
    }
    const server = await devServers.find(root, string(input.name, "name"));
    switch (action) {
      case "start": return this.startServer(call, server);
      case "stop":
        await devServers.stop(root, server.name);
        return say(`Stopped "${server.name}".`);
      case "logs": {
        const search = optional(input.search, "search", string)?.toLowerCase();
        const lines = devServers.readLogs(root, server.name).split("\n").filter((line) => line.trim() && (!search || line.toLowerCase().includes(search)));
        return say(lines.slice(-(optional(input.lines, "lines", finite) ?? DEFAULT_LOG_LINES)).join("\n") || "It wrote nothing.");
      }
    }
  }

  private async startServer(call: Call, server: Awaited<ReturnType<BrowserService["devServers"]["find"]>>): Promise<AppToolPart[]> {
    const { devServers } = this.deps.browser;
    const command = devServerCommandLine(server);
    if (command && !devServers.isRunning(call.root, server.name)) await this.access.requireCommand(call.actor, command, call.signal);
    const { url, ready } = await devServers.start(call.root, server);
    if (!await Promise.race([ready, aborted(call.signal)])) {
      const failure = devServers.failure(call.root, server.name) ?? "It was stopped.";
      const output = devServers.readLogs(call.root, server.name).split("\n").slice(-DEFAULT_LOG_LINES).join("\n").trim();
      throw new Error([`"${server.name}" did not start. ${failure}`, output].filter(Boolean).join("\n\n"));
    }
    return this.openPage(call, url, this.tabShowing(call, url));
  }

  // --- tabs ------------------------------------------------------------------

  private async tabs(call: Call): Promise<AppToolPart[]> {
    const { browser } = this.deps;
    const { input, actor: { conversationId } } = call;
    const action = oneOf(input.action, ["list", "new", "select", "close"], "action");
    switch (action) {
      case "list": {
        const front = browser.activeTab(conversationId);
        const lines = await Promise.all(browser.tabs(conversationId).map(async (tab) => {
          const state = tab.state();
          // Another site's page is named only by its site until it is allowed.
          const known = await this.access.mayUse(call.actor, state.url, call.root);
          return tabLine({ ...state, known, front: tab === front, opener: this.memberTabs.has(tab.id) ? "a member" : "User" });
        }));
        return say(lines.join("\n") || "The browser has no tabs. Open a page with app_browser_navigate.");
      }
      case "new": {
        const address = optional(input.url, "url", string);
        if (address) return this.openPage(call, pageAddress(address));
        const tab = this.newTab(call, "");
        return say(`Opened an empty tab, tabId ${tab.id}.`);
      }
      case "select": {
        const tab = this.tabById(call, string(input.tabId, "tabId"));
        browser.selectTab(conversationId, tab.id);
        this.lastTabs.set(memberKey(call.actor), tab.id);
        browser.showPanel(conversationId);
        return say(`Tab ${tab.id} is in front.`);
      }
      case "close": {
        const tab = this.tabById(call, string(input.tabId, "tabId"));
        if (!this.memberTabs.has(tab.id)) throw new Error("This tab is User's own: leave it open.");
        browser.closeTab(conversationId, tab.id);
        this.memberTabs.delete(tab.id);
        return say(`Closed tab ${tab.id}.`);
      }
    }
  }

  private tabById(call: Call, tabId: string): BrowserTab {
    const tab = this.deps.browser.tabs(call.actor.conversationId).find((item) => item.id === tabId);
    if (!tab) throw new Error(`There is no tab ${tabId}. List them with app_browser_tabs.`);
    return tab;
  }

  /** The tab a call names, else the member's last one, else the one in front. */
  private targetTab(call: Call): BrowserTab | undefined {
    const named = optional(call.input.tabId, "tabId", string);
    if (named) return this.tabById(call, named);
    return this.lastTab(call) ?? this.deps.browser.activeTab(call.actor.conversationId);
  }

  private lastTab(call: Call): BrowserTab | undefined {
    const id = this.lastTabs.get(memberKey(call.actor));
    return this.deps.browser.tabs(call.actor.conversationId).find((tab) => tab.id === id);
  }

  /** The tab that already shows this address's site from a dev server. */
  private tabShowing(call: Call, url: string): BrowserTab | undefined {
    const site = browserSite(url);
    return this.deps.browser.tabs(call.actor.conversationId).find((tab) => browserSite(tab.state().url) === site);
  }

  /** A tab of the member's own: in front, unless User reads a page of hers there. */
  private newTab(call: Call, url: string): BrowserTab {
    const { browser } = this.deps;
    const front = browser.activeTab(call.actor.conversationId);
    const tab = browser.addTab(call.actor.conversationId, url, { background: Boolean(front?.state().url) && !this.memberTabs.has(front!.id) });
    this.memberTabs.add(tab.id);
    this.lastTabs.set(memberKey(call.actor), tab.id);
    return tab;
  }

  // --- pages -----------------------------------------------------------------

  private async navigate(call: Call): Promise<AppToolPart[]> {
    const address = string(call.input.url, "url").trim();
    const named = optional(call.input.tabId, "tabId", string);
    if (address !== "back" && address !== "forward" && address !== "reload") {
      const last = this.lastTab(call);
      return this.openPage(call, pageAddress(address), named ? this.tabById(call, named) : last && this.memberTabs.has(last.id) ? last : undefined);
    }
    return this.onPage(call, async ({ tab, control }) => {
      const history = tab.contents().navigationHistory;
      if (address === "back" && !history.canGoBack() || address === "forward" && !history.canGoForward()) throw new Error(`There is no page to go ${address} to.`);
      if (address === "reload") tab.reload();
      else if (address === "back") history.goBack();
      else history.goForward();
      await control.settle();
      return this.opened(call, tab);
    });
  }

  private async openPage(call: Call, url: string, reused?: BrowserTab): Promise<AppToolPart[]> {
    const { browser } = this.deps;
    await this.access.requirePage(call.actor, url, call.root, call.signal);
    const tab = reused ?? this.newTab(call, "");
    this.lastTabs.set(memberKey(call.actor), tab.id);
    browser.showPanel(call.actor.conversationId);
    const { value: shown, notes } = await browser.control(tab).acting(() => Promise.race([tab.open(url), aborted(call.signal)]));
    if (!shown) throw new Error(`${url} has no page to show: it is a download, or its answer is empty.`);
    return [...await this.opened(call, tab), ...notes.flatMap(say)];
  }

  /** What a page opened as; one that led to another site is asked about first. */
  private async opened(call: Call, tab: BrowserTab): Promise<AppToolPart[]> {
    const url = await this.arrive(call, tab);
    this.keepPicture(call, tab, url, PICTURE_DELAY_MS);
    this.deps.opened(call.actor, url);
    const { title } = tab.state();
    return say(`Opened ${url}${title ? `, titled ${JSON.stringify(title)}` : ""}, in tab ${tab.id}.`);
  }

  /** Waits for the page the tab is on the way to and lets the member at it:
   *  an allowed address may lead to another site's. Answers with its address. */
  private async arrive(call: Call, tab: BrowserTab): Promise<string> {
    const arrived = await this.access.requireArrivedPage(call.actor, async () => {
      // Its tab may be one of an earlier start, whose page loads only now.
      tab.contents();
      await this.deps.browser.control(tab).loaded();
      call.signal?.throwIfAborted();
      const { problem, url } = tab.state();
      if (problem) throw new Error(`${problem} (${url})`);
      return tab.pageUrl();
    }, call.root, call.signal);
    // A file of the project may show one from outside it in a frame.
    for (const frame of tab.fileFrames()) await this.access.requirePage(call.actor, frame, call.root, call.signal);
    return arrived;
  }

  /** The page as the reply's card shows it. */
  private keepPicture(call: Call, tab: BrowserTab, url: string, delayMs = 0): void {
    setTimeout(() => {
      if (!tab.started()) return;
      void this.deps.browser.keepPicture(call.actor.conversationId, tab, url)
        .catch((error: Error) => this.deps.log("browser.picture-not-kept", { message: error.message }));
    }, delayMs).unref();
  }

  /** Acts on the page of the call's tab, once the member may: whose page it
   *  is now counts, not whose it was. */
  private async onPage(call: Call, act: (page: Page) => Promise<AppToolPart[]>): Promise<AppToolPart[]> {
    const tab = this.targetTab(call);
    const { url = "", problem } = tab?.state() ?? {};
    if (!tab || !url) throw new Error("No page is open. Open one with app_browser_navigate.");
    if (problem) throw new Error(`The page is not there: ${problem} (${url})`);
    await this.access.requirePage(call.actor, url, call.root, call.signal);
    this.lastTabs.set(memberKey(call.actor), tab.id);
    await this.arrive(call, tab);
    const control = this.deps.browser.control(tab);
    const { value, notes } = await control.acting(() => act({ tab, control }));
    return [...value, ...notes.flatMap(say)];
  }

  private async read({ input }: Call, { control }: Page): Promise<AppToolPart[]> {
    const what = oneOf(input.what, ["elements", "interactive", "text", "find"], "what");
    const maxChars = optional(input.maxChars, "maxChars", finite);
    switch (what) {
      case "text": return say(cutText(await control.run<string>("text"), maxChars) || "The page has no text.");
      case "find": {
        const query = string(input.query, "query");
        const { lines, total } = await control.run<{ lines: string[]; total: number }>("find", { query, limit: FOUND_ELEMENTS_MAX });
        if (total === 0) return say(`Nothing on the page has "${query}".`);
        return say([...lines, ...(total > lines.length ? [`${total - lines.length} more match: use a longer query.`] : [])].join("\n"));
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
        this.keepPicture(call, tab, tab.pageUrl());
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
        const by = (optional(input.amount, "amount", finite) ?? 3) * WHEEL_TICK * (direction === "up" || direction === "left" ? -1 : 1);
        const sideways = direction === "left" || direction === "right";
        const place = input.coordinate === undefined && input.ref === undefined ? await control.center() : await at();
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
        await control.press(string(input.text, "text"), optional(input.repeat, "repeat", finite), call.signal);
        return say("Pressed.");
      case "wait": return this.wait(call, { control, tab });
    }
  }

  private async wait(call: Call, { control, tab }: Page): Promise<AppToolPart[]> {
    const { input, signal } = call;
    const text = optional(input.untilText, "untilText", string);
    const seconds = Math.min(WAIT_MAX_SECONDS, Math.max(0, optional(input.seconds, "seconds", finite) ?? (text ? WAIT_MAX_SECONDS : 1)));
    if (!text) {
      await delay(seconds * 1000, undefined, { signal });
      return say(`Waited ${seconds} s.`);
    }
    // A page that goes to another one while it is read is read again there.
    const shown = (): Promise<boolean> => control.run<boolean>("hasText", { text }).catch((error: Error) => {
      if (tab.started()) return false;
      throw error;
    });
    const until = Date.now() + seconds * 1000;
    while (!await shown()) {
      if (Date.now() >= until) throw new Error(`The page did not show "${text}" within ${seconds} s.`);
      await delay(WAIT_POLL_MS, undefined, { signal });
      // Another site it went to is asked about before it is read.
      await this.access.requireArrivedPage(call.actor, async () => tab.pageUrl(), call.root, signal);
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

  private async logs({ input }: Call, { tab, control }: Page): Promise<AppToolPart[]> {
    const kind = oneOf(input.kind, ["console", "network"], "kind");
    const requestId = optional(input.requestId, "requestId", string);
    if (kind === "network" && requestId) return say(cutText(await control.responseBody(requestId)) || "The response has no body.");
    const lines = (kind === "console" ? consoleLines : requestLines)(tab.records, {
      onlyErrors: optional(input.onlyErrors, "onlyErrors", boolean) ?? false,
      search: optional(input.search, "search", string)
    });
    const shown = lines.slice(-(optional(input.limit, "limit", finite) ?? DEFAULT_LOG_LINES));
    const earlier = lines.length - shown.length;
    return say([...(earlier ? [`(${earlier} earlier not shown)`] : []), ...shown].join("\n") || (kind === "console" ? "The console is empty." : "No requests."));
  }

  private async resize({ input }: Call, { tab, control }: Page): Promise<AppToolPart[]> {
    const device = optional(input.device, "device", (value, name) => oneOf(value, ["mobile", "tablet", "desktop"], name));
    const scheme = optional(input.colorScheme, "colorScheme", (value, name) => oneOf(value, ["light", "dark", "system"], name));
    const sized = input.width !== undefined || input.height !== undefined;
    if (!device && !scheme && !sized) throw new Error("Name a device, a width and height, or a colorScheme.");
    if (scheme) tab.setColorScheme(scheme === "system" ? undefined : scheme);
    if (device || sized) {
      const size: BrowserViewport | undefined = sized
        ? readViewport({ width: input.width, height: input.height, mobile: Number(input.width) < TABLET_WIDTH })
        : device === "desktop" ? undefined : BROWSER_VIEWPORT_PRESETS[device!];
      tab.setViewport(size);
    }
    await control.settle();
    const { width, height } = await control.run<{ width: number; height: number }>("size");
    return say(`The page is ${width}x${height}${scheme ? `, in the ${scheme} theme` : ""}. A page that read its size or device when it loaded needs a reload.`);
  }

  private async upload({ input, root }: Call, { control }: Page): Promise<AppToolPart[]> {
    if (!Array.isArray(input.paths) || input.paths.length === 0) throw new Error(`"paths" must list the files.`);
    const project = await realpath(root);
    const files = await Promise.all(input.paths.map(async (item) => {
      const named = string(item, "paths");
      const file = await realpath(path.resolve(root, named)).catch(() => { throw new Error(`There is no file ${named}.`); });
      if (!isPathInside(project, file)) throw new Error(`${named} is outside this chat's project.`);
      return file;
    }));
    await control.setFiles(string(input.ref, "ref"), files);
    await control.settle();
    return say(`Gave the page ${files.length === 1 ? "the file" : `${files.length} files`}.`);
  }

  private async batch(call: Call): Promise<AppToolPart[]> {
    const { steps } = call.input;
    if (!Array.isArray(steps) || steps.length === 0) throw new Error(`"steps" must list the steps.`);
    const parts: AppToolPart[] = [];
    for (const [index, item] of steps.entries()) {
      const { tool, input } = fields(item);
      const name = `${index + 1}. ${String(tool)}`;
      try {
        if (!isAppBrowserTool(tool) || tool === APP_BROWSER_BATCH_TOOL) throw new Error("This is not a browser tool a step can use.");
        parts.push({ type: "text", text: name }, ...await this.run(tool, { ...call, input: fields(input ?? {}) }));
      } catch (error) {
        call.signal?.throwIfAborted();
        const left = steps.length - index - 1;
        parts.push({ type: "text", text: `${name} failed: ${(error as Error).message}${left ? ` The ${left === 1 ? "step" : `${left} steps`} after it ${left === 1 ? "was" : "were"} not done.` : ""}` });
        break;
      }
    }
    return parts;
  }
}

function pageAddress(input: string): string {
  const url = browserAddress(input);
  if (!url) throw new Error(`"${input}" is not a page's address.`);
  return url;
}

/** Fails once the call is given up, for a wait that would outlive it. */
function aborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    const stop = (): void => reject(signal?.reason instanceof Error ? signal.reason : new Error("The call was stopped."));
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}
