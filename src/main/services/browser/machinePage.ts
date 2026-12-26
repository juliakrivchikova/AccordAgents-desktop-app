import type { BrowserWindow } from "electron";
import type { MachinePageAsk, MachinePageEvent, PageInput, PageMenu, PageViewAsk, PageViewNews } from "../../../shared/pageView";
import type { ViewRoom, ViewRoomOptions } from "../viewRoom";
import { PageFiles } from "./machinePageFiles";
import { askPageDialog, choosePageFiles, readPageClipboard, writePageClipboard } from "./machinePageWindows";
import type { MachineTab } from "./machineTabs";
import { showPageMenu } from "./pageMenu";

/** The machine is asked again to come to the room it is not in yet. */
const INVITE_AGAIN_MS = 5_000;
/** The panel may come back to a page within this: the room is still there. */
const EMPTY_LEAVE_MS = 30_000;
const RESIZE_EVERY_MS = 100;
/** A page copies or wants a file within this of what she did on it, or not at all. */
const HER_DOING_MS = 10_000;

/** The video begins again when a picture of it was lost; twice within this, there are pictures instead. */
const VIDEO_LOST_AGAIN_MS = 60_000;

/** Where a machine's page is in the panel. */
export interface MachinePagePlace {
  conversationId: string;
  tab: MachineTab;
  /** Its room in the panel, in pixels of a page. */
  width: number;
  height: number;
  /** Of the screen for each of them. */
  scale: number;
  /** How large the window draws one of its own. */
  zoom: number;
}

export interface MachinePageDependencies {
  window(): BrowserWindow | undefined;
  openRoom(machineId: string, handlers: Pick<ViewRoomOptions, "onMessage" | "onPeer">): Promise<ViewRoom>;
  /** Has the machine come to the room. */
  invite(machineId: string): Promise<void>;
  emit(event: MachinePageEvent): void;
  openTab(place: MachinePagePlace, url: string): void;
  openOutside(url: string): void;
  command(place: MachinePagePlace, type: "back" | "forward" | "reload"): void;
  log(event: string, payload: Record<string, unknown>): void;
}

/** The room of one machine's live page. */
interface Seat {
  machineId: string;
  room?: ViewRoom;
  there: boolean;
  again?: NodeJS.Timeout;
}

const LINK_LOST = new Error("The connection to the machine was lost.");

/** The page of a machine the panel shows: its live picture comes from there,
 *  and what the User does on it goes there. */
export class MachinePage {
  private place?: MachinePagePlace;
  private seat?: Seat;
  private view = 0;
  private video = true;
  private videoLostAt = -Infinity;
  private empty?: NodeJS.Timeout;
  private resizing?: NodeJS.Timeout;
  private usedAt = 0;
  /** What the page opened on this computer ends with it. */
  private windows = new AbortController();
  private dialog?: AbortController;
  private files?: PageFiles;
  private lastDrop = 0;
  /** In the order she did it: a paste is read first. */
  private inputs: Promise<void> = Promise.resolve();

  constructor(private readonly deps: MachinePageDependencies) {}

  /** The panel shows this page, or none of a machine any more. */
  show(place: MachinePagePlace | undefined): void {
    const before = this.place;
    this.place = place;
    if (!place) {
      if (before) this.left();
      return;
    }
    clearTimeout(this.empty);
    if (this.seat?.machineId !== place.tab.machineId) this.enter(place.tab.machineId);
    else if (!before && !this.seat.there) this.invite(this.seat);
    if (before?.tab !== place.tab) {
      this.closeWindows();
      this.watchAnew();
    } else if (before.width !== place.width || before.height !== place.height || before.scale !== place.scale) {
      this.resizing ??= setTimeout(() => {
        this.resizing = undefined;
        this.watch();
      }, RESIZE_EVERY_MS);
    }
  }

  /** What the User did in the panel, on the tab it then showed. */
  take(tabId: string, ask: MachinePageAsk, paths: readonly string[] = []): void {
    if (this.place?.tab.id !== tabId) return;
    switch (ask.type) {
      case "input": return this.input(() => Promise.resolve({ input: ask.input }));
      case "paste": return this.input(async () => {
        const { image, ...content } = await readPageClipboard();
        return { input: { type: "paste", ...content }, image };
      });
      case "drop": {
        const id = this.lastDrop -= 1;
        this.send({ type: "drop", id, at: ask.at });
        return void this.give(id, paths, this.windows.signal).catch(this.notShown);
      }
      case "no-video":
        // The others of a view that is over were on their way.
        if (ask.view !== this.view) return;
        this.video = Date.now() - this.videoLostAt > VIDEO_LOST_AGAIN_MS;
        this.videoLostAt = Date.now();
        return this.watchAnew();
      default: return this.send(ask);
    }
  }

  // --- the room --------------------------------------------------------------

  private enter(machineId: string): void {
    this.exit();
    this.video = true;
    const seat: Seat = this.seat = { machineId, there: false };
    this.deps.openRoom(machineId, {
      onMessage: (body, bytes) => { if (this.seat === seat) this.hear(body as PageViewNews, bytes); },
      onPeer: (there) => {
        if (this.seat !== seat) return;
        seat.there = there;
        clearTimeout(seat.again);
        if (there) return this.watchAnew();
        this.closeWindows(LINK_LOST);
        if (!this.place) return;
        this.deps.emit({ type: "waiting", tabId: this.place.tab.id });
        this.invite(seat);
      }
    }).then((room) => {
      if (this.seat === seat) seat.room = room;
      else room.close();
    }, (error: Error) => {
      this.deps.log("browser.machine-page-no-room", { message: error.message });
      if (this.seat === seat) this.exit();
    });
    this.invite(seat);
  }

  private invite(seat: Seat): void {
    clearTimeout(seat.again);
    if (this.seat !== seat || seat.there || !this.place) return;
    this.deps.invite(seat.machineId).catch(() => undefined);
    seat.again = setTimeout(() => this.invite(seat), INVITE_AGAIN_MS);
  }

  private exit(): void {
    clearTimeout(this.empty);
    clearTimeout(this.seat?.again);
    this.seat?.room?.close();
    this.seat = undefined;
  }

  private left(): void {
    this.send({ type: "leave" });
    this.closeWindows();
    clearTimeout(this.empty);
    this.empty = setTimeout(() => this.exit(), EMPTY_LEAVE_MS);
  }

  private watchAnew(): void {
    this.view += 1;
    this.watch();
  }

  private watch(): void {
    if (!this.place) return;
    const { conversationId, tab, width, height, scale } = this.place;
    this.send({ type: "watch", view: this.view, conversationId, tabId: tab.id, width, height, scale, video: this.video });
  }

  private send(ask: PageViewAsk, bytes?: Uint8Array): void {
    this.seat?.room?.send(ask, bytes);
  }

  private input(read: () => Promise<{ input: PageInput; image?: Uint8Array }>): void {
    const { view } = this;
    this.usedAt = Date.now();
    this.inputs = this.inputs.then(read).then(({ input, image }) => {
      if (view === this.view) this.send({ type: "input", input }, image);
    }).catch((error: Error) => this.deps.log("browser.machine-page-input", { message: error.message }));
  }

  // --- what the machine says ---------------------------------------------------

  private hear(news: PageViewNews, bytes: Uint8Array): void {
    const { place } = this;
    if (!place) return;
    const tabId = place.tab.id;
    switch (news.type) {
      case "frame": {
        if (news.view !== this.view) return;
        const { viewport } = place.tab.state();
        // A page larger than its room is shown smaller, as one that is here.
        const drawn = (viewport ? Math.min(1, place.width / viewport.width, place.height / viewport.height) : 1) / place.zoom;
        return this.deps.emit({ ...news, tabId, drawnWidth: news.width * drawn, drawnHeight: news.height * drawn, data: bytes });
      }
      // A name only: the window would load the picture of any other.
      case "cursor": return /^[a-z-]+$/.test(news.cursor) ? this.deps.emit({ ...news, tabId }) : undefined;
      case "picker":
      case "sign-in": return this.deps.emit({ ...news, tabId });
      case "menu": return this.openMenu(place, news.menu);
      case "dialog": return void this.askDialog(news).catch(this.notShown);
      case "dialog-over": return this.dialog?.abort();
      case "files": return this.herDoing() ? void this.askFiles(news).catch(this.notShown) : undefined;
      case "kept": return this.files?.id === news.id ? this.files.arrived(news.pieces) : undefined;
      case "copied":
        if (this.herDoing()) void writePageClipboard({ text: news.text, html: news.html, image: Buffer.from(bytes) }).catch(this.notShown);
    }
  }

  private readonly notShown = (error: Error): void => this.deps.log("browser.machine-page-window", { message: error.message });

  private herDoing(): boolean {
    return Date.now() - this.usedAt < HER_DOING_MS;
  }

  private openMenu(place: MachinePagePlace, { link, image, editable, selection }: PageMenu): void {
    const { canGoBack, canGoForward } = place.tab.state();
    showPageMenu(this.deps.window(), { link, image, editable, selection, canGoBack, canGoForward, machine: true }, {
      openLink: (url) => this.deps.openTab(place, url),
      openOutside: (url) => this.deps.openOutside(url),
      copyImage: () => {
        this.usedAt = Date.now();
        this.send({ type: "copy-image" });
      },
      goBack: () => this.deps.command(place, "back"),
      goForward: () => this.deps.command(place, "forward"),
      reload: () => this.deps.command(place, "reload"),
      edit: (item) => this.take(place.tab.id, item === "paste" ? { type: "paste" } : { type: "input", input: { type: "edit", command: item } })
    });
  }

  private async askDialog({ id, kind, message }: Extract<PageViewNews, { type: "dialog" }>): Promise<void> {
    this.dialog?.abort();
    const over = this.dialog = new AbortController();
    const accept = await askPageDialog(this.deps.window(), kind, message, over.signal);
    if (!over.signal.aborted) this.send({ type: "dialog", id, accept });
  }

  private async askFiles({ id, multiple }: Extract<PageViewNews, { type: "files" }>): Promise<void> {
    const { signal } = this.windows;
    await this.give(id, await choosePageFiles(this.deps.window(), multiple), signal);
  }

  private async give(id: number, paths: readonly string[], over: AbortSignal): Promise<void> {
    const tabId = this.place?.tab.id;
    if (!tabId) return;
    const sending = (active: boolean, lost = false): void => { if (paths.length) this.deps.emit({ type: "sending", tabId, active, lost }); };
    try {
      over.throwIfAborted();
      const files = this.files = new PageFiles(id, (ask, bytes) => this.send(ask, bytes), over);
      sending(true);
      await files.give(paths);
      sending(false);
    } catch (error) {
      sending(false, error === LINK_LOST);
      throw error;
    }
  }

  private closeWindows(reason?: Error): void {
    this.windows.abort(reason);
    this.windows = new AbortController();
    this.dialog?.abort();
    this.files = undefined;
  }
}
