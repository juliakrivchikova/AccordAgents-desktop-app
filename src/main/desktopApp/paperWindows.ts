import type { BrowserWindow, WebContents } from "electron";

import { t } from "../../shared/i18n";
import { sessionsViewNamesOf } from "../../shared/sessionsViewText";
import type { ChatParticipant, Conversation, OpenPaperRequest, PaperChat, PaperTab, PapersInWindows, PaperTabsChange, PaperWindowState, ReadingPlace } from "../../shared/types";
import { bringWindowForward, fadeWindow } from "../services/backgroundTestCopy";
import { createFileEditFlusher } from "../services/filePanelWindow";
import { PaperTabs, type TabSeat } from "../services/paperTabs";
import { PaperViews } from "../services/paperViews";
import type { DesktopApp } from "./desktopApp";
import { loadSidePage, openSideWindow } from "./sideWindow";
import { sendToMainWindow } from "./windowState";

const PAGE = "papers";
/** Under this width its two columns give way to one text, which needs so much for its rows of buttons. */
const SIZE = { width: 1280, height: 860, minWidth: 560, minHeight: 420 };
/** The row of tabs is the window's title row (--app-window-header-height), as the page counts: the View menu's zoom makes it higher on the screen. */
const TABS_HEIGHT = 46;
/** A tab taken out from the menu: its window stands so far from the one it was in. */
const STEP = 32;
const HELD_OPACITY = 0.6;

interface Opened {
  window: BrowserWindow;
  flusher: ReturnType<typeof createFileEditFlusher>;
}

/** A tab held by the pointer outside the row it was taken from: it is a window already, which goes with the pointer. */
interface Held {
  artifactId: string;
  /** Its window; the one it was alone in is its own. */
  window: number;
  /** Where it goes back to: to its place in another window, or the window itself to where it stood. */
  from: TabSeat | { x: number; y: number };
  /** Where it is read, for the window it is dropped into. */
  place?: ReadingPlace;
  over?: { window: number; x: number; index?: number };
}

/** The windows of papers (shared/types/paperWindows.ts): which tabs stand in which, and what they are told. */
export class PaperWindows {
  private readonly tabs = new PaperTabs();
  private readonly opened = new Map<number, Opened>();
  /** The windows on her screen, as their pages tell. */
  private readonly seen = new Set<number>();
  private held?: Held;
  private told = "";
  private links = 0;
  private readonly chats = new Map<string, string>();
  readonly views: PaperViews;

  constructor(private readonly desktopApp: DesktopApp) {
    this.views = new PaperViews((request) => desktopApp.artifactService.view(request));
  }

  windows(): BrowserWindow[] {
    return [...this.opened.values()].map(({ window }) => window).filter((window) => !window.isDestroyed());
  }

  /** The papers that stand in a window of their own. */
  inWindows(): PapersInWindows {
    return { papers: this.tabs.papers(), onScreen: this.tabs.all().flatMap(({ id, active }) => (active !== undefined && this.seen.has(id) ? [active] : [])) };
  }

  open(asking: WebContents, { beside, focus: place, ...paper }: OpenPaperRequest): void {
    const focus = place && { seq: ++this.links, place };
    const tab: PaperTab = { ...paper, focus };
    const holding = this.tabs.holding(tab.artifactId);
    if (holding) {
      this.tabs.select(tab.artifactId);
      if (focus) this.tabs.update(tab.artifactId, { focus });
      this.say();
      return this.bringForward(holding.id);
    }
    const here = beside ? this.windowOf(asking) : undefined;
    const target = here !== undefined ? this.tabs.window(here) : this.tabs.all()[0];
    if (!target) return void this.openWindow([tab]);
    this.tabs.put(target.id, tab, beside ? target.tabs.findIndex(({ artifactId }) => artifactId === target.active) + 1 : undefined);
    this.say();
    this.bringForward(target.id);
  }

  stateOf(asking: WebContents): PaperWindowState | undefined {
    const id = this.windowOf(asking);
    return id === undefined ? undefined : this.state(id);
  }

  change(asking: WebContents, change: PaperTabsChange): void {
    const id = this.windowOf(asking);
    if (id === undefined) return;
    switch (change.type) {
      case "select": this.tabs.select(change.artifactId); break;
      case "close": this.close(change.artifactId); break;
      case "name": this.tabs.update(change.artifactId, { name: change.name }); break;
      case "order": this.tabs.order(change.artifactId, change.index); break;
      case "move": this.move(id, change); break;
      case "drag": this.drag(id, change); break;
      case "over": if (this.held?.over?.window === id) this.held.over.index = change.index; return;
      case "drop": this.drop(); break;
      case "cancel": this.cancel(); break;
      case "seen":
        if (change.isSeen) this.seen.add(id);
        else this.seen.delete(id);
        return this.tellApp();
    }
    this.say();
  }

  /** The chat is gone, and its papers with it. */
  chatDeleted(conversationId: string): void {
    this.chats.delete(conversationId);
    const gone = this.tabs.all().flatMap(({ tabs }) => tabs.filter((tab) => tab.conversationId === conversationId));
    gone.forEach(({ artifactId }) => this.close(artifactId));
    if (gone.length > 0) this.say();
  }

  async chat(conversationId: string): Promise<PaperChat | undefined> {
    const read = async () => (await this.desktopApp.storageService.openConversation(conversationId, 1))?.conversation;
    const opened = await read();
    if (!opened) return undefined;
    // In an old chat the tasks that name its members are in messages that are not read here.
    await this.desktopApp.chatService.backfillSessionsTaskTitles(opened).catch((error: unknown) => console.warn("[papers] Members' titles were not read", error));
    return paperChatOf(await read() ?? opened);
  }

  chatChanged(conversation: Conversation): void {
    const windows = this.tabs.all().filter(({ tabs }) => tabs.some(({ conversationId }) => conversationId === conversation.id));
    if (windows.length === 0) return void this.chats.delete(conversation.id);
    const chat = paperChatOf(conversation);
    const text = JSON.stringify(chat);
    if (this.chats.get(conversation.id) === text) return;
    this.chats.set(conversation.id, text);
    windows.forEach(({ id }) => this.send(id, "papers:chat", chat));
  }

  /** Everything typed in them is written, before they close with the app. */
  async flush(timeoutMs: number): Promise<void> {
    await Promise.all([...this.opened.values()].map(({ flusher }) => flusher.flush(timeoutMs)));
  }

  flushed(requestId: unknown): void {
    const [, id, request] = /^papers (\d+) (.+)$/.exec(String(requestId)) ?? [];
    if (request) this.opened.get(Number(id))?.flusher.acknowledge(request);
  }

  flushCancelled(): void {
    this.opened.forEach(({ flusher }) => flusher.cancel());
  }

  /** ⌘W in one of them: its tab goes, and the window with the last one. */
  private closeActive(id: number): void {
    const active = this.tabs.window(id)?.active;
    if (active === undefined) return this.opened.get(id)?.window.close();
    this.close(active);
    this.say();
  }

  private close(artifactId: string): void {
    if (this.held?.artifactId === artifactId) this.held = undefined;
    const taken = this.tabs.take(artifactId);
    if (taken) this.closeEmpty(taken.seat.window);
  }

  private closeEmpty(id: number): void {
    if (this.tabs.window(id)?.tabs.length !== 0) return;
    // It closes a moment later: nothing is opened in it meanwhile.
    this.tabs.remove(id);
    this.opened.get(id)?.window.close();
  }

  private move(from: number, { artifactId, to, place }: Extract<PaperTabsChange, { type: "move" }>): void {
    const [x, y] = this.opened.get(from)?.window.getPosition() ?? [0, 0];
    const taken = this.tabs.take(artifactId);
    if (!taken) return;
    const tab = { ...taken.tab, place };
    if (to !== undefined && this.tabs.window(to)) {
      this.tabs.put(to, tab);
      this.bringForward(to);
    } else this.openWindow([tab], { from, at: { x: x! + STEP, y: y! + STEP } });
    this.closeEmpty(from);
  }

  private drag(from: number, { artifactId, x, y, grip, place }: Extract<PaperTabsChange, { type: "drag" }>): void {
    const zoom = this.opened.get(from)!.window.webContents.getZoomFactor();
    const at = { x: x - grip.x * zoom, y: y - grip.y * zoom };
    if (this.held?.artifactId !== artifactId) {
      const source = this.tabs.window(from);
      if (!source?.tabs.some((tab) => tab.artifactId === artifactId)) return;
      if (source.tabs.length === 1) {
        const [left, top] = this.opened.get(from)!.window.getPosition();
        this.held = { artifactId, window: from, from: { x: left!, y: top! }, place };
      } else {
        const { tab, seat } = this.tabs.take(artifactId)!;
        this.held = { artifactId, window: this.openWindow([{ ...tab, place }], { from, at, isHeld: true }), from: seat, place };
      }
    }
    const { held } = this;
    const own = this.opened.get(held.window)?.window;
    own?.setPosition(Math.round(at.x), Math.round(at.y));
    const over = this.tabsUnder(x, y, held.window);
    if (own) fadeWindow(own, over ? HELD_OPACITY : 1);
    held.over = over && { ...over, index: held.over?.window === over.window ? held.over.index : undefined };
  }

  /** The window whose row of tabs is under the pointer: where several are, the one used last. */
  private tabsUnder(x: number, y: number, except: number): { window: number; x: number } | undefined {
    for (const { id } of this.tabs.all()) {
      const window = id === except ? undefined : this.opened.get(id)?.window;
      if (!window || window.isDestroyed() || window.isMinimized()) continue;
      const { x: left, y: top, width } = window.getContentBounds();
      const zoom = window.webContents.getZoomFactor();
      if (x >= left && x < left + width && y >= top && y < top + TABS_HEIGHT * zoom) return { window: id, x: (x - left) / zoom };
    }
    return undefined;
  }

  private drop(): void {
    const { held } = this;
    this.held = undefined;
    const own = held && this.opened.get(held.window)?.window;
    if (!held || !own) return;
    fadeWindow(own, 1);
    if (!held.over || !this.tabs.window(held.over.window)) return this.bringForward(held.window);
    const taken = this.tabs.take(held.artifactId);
    if (taken) this.tabs.put(held.over.window, { ...taken.tab, place: held.place }, held.over.index);
    this.bringForward(held.over.window);
    this.closeEmpty(held.window);
  }

  /** The window the pointer holds it from is gone, and nobody tells of the pointer any more: it stays where it is, a window. */
  private leaveHeld({ window }: Held): void {
    this.held = undefined;
    const own = this.opened.get(window)?.window;
    if (own) fadeWindow(own, 1);
    this.bringForward(window);
  }

  private cancel(): void {
    const { held } = this;
    this.held = undefined;
    const own = held && this.opened.get(held.window)?.window;
    if (!held || !own) return;
    fadeWindow(own, 1);
    if (!("window" in held.from)) return own.setPosition(held.from.x, held.from.y);
    // Its window was closed meanwhile: it stays in its own.
    if (!this.tabs.window(held.from.window)) return;
    const taken = this.tabs.take(held.artifactId);
    if (taken) this.tabs.put(held.from.window, taken.tab, held.from.index);
    this.bringForward(held.from.window);
    this.closeEmpty(held.window);
  }

  private openWindow(tabs: readonly PaperTab[], { from, at, isHeld = false }: { from?: number; at?: { x: number; y: number }; isHeld?: boolean } = {}): number {
    const [width, height] = (from === undefined ? undefined : this.opened.get(from)?.window.getSize()) ?? [SIZE.width, SIZE.height];
    const window = openSideWindow(this.desktopApp, { title: tabs[0]?.name ?? t("Papers"), size: { ...SIZE, width: width!, height: height! }, at, hash: PAGE, isQuiet: isHeld });
    const { id } = window;
    this.opened.set(id, { window, flusher: this.flusherOf(window) });
    this.tabs.add(id);
    tabs.forEach((tab) => this.tabs.put(id, tab));
    void this.desktopApp.debugLogService.write("papers.window.opened", { windowId: id });
    window.on("focus", () => this.tabs.used(id));
    window.webContents.on("before-input-event", (event, input) => {
      if (!closesTab(input)) return;
      event.preventDefault();
      this.closeActive(id);
    });
    window.webContents.on("render-process-gone", () => {
      this.seen.delete(id);
      this.tellApp();
    });
    window.on("close", () => this.tabs.remove(id));
    window.on("closed", () => {
      this.opened.delete(id);
      this.seen.delete(id);
      this.tabs.remove(id);
      const { held } = this;
      if (held?.window === id) this.held = undefined;
      else if (held && "window" in held.from && held.from.window === id) this.leaveHeld(held);
      else if (held?.over?.window === id) held.over = undefined;
      this.say();
    });
    this.say();
    return id;
  }

  private flusherOf(window: BrowserWindow): Opened["flusher"] {
    const { id } = window;
    const send = (channel: string) => (requestId: string): boolean => {
      if (window.isDestroyed() || window.webContents.isDestroyed()) return false;
      window.webContents.send(channel, `papers ${id} ${requestId}`);
      return true;
    };
    return createFileEditFlusher({
      send: send("files:flush"), cancel: send("files:flush-cancelled"),
      log: (event, payload) => void this.desktopApp.debugLogService.write(event, { ...payload, papers: true })
    });
  }

  private bringForward(id: number): void {
    const window = this.opened.get(id)?.window;
    if (!window || window.isDestroyed()) return;
    this.tabs.used(id);
    if (window.isMinimized()) window.restore();
    if (window.webContents.isCrashed()) loadSidePage(window, PAGE);
    bringWindowForward(window);
  }

  private windowOf(asking: WebContents): number | undefined {
    for (const [id, { window }] of this.opened) if (!window.isDestroyed() && window.webContents === asking) return id;
    return undefined;
  }

  private state(id: number): PaperWindowState {
    const own = this.tabs.window(id);
    const over = this.held?.over;
    return {
      tabs: own?.tabs ?? [], active: own?.active,
      others: this.tabs.all().filter((window) => window.id !== id && window.active !== undefined).map((window) => ({ id: window.id, name: shownName(window) })),
      ...(over?.window === id ? { over: { x: over.x } } : {})
    };
  }

  /** Every window of papers has its tabs as they are now, and the app's window the papers they hold. */
  private say(): void {
    for (const own of this.tabs.all()) {
      this.send(own.id, "papers:window", this.state(own.id));
      const window = this.opened.get(own.id)?.window;
      if (window && !window.isDestroyed()) window.setTitle(shownName(own));
    }
    this.tellApp();
  }

  private tellApp(): void {
    const papers = this.inWindows();
    const told = JSON.stringify(papers);
    if (told === this.told) return;
    this.told = told;
    sendToMainWindow(this.desktopApp, "papers:in-windows", papers);
  }

  private send(id: number, channel: string, ...args: unknown[]): void {
    const window = this.opened.get(id)?.window;
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, ...args);
  }
}

const shownName = ({ tabs, active }: { tabs: readonly PaperTab[]; active?: string }): string => tabs.find(({ artifactId }) => artifactId === active)?.name ?? t("Papers");

/** ⌘W, whatever the keyboard's letters are. */
function closesTab({ type, key, code, meta, control, shift, alt }: Electron.Input): boolean {
  const isCommand = process.platform === "darwin" ? meta && !control : control && !meta;
  return type === "keyDown" && isCommand && !shift && !alt && (key.toLowerCase() === "w" || (code === "KeyW" && !/^[a-z]$/i.test(key)));
}

/** Its members by the names the chat shows them by, which are worked out from its messages. */
export function paperChatOf(conversation: Conversation): PaperChat {
  const { id, title, metadata: { chatView, mainSessionParticipantId, participants, waitingComments, sentComments } } = conversation;
  const names = sessionsViewNamesOf(conversation);
  const members = (Array.isArray(participants) ? participants : []) as ChatParticipant[];
  return {
    id, title,
    metadata: {
      chatView, mainSessionParticipantId, waitingComments, sentComments,
      participants: members.map((member) => (member.id === mainSessionParticipantId ? member : { ...member, taskTitle: names?.titleOf(member.handle) ?? member.taskTitle }))
    }
  };
}
