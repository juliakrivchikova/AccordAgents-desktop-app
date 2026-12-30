import { randomUUID } from "node:crypto";
import { isBrowserPageUrl, type BrowserCommand, type BrowserDevServers, type BrowserEvent, type BrowserServerCommand, type BrowserTabMachine, type BrowserTabState } from "../../../shared/browser";
import type { MachineBrowserAsk, MachineBrowserChat, MachineBrowserNews, MachinePickedElement, MachineTabCommand } from "../../../shared/machineBrowser";
import type { ChatTabs, ListedTab, PageElsewhere } from "./chatBrowser";
import type { MachineTabStore, StoredMachineTab } from "./browserStore";

/** A machine that went away is waited for this long before its pages say so. */
const RETURN_WAIT_MS = 20_000;
const ANSWER_WAIT_MS = 30_000;
/** Whose a member's tab there is: its machine knows which member. */
const A_MEMBER = "a member on its machine";

/** One machine as the computer sees it now. */
export interface BrowserMachine {
  id: string;
  name: string;
  connected: boolean;
  /** Its program has a browser (the hello says so). */
  hasBrowser: boolean;
}

export interface MachineTabsDependencies {
  /** Undefined until they were read. */
  machines(): BrowserMachine[] | undefined;
  /** Sends to a machine that is connected; throws otherwise. */
  send(machineId: string, requestId: string, ask: MachineBrowserAsk): Promise<void>;
  tabs: ChatTabs<ListedTab>;
  store: MachineTabStore;
  changed(conversationId: string): void;
  emit(event: BrowserEvent): void;
  /** A member opened a page: the chat's panel comes up with its tab. */
  show(conversationId: string, tabId?: string): void;
  savePicture(conversationId: string, url: string, jpeg: Buffer): Promise<void>;
  log(event: string, payload: Record<string, unknown>): void;
}

interface Waiting {
  machineId: string;
  resolve(result: unknown): void;
  reject(error: Error): void;
}

/** A tab whose page a machine's Chrome has, as the panel lists it. */
export class MachineTab implements ListedTab {
  readonly id: string;
  /** The last page a member opened in it that the panel came up for. */
  openedAt?: number;
  /** MachineBrowserTab.membersPage. */
  membersPage = false;

  constructor(readonly machineId: string, private known: BrowserTabState, private readonly machine: () => BrowserTabMachine,
    public untold?: StoredMachineTab["untold"]) {
    this.id = known.id;
  }

  state(): BrowserTabState {
    const machine = this.machine();
    const { known } = this;
    if (machine.link === "connected") return { ...known, machine };
    // Of one that is away nothing can be done but wait.
    const { problem: _problem, ...rest } = known;
    return { ...rest, machine, loading: machine.link === "connecting" && Boolean(known.url), canGoBack: false, canGoForward: false };
  }

  take(state: BrowserTabState, membersPage: boolean): void {
    this.membersPage = membersPage;
    this.known = { ...state, id: this.id, machine: undefined };
    if (this.untold === "tab") this.untold = undefined;
  }

  /** What was asked for shows at once; the machine's own word replaces it. */
  expect(url: string): void {
    this.membersPage = false;
    this.known = { ...this.known, url, title: "", favicon: undefined, problem: undefined, loading: true };
  }

  stored(): StoredMachineTab {
    const { known: { id, url, title }, machineId, openedAt, untold, membersPage } = this;
    // Some addresses are not opened again (a blob: one); the tab is there still, and so is what the panel came up for.
    return { id, url: isBrowserPageUrl(url) ? url : "", title, machineId, ...(openedAt ? { openedAt } : {}), ...(untold ? { untold } : {}), ...(membersPage ? { membersPage } : {}) };
  }
}

/** The tabs of machines' browsers in the chats' panels: what the machines
 *  say of them, and what the User does with them. */
export class MachineTabs {
  private readonly waiting = new Map<string, Waiting>();
  /** When each machine that is away was last there, or was first asked about. */
  private readonly lost = new Map<string, number>();
  private readonly forgotten = new Set<string>();
  private readonly names = new Map<string, string>();
  /** Those that are here and have said which tabs they have. */
  private connected = new Set<string>();
  private readonly greeted = new Set<string>();

  constructor(private readonly deps: MachineTabsDependencies) {}

  restore({ machineId, untold, openedAt, membersPage = false, ...tab }: StoredMachineTab): MachineTab {
    const restored = this.tab(machineId, { ...tab, loading: false, canGoBack: false, canGoForward: false }, untold);
    restored.openedAt = openedAt;
    restored.membersPage = membersPage;
    return restored;
  }

  /** The pages members have open there. Of a program that does not say whose a page is, none: it may be the User's. */
  membersPages(conversationId: string): PageElsewhere[] {
    const { tabs, activeTabId } = this.deps.tabs.of(conversationId);
    return tabs.flatMap((tab) => {
      if (!(tab instanceof MachineTab) || !tab.membersPage) return [];
      const { id, url, title } = tab.state();
      const { name, link } = this.placeOf(tab.machineId);
      return url ? [{ id, url, title, device: name, connected: link === "connected", front: id === activeTabId }] : [];
    });
  }

  /** The machine a new tab beside `front` opens on. */
  hasBrowser(machineId: string): boolean {
    return this.machine(machineId)?.hasBrowser === true;
  }

  /** The machines the computer has, or how they are, changed. */
  machinesChanged(): void {
    const machines = this.deps.machines();
    if (!machines) return;
    const here = new Set(machines.filter(({ connected, hasBrowser }) => connected && hasBrowser).map(({ id }) => id));
    for (const id of this.greeted) if (!here.has(id)) this.greeted.delete(id);
    const before = this.connected;
    this.connected = new Set(this.greeted);
    for (const machineId of before) {
      if (this.connected.has(machineId)) continue;
      this.waitFor(machineId);
      for (const [requestId, waiting] of this.waiting) {
        if (waiting.machineId !== machineId) continue;
        this.waiting.delete(requestId);
        waiting.reject(new Error(`${this.nameOf(machineId)} disconnected.`));
      }
    }
    for (const machineId of this.connected) this.lost.delete(machineId);
    const known = new Set(machines.map(({ id }) => id));
    for (const [conversationId, { tabs }] of this.deps.tabs.entries()) {
      const own = tabs.filter((tab): tab is MachineTab => tab instanceof MachineTab);
      // A machine removed from the app takes its tabs along.
      for (const tab of own) if (!known.has(tab.machineId)) this.deps.tabs.remove(conversationId, tab.id);
      if (own.some(({ machineId }) => !known.has(machineId) || before.has(machineId) !== this.connected.has(machineId))) this.deps.changed(conversationId);
    }
  }

  take(machineId: string, news: MachineBrowserNews): void {
    switch (news.type) {
      case "chats":
        this.greeted.add(machineId);
        this.machinesChanged();
        return this.takeAll(machineId, news.chats);
      case "chat": return void this.takeChat(machineId, news.chat);
      case "front": {
        const front = this.deps.tabs.active(news.conversationId);
        const there = front instanceof MachineTab && front.machineId === machineId;
        // A page the User reads elsewhere stays in front of her.
        if (this.forgotten.has(news.conversationId) || !there && this.deps.tabs.showsUsersPage(news.conversationId)) return;
        if (this.deps.tabs.select(news.conversationId, news.tabId)) this.deps.changed(news.conversationId);
        return;
      }
      case "show":
        // A program that names the tab said so with its `openedAt`.
        return news.tabId || this.forgotten.has(news.conversationId) ? undefined : this.deps.show(news.conversationId);
      case "servers": return this.deps.emit({ type: "servers", conversationId: news.conversationId, machineId, servers: news.servers });
      case "saved": return this.deps.emit({ type: "saved", conversationId: news.conversationId, name: news.name, machine: this.nameOf(machineId), ...(news.failed ? { failed: true } : {}) });
      case "picture":
        void this.deps.savePicture(news.conversationId, news.url, Buffer.from(news.jpeg, "base64"))
          .catch((error: Error) => this.deps.log("browser.picture-not-kept", { message: error.message }));
        return;
      case "answer": {
        const waiting = this.waiting.get(news.requestId);
        this.waiting.delete(news.requestId);
        if (news.error === undefined) waiting?.resolve(news.result);
        else waiting?.reject(new Error(news.error));
      }
    }
  }

  open(conversationId: string, machineId: string, url: string, { background = false } = {}): MachineTab {
    const tab = this.tab(machineId, { id: randomUUID(), url, title: "", loading: Boolean(url), canGoBack: false, canGoForward: false }, "tab");
    this.deps.tabs.add(conversationId, tab, { background });
    this.deps.changed(conversationId);
    if (this.connected.has(machineId)) void this.ask(machineId, { type: "new-tab", conversationId, tabId: tab.id, url, background }).catch(this.notDone);
    return tab;
  }

  /** What the User does with one of these tabs. */
  async command(conversationId: string, tab: MachineTab, command: Exclude<MachineTabCommand, { type: "pick-element" }>): Promise<void> {
    if (command.type === "close") {
      // Closed there too, now or once it is back.
      this.deps.store.add(tab.machineId, tab.id);
      this.deps.tabs.remove(conversationId, tab.id);
      this.deps.changed(conversationId);
    } else if (command.type === "open") {
      tab.expect(command.address);
      if (!this.connected.has(tab.machineId)) tab.untold ??= "address";
      this.deps.changed(conversationId);
    }
    if (this.connected.has(tab.machineId)) await this.ask(tab.machineId, { type: "tab", conversationId, tabId: tab.id, command });
  }

  /** The element she clicks on its page; nothing when she did not. */
  async pickElement(conversationId: string, tab: MachineTab): Promise<MachinePickedElement | undefined> {
    return await this.ask(tab.machineId, { type: "tab", conversationId, tabId: tab.id, command: { type: "pick-element" } }, 0) as MachinePickedElement | undefined;
  }

  async servers(conversationId: string, machineId: string): Promise<BrowserDevServers> {
    return await this.ask(machineId, { type: "servers", conversationId }) as BrowserDevServers;
  }

  async serverCommand(conversationId: string, machineId: string, command: BrowserServerCommand): Promise<void> {
    await this.ask(machineId, { type: "server-command", conversationId, command });
  }

  /** The machine comes to the room of the live picture. */
  async view(machineId: string): Promise<void> {
    await this.ask(machineId, { type: "view" });
  }

  async clearData(machineId: string): Promise<void> {
    await this.ask(machineId, { type: "clear-data" });
  }

  /** Its tabs went with the chat: they are closed on their machines too. */
  forgetChat(conversationId: string, tabs: readonly ListedTab[]): void {
    this.forgotten.add(conversationId);
    for (const tab of tabs) {
      if (!(tab instanceof MachineTab)) continue;
      this.deps.store.add(tab.machineId, tab.id);
      if (this.connected.has(tab.machineId)) {
        void this.ask(tab.machineId, { type: "tab", conversationId, tabId: tab.id, command: { type: "close" } }).catch(this.notDone);
      }
    }
  }

  // ---------------------------------------------------------------------------

  private readonly notDone = (error: Error): void => this.deps.log("browser.machine-not-asked", { message: error.message });

  private tab(machineId: string, state: BrowserTabState, untold?: StoredMachineTab["untold"]): MachineTab {
    return new MachineTab(machineId, state, () => this.placeOf(machineId), untold);
  }

  private machine(machineId: string): BrowserMachine | undefined {
    return this.deps.machines()?.find(({ id }) => id === machineId);
  }

  private nameOf(machineId: string): string {
    const name = this.machine(machineId)?.name;
    if (name) this.names.set(machineId, name);
    return name ?? this.names.get(machineId) ?? "The machine";
  }

  private placeOf(machineId: string): BrowserTabMachine {
    const link = this.connected.has(machineId) ? "connected" : Date.now() - this.waitFor(machineId) < RETURN_WAIT_MS ? "connecting" : "away";
    return { id: machineId, name: this.nameOf(machineId), link };
  }

  /** Since when a machine that is away is waited for: once the wait is over its tabs say so. */
  private waitFor(machineId: string): number {
    const since = this.lost.get(machineId);
    if (since !== undefined) return since;
    this.lost.set(machineId, Date.now());
    setTimeout(() => {
      if (this.connected.has(machineId)) return;
      for (const [conversationId, { tabs }] of this.deps.tabs.entries()) {
        if (tabs.some((tab) => tab instanceof MachineTab && tab.machineId === machineId)) this.deps.changed(conversationId);
      }
    }, RETURN_WAIT_MS + 50).unref();
    return Date.now();
  }

  private takeAll(machineId: string, chats: MachineBrowserChat[]): void {
    const there = new Map(chats.map((chat) => [chat.conversationId, chat]));
    // Its tabs in the others are gone there, also in a chat nobody opened here since the start.
    for (const conversationId of this.deps.store.chatsWith(machineId)) if (!there.has(conversationId)) there.set(conversationId, { conversationId, tabs: [] });
    this.deps.store.keepOnly(machineId, chats.flatMap(({ tabs }) => tabs.map(({ id }) => id)));
    for (const chat of there.values()) {
      for (const { id } of chat.tabs) {
        if (this.deps.store.has(machineId, id)) {
          void this.ask(machineId, { type: "tab", conversationId: chat.conversationId, tabId: id, command: { type: "close" } }).catch(this.notDone);
        }
      }
      const front = this.deps.tabs.active(chat.conversationId);
      const opened = this.takeChat(machineId, chat);
      // Whose a tab from before the app started is, the machine just said.
      const reading = front && front === this.deps.tabs.active(chat.conversationId) && this.deps.tabs.showsUsersPage(chat.conversationId);
      // Opened while the two were apart: in front, where it would have come.
      if (opened && !reading) this.take(machineId, { type: "front", conversationId: chat.conversationId, tabId: opened.id });
      this.tellWanted(machineId, chat.conversationId);
    }
  }

  /** The page a member opened last, of those the panel did not come up for yet. */
  private takeChat(machineId: string, { conversationId, tabs }: MachineBrowserChat): MachineTab | undefined {
    if (this.forgotten.has(conversationId)) return undefined;
    const list = this.deps.tabs;
    const own = list.of(conversationId).tabs.filter((tab): tab is MachineTab => tab instanceof MachineTab && tab.machineId === machineId);
    for (const tab of own) if (tab.untold !== "tab" && !tabs.some(({ id }) => id === tab.id)) list.remove(conversationId, tab.id);
    let opened: MachineTab | undefined;
    for (const { byMember, windowOf, openedAt, membersPage = false, ...state } of tabs) {
      if (this.deps.store.has(machineId, state.id)) continue;
      const known = own.find(({ id }) => id === state.id);
      const tab = known ?? this.tab(machineId, state);
      if (known) {
        // An address it was not told of yet is the one she is shown.
        if (known.untold !== "address") known.take(state, membersPage);
        if (byMember) list.setOpener(state.id, A_MEMBER);
      } else {
        tab.membersPage = membersPage;
        list.add(conversationId, tab, { background: true, windowOf, ...(byMember ? { opener: A_MEMBER } : {}) });
      }
      if (openedAt === undefined || openedAt === tab.openedAt) continue;
      tab.openedAt = openedAt;
      if (!opened || openedAt > opened.openedAt!) opened = tab;
    }
    this.deps.changed(conversationId);
    if (opened) this.deps.show(conversationId, opened.id);
    return opened;
  }

  /** What the User did to its tabs while it was away. */
  private tellWanted(machineId: string, conversationId: string): void {
    for (const tab of this.deps.tabs.of(conversationId).tabs) {
      if (!(tab instanceof MachineTab) || tab.machineId !== machineId) continue;
      const { untold } = tab;
      const { url } = tab.stored();
      if (untold === "tab") void this.ask(machineId, { type: "new-tab", conversationId, tabId: tab.id, url }).catch(this.notDone);
      else if (untold) void this.ask(machineId, { type: "tab", conversationId, tabId: tab.id, command: { type: "open", address: url } }).catch(this.notDone);
      if (untold === "address") tab.untold = undefined;
    }
  }

  /** `waitMs`: 0 waits as long as the machine is there. */
  private ask(machineId: string, ask: MachineBrowserAsk, waitMs = ANSWER_WAIT_MS): Promise<unknown> {
    if (!this.connected.has(machineId)) return Promise.reject(new Error(`${this.nameOf(machineId)} is not connected.`));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = waitMs ? setTimeout(() => {
        this.waiting.delete(requestId);
        reject(new Error(`${this.nameOf(machineId)} did not answer.`));
      }, waitMs) : undefined;
      this.waiting.set(requestId, {
        machineId,
        resolve: (result) => { clearTimeout(timer); resolve(result); },
        reject: (error) => { clearTimeout(timer); reject(error); }
      });
      this.deps.send(machineId, requestId, ask).catch((error: Error) => {
        this.waiting.get(requestId)?.reject(error);
        this.waiting.delete(requestId);
      });
    });
  }
}
