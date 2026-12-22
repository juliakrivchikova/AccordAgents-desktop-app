import { randomUUID } from "node:crypto";
import type { BrowserWindow, Rectangle } from "electron";
import {
  browserAddress, browserSiteFromInput,
  type BrowserChatState, type BrowserCommand, type BrowserDevServers, type BrowserEvent, type BrowserPreferences, type BrowserPreferencesUpdate,
  type BrowserServerCommand, type BrowserSlot, type BrowserStill
} from "../../../shared/browser";
import { browserSession, clearBrowsingData } from "./browserSession";
import { BrowserStore, type StoredTab } from "./browserStore";
import { BrowserTab } from "./browserTab";
import { DevServers } from "./devServers";
import { PageControl } from "./pageControl";

/** The width a card's picture of a page is kept at: twice the card's own. */
const CARD_PICTURE_WIDTH = 720;
const CARD_PICTURE_QUALITY = 70;

export interface BrowserServiceDependencies {
  /** Where the browser keeps its settings, tabs and pictures. */
  dataDir: string;
  window(): BrowserWindow | undefined;
  emit(event: BrowserEvent): void;
  /** The folder a chat works in: its project, else the chat's own. */
  projectRoot(conversationId: string): Promise<string>;
  openOutside(url: string): void;
  log(event: string, payload: Record<string, unknown>): void;
}

interface ChatTabs {
  tabs: BrowserTab[];
  activeTabId?: string;
}

/** The browser of every chat: which tabs it has, which one is on screen and
 *  where, and the dev servers of its project. */
export class BrowserService {
  readonly devServers: DevServers;
  private readonly store: BrowserStore;
  private readonly chats = new Map<string, ChatTabs>();
  private readonly controls = new WeakMap<BrowserTab, PageControl>();
  /** The chats whose panels asked for a project's servers. */
  private readonly serverViewers = new Map<string, Set<string>>();
  private slot?: BrowserSlot;
  private shown?: BrowserTab;
  private picking?: AbortController;

  constructor(private readonly deps: BrowserServiceDependencies) {
    this.store = new BrowserStore(deps.dataDir, deps.log);
    this.devServers = new DevServers((root) => {
      for (const conversationId of this.serverViewers.get(root) ?? []) void this.emitServers(conversationId);
    });
  }

  // --- what the panel shows ------------------------------------------------

  state(conversationId: string): BrowserChatState {
    const { tabs, activeTabId } = this.chat(conversationId);
    return { conversationId, tabs: tabs.map((tab) => tab.state()), ...(activeTabId ? { activeTabId } : {}) };
  }

  setSlot(slot: BrowserSlot | undefined): void {
    this.slot = slot;
    this.layout();
  }

  /** The page on screen as a picture, to stand in for it while the app draws over it. */
  async still(conversationId: string): Promise<BrowserStill | undefined> {
    const tab = this.shown;
    if (!tab || !this.slot || this.slot.conversationId !== conversationId) return undefined;
    const bounds = tab.bounds();
    const image = await tab.contents().capturePage();
    if (image.isEmpty() || !this.slot) return undefined;
    const zoom = this.zoom();
    return {
      image: `data:image/jpeg;base64,${image.toJPEG(90).toString("base64")}`,
      x: bounds.x / zoom - this.slot.x, y: bounds.y / zoom - this.slot.y, width: bounds.width / zoom, height: bounds.height / zoom
    };
  }

  async command(conversationId: string, command: BrowserCommand): Promise<void> {
    const active = this.activeTab(conversationId);
    switch (command.type) {
      case "new-tab": {
        const url = command.url === undefined ? "" : browserAddress(command.url);
        if (url !== undefined) this.addTab(conversationId, url);
        return;
      }
      case "close-tab": return this.closeTab(conversationId, command.tabId);
      case "select-tab": return this.selectTab(conversationId, command.tabId);
      case "open": {
        const url = browserAddress(command.address);
        if (!url) throw new Error("This address cannot be opened here.");
        const same = command.reuseTab ? this.chat(conversationId).tabs.find((tab) => tab.state().url === url) : undefined;
        if (same) {
          this.selectTab(conversationId, same.id);
          // Its server may have started since.
          if (same.state().problem) same.reload();
          return;
        }
        // A link never replaces the page being read; the address field does.
        if (!active || command.reuseTab && active.state().url) this.addTab(conversationId, url);
        else await active.open(url);
        return;
      }
      case "back": return active?.contents().navigationHistory.goBack();
      case "forward": return active?.contents().navigationHistory.goForward();
      case "reload": return active?.reload();
      case "stop": return active?.contents().stop();
      case "open-outside": {
        const url = active?.state().url;
        if (url) this.deps.openOutside(url);
        return;
      }
      case "dev-tools": return active?.contents().openDevTools({ mode: "detach" });
      case "pick-element": return this.pickElement(conversationId);
      case "cancel-pick": return this.picking?.abort();
      case "viewport": {
        active?.setViewport(command.viewport);
        return this.layout();
      }
      case "color-scheme": return active?.setColorScheme(command.colorScheme);
    }
  }

  // --- tabs ----------------------------------------------------------------

  tabs(conversationId: string): readonly BrowserTab[] {
    return this.chat(conversationId).tabs;
  }

  activeTab(conversationId: string): BrowserTab | undefined {
    const { tabs, activeTabId } = this.chat(conversationId);
    return tabs.find((tab) => tab.id === activeTabId);
  }

  addTab(conversationId: string, url: string, options: { background?: boolean } = {}): BrowserTab {
    const chat = this.chat(conversationId);
    const tab = this.makeTab(conversationId, { id: randomUUID(), url, title: "" });
    const at = chat.tabs.findIndex((item) => item.id === chat.activeTabId);
    chat.tabs.splice(at + 1, 0, tab);
    if (!options.background || !chat.activeTabId) chat.activeTabId = tab.id;
    if (url) tab.contents();
    this.changed(conversationId);
    return tab;
  }

  selectTab(conversationId: string, tabId: string): void {
    const chat = this.chat(conversationId);
    if (!chat.tabs.some((tab) => tab.id === tabId)) return;
    this.picking?.abort();
    chat.activeTabId = tabId;
    this.changed(conversationId);
  }

  closeTab(conversationId: string, tabId: string): void {
    const chat = this.chat(conversationId);
    const at = chat.tabs.findIndex((tab) => tab.id === tabId);
    if (at < 0) return;
    const [tab] = chat.tabs.splice(at, 1);
    if (chat.activeTabId === tabId) {
      this.picking?.abort();
      chat.activeTabId = (chat.tabs[at] ?? chat.tabs[at - 1])?.id;
    }
    if (this.shown === tab) this.shown = undefined;
    tab!.close();
    this.changed(conversationId);
  }

  control(tab: BrowserTab): PageControl {
    let control = this.controls.get(tab);
    if (!control) this.controls.set(tab, control = new PageControl(tab, this.deps.window));
    return control;
  }

  /** A member opened a page here: the User may see it. */
  showPanel(conversationId: string): void {
    this.deps.emit({ type: "show", conversationId });
  }

  forgetChat(conversationId: string): void {
    for (const tab of this.chats.get(conversationId)?.tabs ?? []) {
      if (this.shown === tab) this.shown = undefined;
      tab.close();
    }
    this.chats.delete(conversationId);
    for (const viewers of this.serverViewers.values()) viewers.delete(conversationId);
    void this.store.forgetChat(conversationId).catch((error: Error) => this.deps.log("browser.pictures-not-removed", { message: error.message }));
  }

  // --- pictures of pages for the chat's cards --------------------------------

  async keepPicture(conversationId: string, tab: BrowserTab): Promise<void> {
    const { url, problem } = tab.state();
    if (!url || problem) return;
    const image = await this.control(tab).picture();
    if (image.isEmpty()) return;
    await this.store.savePicture(conversationId, url, image.resize({ width: CARD_PICTURE_WIDTH, quality: "best" }).toJPEG(CARD_PICTURE_QUALITY));
  }

  picture(conversationId: string, url: string): Promise<string | undefined> {
    return this.store.readPicture(conversationId, url);
  }

  // --- dev servers -----------------------------------------------------------

  projectRoot(conversationId: string): Promise<string> {
    return this.deps.projectRoot(conversationId);
  }

  async servers(conversationId: string): Promise<BrowserDevServers> {
    const root = await this.projectRoot(conversationId);
    const viewers = this.serverViewers.get(root) ?? new Set<string>();
    this.serverViewers.set(root, viewers.add(conversationId));
    return this.devServers.list(root);
  }

  async serverCommand(conversationId: string, command: BrowserServerCommand): Promise<void> {
    const root = await this.projectRoot(conversationId);
    switch (command.type) {
      case "start": {
        const { url, ready } = await this.devServers.start(root, await this.devServers.find(root, command.name));
        void ready.then(() => this.command(conversationId, { type: "open", address: url, reuseTab: true }))
          .catch((error: Error) => this.deps.log("browser.server-page-not-opened", { message: error.message }));
        return;
      }
      case "stop": return this.devServers.stop(root, command.name);
      case "stop-all": return this.devServers.stopAll(root);
      case "auto-verify": return this.devServers.setAutoVerify(root, command.enabled);
      case "create-config": return this.devServers.createConfig(root);
    }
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
    this.deps.emit({ type: "preferences", preferences: this.store.preferences });
    return this.store.preferences;
  }

  async clearData(): Promise<void> {
    await clearBrowsingData(browserSession(this.store.preferences.keepCookies));
    for (const { tabs } of this.chats.values()) {
      for (const tab of tabs) if (tab.started()) tab.reload();
    }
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

  private chat(conversationId: string): ChatTabs {
    let chat = this.chats.get(conversationId);
    if (!chat) {
      const saved = this.store.chats.get(conversationId);
      const tabs = saved?.tabs.map((tab) => this.makeTab(conversationId, tab)) ?? [];
      chat = { tabs, activeTabId: tabs.find((tab) => tab.id === saved?.activeTabId)?.id ?? tabs[0]?.id };
      this.chats.set(conversationId, chat);
    }
    return chat;
  }

  private makeTab(conversationId: string, stored: StoredTab): BrowserTab {
    return new BrowserTab({
      ...stored,
      session: browserSession(this.store.preferences.keepCookies),
      onChanged: () => { this.emitTabs(conversationId); this.layout(); },
      onNavigated: () => this.remember(conversationId),
      host: {
        window: this.deps.window,
        openTab: (url, options) => { this.addTab(conversationId, url, options); },
        closeTab: () => this.closeTab(conversationId, stored.id),
        openOutside: this.deps.openOutside,
        shortcut: (shortcut) => {
          this.deps.window()?.webContents.focus();
          this.deps.emit({ type: "shortcut", conversationId, shortcut });
        }
      }
    });
  }

  private changed(conversationId: string): void {
    this.remember(conversationId);
    this.emitTabs(conversationId);
    this.layout();
  }

  private emitTabs(conversationId: string): void {
    if (this.chats.has(conversationId)) this.deps.emit({ type: "tabs", state: this.state(conversationId) });
  }

  private async emitServers(conversationId: string): Promise<void> {
    this.deps.emit({ type: "servers", conversationId, servers: await this.servers(conversationId) });
  }

  private remember(conversationId: string): void {
    const chat = this.chats.get(conversationId);
    if (!chat) return;
    const tabs = chat.tabs.map((tab): StoredTab => {
      const { id, url, title } = tab.state();
      return { id, url, title };
    });
    if (tabs.length > 0) this.store.chats.set(conversationId, { tabs, ...(chat.activeTabId ? { activeTabId: chat.activeTabId } : {}) });
    else this.store.chats.delete(conversationId);
    this.store.save();
  }

  private layout(): void {
    const slot = this.slot;
    const tab = slot && !slot.covered && slot.width > 0 && slot.height > 0 ? this.activeTab(slot.conversationId) : undefined;
    if (this.shown && this.shown !== tab) this.shown.detach();
    this.shown = tab;
    if (!slot || !tab) return;
    const zoom = this.zoom();
    const scaled = (value: number): number => Math.round(value * zoom);
    const area: Rectangle = { x: scaled(slot.x), y: scaled(slot.y), width: scaled(slot.width), height: scaled(slot.height) };
    tab.place(this.deps.window(), area);
  }

  private zoom(): number {
    return this.deps.window()?.webContents.getZoomFactor() ?? 1;
  }

  /** The browser's storage changed: every page starts again in the new one. */
  private reopenTabs(): void {
    this.shown = undefined;
    for (const [conversationId, chat] of this.chats) {
      chat.tabs = chat.tabs.map((tab) => {
        const { id, url, title } = tab.state();
        tab.close();
        return this.makeTab(conversationId, { id, url, title });
      });
      this.emitTabs(conversationId);
    }
    this.layout();
  }

  private async pickElement(conversationId: string): Promise<void> {
    const tab = this.activeTab(conversationId);
    if (!tab?.state().url) return;
    this.picking?.abort();
    const picking = new AbortController();
    this.picking = picking;
    this.deps.emit({ type: "picking", conversationId, active: true });
    try {
      const element = await this.control(tab).pickElement(picking.signal);
      if (!element) return;
      // The message goes on being written: the keyboard leaves the page.
      this.deps.window()?.webContents.focus();
      this.deps.emit({ type: "picked", element: { conversationId, url: tab.state().url, ...element } });
    } finally {
      if (this.picking === picking) this.picking = undefined;
      this.deps.emit({ type: "picking", conversationId, active: false });
    }
  }
}
