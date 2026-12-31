import { randomUUID } from "node:crypto";
import path from "node:path";
import type { BrowserDevServers } from "../../../shared/browser";
import type {
  MachineBrowserAsk, MachineBrowserChat, MachineBrowserNews, MachineBrowserSettings, MachinePickedElement, MachineTabCommand
} from "../../../shared/machineBrowser";
import { BrowserStore, type StoredTab } from "../browser/browserStore";
import { ChatTabs, type ChatBrowser, type ChatTabList, type PageElsewhere } from "../browser/chatBrowser";
import type { DevServers } from "../browser/devServers";
import { PageControl } from "../browser/pageControl";
import { ProjectServers } from "../browser/projectServers";
import { askBrowserHelper, type ChromeLaunch, type ChromeStart } from "./chrome";
import { ChromePages, type ChromePage } from "./chromePages";
import { ChromeTab } from "./chromeTab";
import { PageView } from "./pageView";
import { ViewerSeat, type ViewerSeatDependencies } from "./viewerSeat";
import { Workshop } from "./workshop";

/** What changes in a chat's tabs in one go is told once. */
const TELL_DELAY_MS = 50;
/** Pictures for the chat's cards that wait for the computer, the newest ones. */
const WAITING_PICTURES_MAX = 50;
/** A browser that ends sooner than this ends again if its page opens by itself. */
const SHORT_RUN_MS = 30_000;
/** The files of a new release of the browser are looked for after the program settled. */
const SETUP_DELAY_MS = 5 * 60_000;
const SHORT_OF_MEMORY = "The machine ran out of memory, so its browser was closed.";
const ENDED_AGAIN = "The machine's browser closed unexpectedly.";
/** The machine is at work for this long after the User's last click or key on a page. */
const USE_LASTS_MS = 5 * 60_000;
const NO_SETTINGS = "The browser's settings have not come from User's computer yet. Try again in a while.";

export interface MachineBrowserDependencies {
  /** Where the browser keeps the chats' tabs. */
  dataDir: string;
  /** The folder a chat works in: its project's copy here, else the chat's own. */
  projectRoot(conversationId: string): Promise<string>;
  chatFolder(conversationId: string): string;
  /** Whether this machine can have a browser now. */
  supported(): boolean;
  /** Tells the User's computer; false when it is away. */
  tell(news: MachineBrowserNews): boolean;
  /** The room of the live picture, on the User's server. */
  openViewRoom: ViewerSeatDependencies["open"];
  log(event: string, payload: Record<string, unknown>): void;
  launch?: ChromeLaunch;
  askHelper?: typeof askBrowserHelper;
}

/** The browser of a machine's members: its Chrome's tabs in each chat, the
 *  dev servers of the project's copy there, and what the User's panel is told
 *  of them (src/shared/machineBrowser.ts). */
export class MachineBrowser implements ChatBrowser {
  private settings?: MachineBrowserSettings;
  private readonly store: BrowserStore;
  private readonly chats: ChatTabs<ChromeTab>;
  private readonly pages: ChromePages;
  private readonly servers: ProjectServers;
  private readonly controls = new WeakMap<ChromeTab, PageControl>();
  private readonly telling = new Map<string, NodeJS.Timeout>();
  private readonly waitingPictures = new Map<string, Extract<MachineBrowserNews, { type: "picture" }>>();
  private readonly picking = new Map<ChromeTab, AbortController>();
  /** The page the User looks at. */
  private readonly view: PageView;
  private readonly seat: ViewerSeat;
  /** Sign-ins that are not kept go with the program: its first browser of those starts empty. */
  private forgetsFirst = true;
  private readonly askHelper: typeof askBrowserHelper;
  private setup?: NodeJS.Timeout;
  private usedAt = 0;
  /** The pages go with the program from now on, however long Chrome takes:
   *  what it says of them is not written down as the tabs' own end. */
  private quitting = false;

  constructor(private readonly deps: MachineBrowserDependencies) {
    this.askHelper = deps.askHelper ?? askBrowserHelper;
    this.store = new BrowserStore(deps.dataDir, deps.log);
    this.chats = new ChatTabs((conversationId) => this.restore(conversationId));
    this.pages = new ChromePages({
      start: () => this.start(),
      install: () => this.askHelper("browser-setup"),
      launch: deps.launch,
      opened: (opener, page, options) => this.pageOpened(opener, page, options),
      closed: (page) => {
        const found = this.tabOf(page);
        if (found) this.closeTab(found.conversationId, found.tab.id);
      },
      ended: ({ shortOfMemory, afterMs }) => this.ended(shortOfMemory ? SHORT_OF_MEMORY : afterMs < SHORT_RUN_MS ? ENDED_AGAIN : undefined),
      saved: (page, name, done) => {
        const conversationId = page && this.tabOf(page)?.conversationId;
        if (conversationId) deps.tell({ type: "saved", conversationId, name, ...(done ? {} : { failed: true }) });
      },
      log: deps.log
    });
    const workshop = new Workshop(() => this.pages.openWorkshop(), () => this.view.copied());
    this.view = new PageView({
      tab: (conversationId, tabId) => this.chats.has(conversationId) || this.store.chats.has(conversationId)
        ? this.chats.of(conversationId).tabs.find(({ id }) => id === tabId) : undefined,
      workshop, uploadsDir: path.join(deps.dataDir, "uploads"), noteUse: () => this.noteUse(), send: (news, bytes) => this.seat.send(news, bytes), log: deps.log
    });
    this.seat = new ViewerSeat({ open: deps.openViewRoom, take: (ask, bytes) => this.view.take(ask, bytes), left: () => this.view.left() });
    this.servers = new ProjectServers({
      projectRoot: deps.projectRoot, log: deps.log,
      changed: (conversationId, servers) => { deps.tell({ type: "servers", conversationId, servers }); },
      answers: async (conversationId, url) => this.openForUser(conversationId, url)
    });
  }

  /** The program goes on with this release: the browser's own may be older. */
  keepUpdated(): void {
    this.setup ??= setTimeout(() => {
      this.askHelper("browser-setup").catch((error: Error) => this.deps.log("machine-browser.not-installed", { message: error.message }));
    }, SETUP_DELAY_MS).unref();
  }

  /** The User's settings, as her computer last published them. */
  apply(settings: MachineBrowserSettings | undefined): void {
    const before = this.settings;
    this.settings = settings;
    if (before && settings && before.keepCookies !== settings.keepCookies) void this.reopen();
    if (before?.colorScheme !== settings?.colorScheme) for (const tab of this.allTabs()) tab.renewLooks();
  }

  supported(): boolean {
    return this.deps.supported();
  }

  /** The User used one of its pages a moment ago. */
  inUse(): boolean {
    return Date.now() - this.usedAt < USE_LASTS_MS;
  }

  private noteUse(): void {
    this.usedAt = Date.now();
  }

  // --- the computer ----------------------------------------------------------

  /** The two met: what the computer may have missed. */
  greet(): void {
    const ids = new Set([...this.store.chats.keys(), ...this.chats.entries().map(([id]) => id)]);
    const chats = [...ids].map((id) => this.chatState(id)).filter(({ tabs }) => tabs.length > 0);
    if (!this.deps.tell({ type: "chats", chats })) return;
    for (const [key, picture] of this.waitingPictures) if (this.deps.tell(picture)) this.waitingPictures.delete(key);
  }

  /** The computer went away: nobody clicks an element any more. */
  computerLeft(): void {
    for (const picking of this.picking.values()) picking.abort();
  }

  /** What the User does in the panel. */
  async ask(ask: MachineBrowserAsk): Promise<unknown> {
    switch (ask.type) {
      case "new-tab": {
        // Asked again after the link broke.
        if (this.chats.of(ask.conversationId).tabs.some(({ id }) => id === ask.tabId)) return undefined;
        this.newTab(ask.conversationId, ask.url, { id: ask.tabId, background: ask.background });
        return undefined;
      }
      case "tab": return this.command(ask.conversationId, ask.tabId, ask.command);
      case "servers": return this.servers.list(ask.conversationId) satisfies Promise<BrowserDevServers>;
      case "server-command": return this.servers.command(ask.conversationId, ask.command);
      case "clear-data": return this.reopen(() => this.askHelper("browser-clear"));
      case "view": return this.seat.join();
    }
  }

  private async command(conversationId: string, tabId: string, command: MachineTabCommand): Promise<MachinePickedElement | undefined> {
    const tab = this.chats.of(conversationId).tabs.find(({ id }) => id === tabId);
    if (!tab) {
      if (command.type === "close" || command.type === "select") return undefined;
      throw new Error("This tab is closed.");
    }
    switch (command.type) {
      case "open": tab.openSoon(command.address); return undefined;
      case "back": tab.goBack(); return undefined;
      case "forward": tab.goForward(); return undefined;
      case "reload":
      case "reload-uncached": if (tab.state().url) tab.reload(command.type === "reload-uncached"); return undefined;
      case "stop": tab.stop(); return undefined;
      case "select": this.chats.select(conversationId, tabId); this.remember(conversationId); return undefined;
      case "close": this.closeTab(conversationId, tabId); return undefined;
      case "viewport": tab.setViewport(command.viewport); return undefined;
      case "color-scheme": tab.setColorScheme(command.colorScheme); return undefined;
      case "cancel-pick": this.picking.get(tab)?.abort(); return undefined;
      case "pick-element": return this.pickElement(tab);
    }
  }

  private async pickElement(tab: ChromeTab): Promise<MachinePickedElement | undefined> {
    this.picking.get(tab)?.abort();
    const picking = new AbortController();
    this.picking.set(tab, picking);
    try {
      const element = await this.control(tab).pickElement(picking.signal);
      return element && { url: tab.pageUrl(), ...element };
    } finally {
      if (this.picking.get(tab) === picking) this.picking.delete(tab);
    }
  }

  // --- members' tools ------------------------------------------------------------

  get devServers(): DevServers {
    return this.servers.devServers;
  }

  preferences(): Pick<MachineBrowserSettings, "membersMayUse" | "allowedSites"> {
    const { membersMayUse, allowedSites } = this.settings ?? { membersMayUse: false, allowedSites: [] };
    return { membersMayUse: membersMayUse && this.supported(), allowedSites };
  }

  projectRoot(conversationId: string): Promise<string> {
    return this.deps.projectRoot(conversationId);
  }

  chatFolder(conversationId: string): string {
    return this.deps.chatFolder(conversationId);
  }

  tabs(conversationId: string): readonly ChromeTab[] {
    return this.chats.of(conversationId).tabs;
  }

  /** The computer does not tell a machine of the chat's other tabs (docs/parity-requirements.md). */
  elsewhere(): readonly PageElsewhere[] {
    return [];
  }

  activeTab(conversationId: string): ChromeTab | undefined {
    return this.chats.active(conversationId);
  }

  showsUsersPage(conversationId: string): boolean {
    return this.chats.showsUsersPage(conversationId);
  }

  openerOf(tabId: string): string | undefined {
    return this.chats.openerOf(tabId);
  }

  setOpener(tabId: string, member: string): void {
    this.chats.setOpener(tabId, member);
    const found = this.chats.entries().find(([, { tabs }]) => tabs.some(({ id }) => id === tabId));
    if (!found) return;
    const [conversationId, { tabs }] = found;
    tabs.find(({ id }) => id === tabId)!.openedByMember();
    this.tellSoon(conversationId);
  }

  addTab(conversationId: string, url: string, options: { background?: boolean; opener?: string } = {}): ChromeTab {
    return this.newTab(conversationId, url, options);
  }

  selectTab(conversationId: string, tabId: string): void {
    if (!this.chats.select(conversationId, tabId)) return;
    this.remember(conversationId);
    this.toFront(conversationId, tabId);
  }

  closeTab(conversationId: string, tabId: string): void {
    const tab = this.chats.remove(conversationId, tabId);
    if (!tab) return;
    this.picking.get(tab)?.abort();
    tab.close();
    this.remember(conversationId);
    this.changed(conversationId, tab);
  }

  control(tab: ChromeTab): PageControl {
    let control = this.controls.get(tab);
    if (!control) this.controls.set(tab, control = new PageControl(tab, (action) => tab.actedOn(action)));
    return control;
  }

  /** Kept with the tab: a computer that is away now sees it once it is back. */
  showPanel(conversationId: string, tabId: string): void {
    const tab = this.chats.of(conversationId).tabs.find(({ id }) => id === tabId);
    if (tab) tab.openedAt = Date.now();
    this.remember(conversationId);
    this.tellNow(conversationId);
    this.deps.tell({ type: "show", conversationId, tabId });
  }

  async keepPicture(conversationId: string, tab: ChromeTab, shown: { url: string; page: number }): Promise<void> {
    const jpeg = await this.control(tab).cardPicture(shown);
    if (!jpeg || !this.chats.has(conversationId)) return;
    const picture = { type: "picture", conversationId, url: shown.url, jpeg } as const;
    if (this.deps.tell(picture)) return;
    const key = `${conversationId} ${shown.url}`;
    this.waitingPictures.delete(key);
    this.waitingPictures.set(key, picture);
    const [oldest] = this.waitingPictures.keys();
    if (this.waitingPictures.size > WAITING_PICTURES_MAX) this.waitingPictures.delete(oldest!);
  }

  // --- the chats and the program -------------------------------------------------

  forgetChat(conversationId: string): void {
    // Its tabs of an earlier start go too.
    const known = this.store.chats.has(conversationId) || this.chats.has(conversationId);
    void this.store.forgetChat(conversationId).catch((error: Error) => this.deps.log("machine-browser.chat-not-forgotten", { message: error.message }));
    for (const tab of this.chats.forget(conversationId)) {
      this.picking.get(tab)?.abort();
      tab.close();
      this.view.tabChanged(conversationId, tab);
    }
    for (const [key, picture] of this.waitingPictures) if (picture.conversationId === conversationId) this.waitingPictures.delete(key);
    this.servers.forgetChat(conversationId, this.chatFolder(conversationId));
    if (known) this.deps.tell({ type: "chat", chat: { conversationId, tabs: [] } });
  }

  async quit(): Promise<void> {
    this.quitting = true;
    clearTimeout(this.setup);
    this.seat.leave();
    this.devServers.killAll();
    this.store.flush();
    await this.pages.close();
  }

  // ---------------------------------------------------------------------------

  private start(): ChromeStart {
    if (!this.settings) throw new Error(NO_SETTINGS);
    const { keepCookies, timeZone, languages } = this.settings;
    const profile = keepCookies ? "kept" : this.forgetsFirst ? "fresh" : "temporary";
    if (!keepCookies) this.forgetsFirst = false;
    return { profile, timeZone, languages: languages.join(",") };
  }

  /** Every page starts again: in another storage, or in the same one once `then` emptied it. */
  private async reopen(then?: () => Promise<void>): Promise<void> {
    const all = this.allTabs();
    for (const picking of this.picking.values()) picking.abort();
    for (const tab of all) tab.restart();
    const closed = this.pages.close(then);
    for (const tab of all) if (tab.onScreen()) tab.start();
    await closed;
  }

  /** Chrome is gone. A page the User sees comes back by itself. */
  private ended(problem: string | undefined): void {
    if (this.quitting) return;
    for (const tab of this.allTabs()) {
      tab.gone(problem);
      if (!problem && tab.onScreen()) tab.start();
    }
  }

  private allTabs(): ChromeTab[] {
    return this.chats.entries().flatMap(([, { tabs }]) => tabs);
  }

  private newTab(conversationId: string, url: string, { id = randomUUID(), page, ...options }: { id?: string; page?: ChromePage; background?: boolean; opener?: string; windowOf?: string } = {}): ChromeTab {
    const tab = this.makeTab(conversationId, { id, url: "", title: "" }, page);
    this.chats.add(conversationId, tab, options);
    if (url) tab.openSoon(url);
    this.remember(conversationId);
    this.changed(conversationId, tab);
    // The User's own is in front of her already.
    if (!options.background && (options.opener || page)) this.toFront(conversationId, tab.id);
    return tab;
  }

  /** The page of a server the User started: hers, as a link she opened. */
  private openForUser(conversationId: string, url: string): void {
    // Its chat may be gone by the time it answers.
    if (!this.chats.has(conversationId)) return;
    const same = this.chats.of(conversationId).tabs.find((tab) => tab.isAt(url));
    if (same?.state().problem) same.reload();
    if (same) return this.selectTab(conversationId, same.id);
    const front = this.chats.active(conversationId);
    if (!front || front.state().url) return this.toFront(conversationId, this.newTab(conversationId, url).id);
    // Her new tab, from whose list she started the server.
    front.openSoon(url);
    this.toFront(conversationId, front.id);
  }

  private pageOpened(opener: ChromePage, page: ChromePage, { background, window }: { background: boolean; window: boolean }): void {
    const found = this.tabOf(opener);
    if (!found) return page.close();
    this.control(found.tab).pageOpened(this.newTab(found.conversationId, "", { page, background, ...(window ? { windowOf: found.tab.id } : {}) }));
  }

  private tabOf(page: ChromePage): { conversationId: string; tab: ChromeTab } | undefined {
    for (const [conversationId, { tabs }] of this.chats.entries()) {
      const tab = tabs.find((item) => item.has(page));
      if (tab) return { conversationId, tab };
    }
    return undefined;
  }

  private makeTab(conversationId: string, stored: StoredTab, page?: ChromePage): ChromeTab {
    const tab: ChromeTab = new ChromeTab({
      ...stored,
      page,
      openPage: () => this.pages.open(),
      userAgent: () => this.pages.userAgent,
      colorScheme: () => this.settings?.colorScheme,
      onChanged: () => this.changed(conversationId, tab),
      onNavigated: () => this.remember(conversationId),
      onTold: (told) => this.view.told(tab, told)
    });
    // It answers the page's dialogs while nobody looks.
    this.control(tab);
    return tab;
  }

  private restore(conversationId: string): ChatTabList<ChromeTab> {
    const saved = this.store.chats.get(conversationId);
    const tabs = saved?.tabs.map((stored) => {
      const tab = this.makeTab(conversationId, stored);
      tab.openedAt = stored.openedAt;
      return tab;
    }) ?? [];
    return { tabs, activeTabId: tabs.find(({ id }) => id === saved?.activeTabId)?.id ?? tabs[0]?.id };
  }

  private remember(conversationId: string): void {
    if (this.quitting || !this.chats.has(conversationId)) return;
    const { tabs, activeTabId } = this.chats.of(conversationId);
    if (tabs.length === 0) this.store.chats.delete(conversationId);
    else {
      this.store.chats.set(conversationId, {
        tabs: tabs.map((tab) => {
          const { url, title, byMember } = tab.kept();
          return { id: tab.id, url, title, openedAt: tab.openedAt, membersPage: byMember };
        }),
        ...(activeTabId ? { activeTabId } : {})
      });
    }
    this.store.save();
  }

  private chatState(conversationId: string): MachineBrowserChat {
    const { tabs } = this.chats.of(conversationId);
    return {
      conversationId,
      tabs: tabs.map((tab) => ({
        ...tab.state(), windowOf: this.chats.windowOf(tab.id), openedAt: tab.openedAt, membersPage: tab.membersPage(), ...(this.chats.openerOf(tab.id) ? { byMember: true } : {})
      }))
    };
  }

  private changed(conversationId: string, tab: ChromeTab): void {
    this.tellSoon(conversationId);
    this.view.tabChanged(conversationId, tab);
  }

  private tellSoon(conversationId: string): void {
    if (this.telling.has(conversationId)) return;
    this.telling.set(conversationId, setTimeout(() => this.tellNow(conversationId), TELL_DELAY_MS));
  }

  private tellNow(conversationId: string): void {
    clearTimeout(this.telling.get(conversationId));
    this.telling.delete(conversationId);
    if (this.chats.has(conversationId)) this.deps.tell({ type: "chat", chat: this.chatState(conversationId) });
  }

  private toFront(conversationId: string, tabId: string): void {
    this.tellNow(conversationId);
    this.deps.tell({ type: "front", conversationId, tabId });
  }
}
