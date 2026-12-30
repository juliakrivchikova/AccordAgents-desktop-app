import { randomUUID } from "node:crypto";
import type { BrowserWindow, LoadURLOptions } from "electron";
import type { MachineBrowserAsk, MachineBrowserNews } from "../../../shared/machineBrowser";
import type { MachinePageAsk, MachinePageEvent } from "../../../shared/pageView";
import {
  browserAddress, browserSiteFromInput, isShowOpen,
  type BrowserChatState, type BrowserCommand, type BrowserDevServers, type BrowserEvent, type BrowserPickedElement, type BrowserPreferences, type BrowserPreferencesUpdate,
  type BrowserServerCommand, type BrowserShow, type BrowserSlot, type BrowserStill
} from "../../../shared/browser";
import { browserSession, clearBrowsingData } from "./browserSession";
import { BrowserStore, type StoredTab } from "./browserStore";
import { BrowserTab } from "./browserTab";
import { ChatTabs, type ChatBrowser, type ChatTabList, type ListedTab, type PageElsewhere } from "./chatBrowser";
import { DevServers } from "./devServers";
import { MachinePage, type MachinePageDependencies } from "./machinePage";
import { pixelsPerPoint } from "./machinePageWindows";
import { MachineTab, MachineTabs, type BrowserMachine } from "./machineTabs";
import { PageControl } from "./pageControl";
import { ProjectServers } from "./projectServers";

export interface BrowserServiceDependencies {
  /** Where the browser keeps its settings, tabs and pictures. */
  dataDir: string;
  window(): BrowserWindow | undefined;
  emit(event: BrowserEvent): void;
  /** The folder a chat works in: its project, else the chat's own. */
  projectRoot(conversationId: string): Promise<string>;
  /** The chat's own folder, which goes with it. */
  chatFolder(conversationId: string): string;
  /** Whether the chat is there: it may be deleted. */
  hasChat(conversationId: string): Promise<boolean>;
  openOutside(url: string): void;
  /** The machines this computer has, and a message to the browser of one. */
  machines(): BrowserMachine[] | undefined;
  askMachine(machineId: string, requestId: string, ask: MachineBrowserAsk): Promise<void>;
  /** The live picture of a machine's page: its room, and what the window is told of it. */
  openViewRoom: MachinePageDependencies["openRoom"];
  emitPage(event: MachinePageEvent): void;
  /** The settings that go to the machines too changed. */
  preferencesChanged(): void;
  log(event: string, payload: Record<string, unknown>): void;
}

/** Video has no odd side. */
function evenly(side: number): number {
  return Math.max(2, side - side % 2);
}

interface Picking {
  conversationId: string;
  tab: ListedTab;
  stop: AbortController;
}

/** The browser of every chat: which tabs it has, which one is on screen and
 *  where, and the dev servers of its project. A tab's page is on this computer,
 *  or in the Chrome of the machine its member works on (machineTabs.ts). */
export class BrowserService implements ChatBrowser {
  readonly servers: ProjectServers;
  private readonly store: BrowserStore;
  private readonly chats: ChatTabs<ListedTab>;
  private readonly machineTabs: MachineTabs;
  private readonly machinePage: MachinePage;
  private readonly controls = new WeakMap<BrowserTab, PageControl>();
  private slot?: BrowserSlot;
  private shown?: BrowserTab;
  private picking?: Picking;

  constructor(private readonly deps: BrowserServiceDependencies) {
    this.store = new BrowserStore(deps.dataDir, deps.log);
    this.chats = new ChatTabs((conversationId) => this.restore(conversationId));
    this.machineTabs = new MachineTabs({
      machines: deps.machines, send: deps.askMachine, tabs: this.chats, store: this.store, emit: deps.emit, log: deps.log,
      changed: (conversationId) => this.changed(conversationId),
      savePicture: (conversationId, url, jpeg) => this.savePicture(conversationId, url, jpeg),
      show: (conversationId, tabId) => this.showPanel(conversationId, tabId)
    });
    this.machinePage = new MachinePage({
      window: deps.window, openRoom: deps.openViewRoom, invite: (machineId) => this.machineTabs.view(machineId), emit: deps.emitPage, openOutside: deps.openOutside, log: deps.log,
      openTab: ({ conversationId, tab }, url) => { this.machineTabs.open(conversationId, tab.machineId, url, { background: true }); },
      command: ({ conversationId, tab }, type) => { void this.machineTabs.command(conversationId, tab, { type }).catch(this.notDoneThere); }
    });
    this.servers = new ProjectServers({
      projectRoot: deps.projectRoot, log: deps.log,
      changed: (conversationId, servers) => deps.emit({ type: "servers", conversationId, servers }),
      // Its chat may be gone by the time it answers.
      answers: (conversationId, url) => this.chats.has(conversationId) ? this.command(conversationId, { type: "open", address: url, reuseTab: true }) : Promise.resolve()
    });
  }

  get devServers(): DevServers {
    return this.servers.devServers;
  }

  // --- what the panel shows ------------------------------------------------

  state(conversationId: string): BrowserChatState {
    const { tabs, activeTabId } = this.chats.of(conversationId);
    return { conversationId, tabs: tabs.map((tab) => tab.state()), ...(activeTabId ? { activeTabId } : {}) };
  }

  setSlot(slot: BrowserSlot | undefined): void {
    this.slot = slot;
    // An element is picked on a page the User sees.
    if (this.picking && this.picking.conversationId !== slot?.conversationId) this.picking.stop.abort();
    this.layout();
  }

  /** The page on screen as a picture, to stand in for it while the app draws over it. */
  async still(conversationId: string): Promise<BrowserStill | undefined> {
    const { shown: tab, slot } = this;
    if (!tab || slot?.conversationId !== conversationId) return undefined;
    const bounds = tab.bounds();
    const zoom = this.zoom();
    const image = await tab.contents().capturePage();
    // Another tab or chat may have come to the front meanwhile.
    if (image.isEmpty() || this.slot?.conversationId !== conversationId || this.activeTab(conversationId) !== tab) return undefined;
    return {
      image: `data:image/jpeg;base64,${image.toJPEG(90).toString("base64")}`,
      x: bounds.x / zoom - slot.x, y: bounds.y / zoom - slot.y, width: bounds.width / zoom, height: bounds.height / zoom
    };
  }

  /** What the User did on the page of a machine's tab. */
  onMachinePage(tabId: string, ask: MachinePageAsk, paths: string[]): void {
    this.machinePage.take(tabId, ask, paths);
  }

  async command(conversationId: string, command: BrowserCommand): Promise<void> {
    const active = this.chats.active(conversationId);
    switch (command.type) {
      case "new-tab": {
        const url = command.url === undefined ? "" : browserAddress(command.url);
        if (url !== undefined) this.newTab(conversationId, url, active);
        return;
      }
      case "close-tab": return this.closeTab(conversationId, command.tabId);
      case "select-tab": return this.selectTab(conversationId, command.tabId);
      case "open": {
        const url = browserAddress(command.address);
        if (!url) throw new Error("This address cannot be opened here.");
        return this.open(conversationId, url, command, active);
      }
      case "open-outside": {
        const url = active?.state().url;
        if (url) this.deps.openOutside(url);
        return;
      }
      case "pick-element": return this.pickElement(conversationId);
      case "cancel-pick": return this.picking?.stop.abort();
    }
    if (active instanceof MachineTab) {
      // No DevTools for a page on a machine (docs/parity-requirements.md).
      return command.type === "dev-tools" ? undefined : this.machineTabs.command(conversationId, active, command);
    }
    if (!(active instanceof BrowserTab)) return;
    switch (command.type) {
      case "back": return active.goBack();
      case "forward": return active.goForward();
      case "reload": return active.state().url ? active.reload() : undefined;
      case "reload-uncached": return active.reload(true);
      case "stop": return active.stop();
      case "dev-tools": return active.contents().openDevTools({ mode: "detach" });
      case "viewport": return active.setViewport(command.viewport);
      case "color-scheme": return active.setColorScheme(command.colorScheme);
    }
  }

  /** A link never replaces the page being read; the address field does. */
  private async open(conversationId: string, url: string, { reuseTab, machineId }: { reuseTab?: boolean; machineId?: string }, active?: ListedTab): Promise<void> {
    const there = machineId !== undefined && this.machineTabs.hasBrowser(machineId) ? machineId : undefined;
    const same = reuseTab ? this.chats.of(conversationId).tabs.find((tab) =>
      tab instanceof BrowserTab ? there === undefined && tab.isAt(url) : tab instanceof MachineTab && tab.machineId === there && tab.state().url === url) : undefined;
    if (same) {
      this.selectTab(conversationId, same.id);
      // Its server may have started since.
      if (!same.state().problem) return;
      if (same instanceof BrowserTab) same.reload();
      else if (same instanceof MachineTab) await this.machineTabs.command(conversationId, same, { type: "reload" });
      return;
    }
    // An empty tab takes it where it is to be.
    const place = active instanceof MachineTab ? active.machineId : undefined;
    if (reuseTab && (!active || active.state().url || place !== there)) {
      if (there === undefined) this.addTab(conversationId, url);
      else this.machineTabs.open(conversationId, there, url);
    } else if (active instanceof MachineTab) await this.machineTabs.command(conversationId, active, { type: "open", address: url });
    else if (active instanceof BrowserTab) await active.open(url);
    else this.addTab(conversationId, url);
  }

  /** The User's own new tab is where the one in front is. */
  private newTab(conversationId: string, url: string, front?: ListedTab): void {
    if (front instanceof MachineTab) this.machineTabs.open(conversationId, front.machineId, url);
    else this.addTab(conversationId, url);
  }

  // --- tabs ----------------------------------------------------------------

  /** Those on this computer: a member here uses no other. */
  tabs(conversationId: string): readonly BrowserTab[] {
    return this.chats.of(conversationId).tabs.filter((tab): tab is BrowserTab => tab instanceof BrowserTab);
  }

  elsewhere(conversationId: string): readonly PageElsewhere[] {
    return this.machineTabs.membersPages(conversationId);
  }

  activeTab(conversationId: string): BrowserTab | undefined {
    const tab = this.chats.active(conversationId);
    return tab instanceof BrowserTab ? tab : undefined;
  }

  showsUsersPage(conversationId: string): boolean {
    return this.chats.showsUsersPage(conversationId);
  }

  openerOf(tabId: string): string | undefined {
    return this.chats.openerOf(tabId);
  }

  setOpener(tabId: string, member: string): void {
    this.chats.setOpener(tabId, member);
  }

  addTab(conversationId: string, url: string, { request, ...options }: { background?: boolean; opener?: string; request?: LoadURLOptions } = {}): BrowserTab {
    const tab = this.makeTab(conversationId, { id: randomUUID(), url, title: "" }, request);
    this.chats.add(conversationId, tab, options);
    if (url) tab.start();
    this.changed(conversationId);
    return tab;
  }

  selectTab(conversationId: string, tabId: string): void {
    if (!this.chats.select(conversationId, tabId)) return;
    this.changed(conversationId);
    const tab = this.chats.active(conversationId);
    if (tab instanceof MachineTab) void this.machineTabs.command(conversationId, tab, { type: "select" }).catch(this.notDoneThere);
  }

  closeTab(conversationId: string, tabId: string): void {
    const tab = this.chats.of(conversationId).tabs.find(({ id }) => id === tabId);
    if (tab instanceof MachineTab) return void this.machineTabs.command(conversationId, tab, { type: "close" }).catch(this.notDoneThere);
    this.chats.remove(conversationId, tabId);
    if (this.shown === tab) this.shown = undefined;
    if (tab instanceof BrowserTab) tab.close();
    this.changed(conversationId);
  }

  control(tab: BrowserTab): PageControl {
    let control = this.controls.get(tab);
    if (!control) this.controls.set(tab, control = new PageControl(tab));
    return control;
  }

  /** Kept until the window brought it up: there may be none now, or one still loading. */
  showPanel(conversationId: string, tabId?: string): void {
    this.store.shows.set(conversationId, tabId);
    this.store.save();
    this.deps.emit({ type: "show", conversationId, tabId });
  }

  /** The panels still to come up. Not for a page closed meanwhile: those left may be the User's. */
  panelsToShow(): BrowserShow[] {
    const shows = [...this.store.shows].map(([conversationId, tabId]): BrowserShow => ({ conversationId, tabId }));
    return shows.filter((show) => {
      const open = isShowOpen(show, this.chats.of(show.conversationId).tabs);
      if (!open) this.panelShown(show.conversationId);
      return open;
    });
  }

  /** The chat's panel came up, or there is nothing left to show in it. */
  panelShown(conversationId: string): void {
    if (this.store.shows.delete(conversationId)) this.store.save();
  }

  forgetChat(conversationId: string): void {
    if (this.picking?.conversationId === conversationId) this.picking.stop.abort();
    // Tabs on a machine nobody looked at since the start are closed there too.
    this.chats.of(conversationId);
    const tabs = this.chats.forget(conversationId);
    for (const tab of tabs) {
      if (this.shown === tab) this.shown = undefined;
      if (tab instanceof BrowserTab) tab.close();
    }
    this.machineTabs.forgetChat(conversationId, tabs);
    void this.store.forgetChat(conversationId).catch((error: Error) => this.deps.log("browser.pictures-not-removed", { message: error.message }));
    this.servers.forgetChat(conversationId, this.chatFolder(conversationId));
  }

  // --- machines --------------------------------------------------------------

  /** The machines this computer has, or how they are, changed. */
  machinesChanged(): void {
    this.machineTabs.machinesChanged();
  }

  machinesWithBrowser(): string[] {
    return (this.deps.machines() ?? []).filter(({ hasBrowser }) => hasBrowser).map(({ id }) => id);
  }

  /** What the browser of a machine says. */
  fromMachine(machineId: string, news: MachineBrowserNews): void {
    this.machineTabs.take(machineId, news);
  }

  private readonly notDoneThere = (error: Error): void => this.deps.log("browser.machine-not-asked", { message: error.message });

  // --- pictures of pages for the chat's cards --------------------------------

  async keepPicture(conversationId: string, tab: BrowserTab, shown: { url: string; page: number }): Promise<void> {
    const image = await this.control(tab).cardPicture(shown);
    if (image) await this.savePicture(conversationId, shown.url, Buffer.from(image, "base64"));
  }

  /** Of a chat deleted meanwhile, nothing is kept. */
  private async savePicture(conversationId: string, url: string, jpeg: Buffer): Promise<void> {
    if (!await this.deps.hasChat(conversationId)) return;
    await this.store.savePicture(conversationId, url, jpeg);
    if (await this.deps.hasChat(conversationId)) this.deps.emit({ type: "picture", conversationId, url });
    else await this.store.forgetChat(conversationId);
  }

  picture(conversationId: string, url: string): Promise<string | undefined> {
    return this.store.readPicture(conversationId, url);
  }

  // --- dev servers -----------------------------------------------------------

  projectRoot(conversationId: string): Promise<string> {
    return this.deps.projectRoot(conversationId);
  }

  chatFolder(conversationId: string): string {
    return this.deps.chatFolder(conversationId);
  }

  /** `machineId`: those of the project's copy there. */
  listServers(conversationId: string, machineId?: string): Promise<BrowserDevServers> {
    return machineId === undefined ? this.servers.list(conversationId) : this.machineTabs.servers(conversationId, machineId);
  }

  serverCommand(conversationId: string, command: BrowserServerCommand, machineId?: string): Promise<void> {
    return machineId === undefined ? this.servers.command(conversationId, command) : this.machineTabs.serverCommand(conversationId, machineId, command);
  }

  // --- settings --------------------------------------------------------------

  preferences(): BrowserPreferences {
    return this.store.preferences;
  }

  updatePreferences(update: BrowserPreferencesUpdate): BrowserPreferences {
    const { allowSite, forgetSite, ...values } = update;
    const before = this.store.preferences;
    const added = allowSite === undefined ? undefined : browserSiteFromInput(allowSite);
    if (allowSite !== undefined && !added) throw new Error("This is not a site's address.");
    const kept = before.allowedSites.filter((site) => site !== forgetSite && site !== added);
    this.store.preferences = { ...before, ...values, allowedSites: (added ? [...kept, added] : kept).sort() };
    this.store.save();
    if (before.keepCookies !== this.store.preferences.keepCookies) this.reopenTabs();
    this.deps.preferencesChanged();
    this.deps.emit({ type: "preferences", preferences: this.store.preferences });
    return this.store.preferences;
  }

  /** Both storages: what was kept before the User turned keeping off is still on disk.
   *  `machineId`: the data of the browser there. */
  async clearData(machineId?: string): Promise<void> {
    if (machineId !== undefined) return this.machineTabs.clearData(machineId);
    await Promise.all([true, false].map((kept) => clearBrowsingData(browserSession(kept))));
    this.reopenTabs();
  }

  /** The app's window closed or its page is gone: nothing is on screen. */
  windowGone(): void {
    this.setSlot(undefined);
  }

  quit(): void {
    this.devServers.killAll();
    this.store.flush();
  }

  // ---------------------------------------------------------------------------

  private restore(conversationId: string): ChatTabList<ListedTab> {
    const saved = this.store.chats.get(conversationId);
    const tabs: ListedTab[] = saved?.tabs.map((tab) => this.makeTab(conversationId, tab)) ?? [];
    for (const { at, ...tab } of saved?.machineTabs ?? []) tabs.splice(at, 0, this.machineTabs.restore(tab));
    return { tabs, activeTabId: tabs.find((tab) => tab.id === saved?.activeTabId)?.id ?? tabs[0]?.id };
  }

  private makeTab(conversationId: string, stored: StoredTab, request?: LoadURLOptions): BrowserTab {
    const tab: BrowserTab = new BrowserTab({
      ...stored,
      request,
      session: () => browserSession(this.store.preferences.keepCookies),
      onChanged: () => { this.emitTabs(conversationId); this.layout(); },
      onNavigated: () => this.remember(conversationId),
      host: {
        window: this.deps.window,
        openTab: (url, options) => { this.addTab(conversationId, url, options); },
        pageOpensTab: (url, options) => this.control(tab).pageOpened(this.addTab(conversationId, url, options)),
        closeTab: () => this.closeTab(conversationId, stored.id),
        openOutside: this.deps.openOutside,
        memberActs: () => this.control(tab).busy(),
        memberTypes: () => this.control(tab).typing(),
        shortcut: (shortcut) => {
          this.deps.window()?.webContents.focus();
          this.deps.emit({ type: "shortcut", conversationId, shortcut });
        }
      }
    });
    return tab;
  }

  private changed(conversationId: string): void {
    const { picking } = this;
    if (picking?.conversationId === conversationId && this.chats.active(conversationId) !== picking.tab) picking.stop.abort();
    this.remember(conversationId);
    this.emitTabs(conversationId);
    this.layout();
  }

  private emitTabs(conversationId: string): void {
    if (this.chats.has(conversationId)) this.deps.emit({ type: "tabs", state: this.state(conversationId) });
  }

  private remember(conversationId: string): void {
    if (!this.chats.has(conversationId)) return;
    const { tabs, activeTabId } = this.chats.of(conversationId);
    if (tabs.length > 0) {
      const machineTabs = tabs.flatMap((tab, at) => tab instanceof MachineTab ? [{ at, ...tab.stored() }] : []);
      this.store.chats.set(conversationId, {
        tabs: tabs.flatMap((tab): StoredTab[] => {
          if (!(tab instanceof BrowserTab)) return [];
          const { id, url, title } = tab.state();
          return [{ id, url, title }];
        }),
        ...(machineTabs.length ? { machineTabs } : {}), ...(activeTabId ? { activeTabId } : {})
      });
    } else this.store.chats.delete(conversationId);
    this.store.save();
  }

  private layout(): void {
    const { slot } = this;
    const front = slot && slot.width > 0 && slot.height > 0 ? this.chats.active(slot.conversationId) : undefined;
    const tab = front instanceof BrowserTab && !slot?.covered ? front : undefined;
    if (this.shown && this.shown !== tab) this.shown.detach();
    this.shown = tab;
    const zoom = this.zoom();
    const scaled = (value: number): number => Math.round(value * zoom);
    if (slot && tab) tab.place(this.deps.window(), { x: scaled(slot.x), y: scaled(slot.y), width: scaled(slot.width), height: scaled(slot.height) });
    const there = slot && front instanceof MachineTab ? front.state() : undefined;
    // The window draws it: what is over it covers it by itself.
    this.machinePage.show(slot && front instanceof MachineTab && there?.url && there.machine?.link === "connected" ? {
      conversationId: slot.conversationId, tab: front, width: evenly(scaled(slot.width)), height: evenly(scaled(slot.height)), scale: pixelsPerPoint(this.deps.window()), zoom
    } : undefined);
  }

  private zoom(): number {
    return this.deps.window()?.webContents.getZoomFactor() ?? 1;
  }

  /** The browser's storage changed or was cleared: every page starts again in it. */
  private reopenTabs(): void {
    this.picking?.stop.abort();
    this.shown = undefined;
    for (const [, { tabs }] of this.chats.entries()) {
      for (const tab of tabs) if (tab instanceof BrowserTab) tab.restart();
    }
    this.layout();
  }

  private async pickElement(conversationId: string): Promise<void> {
    const tab = this.chats.active(conversationId);
    const state = tab?.state();
    if (!tab || !state?.url || state.problem || state.machine && state.machine.link !== "connected") return;
    const before = this.picking;
    before?.stop.abort();
    // The shortcut pressed again ends it, as the button does.
    if (before?.tab === tab) return;
    const picking: Picking = { conversationId, tab, stop: new AbortController() };
    this.picking = picking;
    this.deps.emit({ type: "picking", conversationId, active: true });
    try {
      const element = tab instanceof MachineTab ? await this.pickThere(picking, tab) : tab instanceof BrowserTab ? await this.pickHere(picking, tab) : undefined;
      if (element) this.deps.emit({ type: "picked", element: { conversationId, ...element } });
    } catch (error) {
      // Its tab closed under it: there is nothing to say.
      if (!picking.stop.signal.aborted) throw error;
    } finally {
      if (this.picking === picking) this.picking = undefined;
      if (this.picking?.conversationId !== conversationId) this.deps.emit({ type: "picking", conversationId, active: false });
    }
  }

  private async pickHere({ stop }: Picking, tab: BrowserTab): Promise<Omit<BrowserPickedElement, "conversationId"> | undefined> {
    // Escape ends it: the keyboard goes to the page.
    tab.contents().focus();
    const element = await this.control(tab).pickElement(stop.signal);
    if (!element) return undefined;
    // The message goes on being written: the keyboard leaves the page.
    this.deps.window()?.webContents.focus();
    return { url: tab.pageUrl(), ...element };
  }

  private pickThere({ conversationId, stop }: Picking, tab: MachineTab): Promise<Omit<BrowserPickedElement, "conversationId"> | undefined> {
    stop.signal.addEventListener("abort", () => { void this.machineTabs.command(conversationId, tab, { type: "cancel-pick" }).catch(this.notDoneThere); }, { once: true });
    return this.machineTabs.pickElement(conversationId, tab);
  }
}
