import { randomUUID } from "node:crypto";
import { appendFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { CLIPBOARD_BYTES_MAX, type PageViewAsk, type PageViewNews } from "../../../shared/pageView";
import type { ChromeTab } from "./chromeTab";
import type { GuardTold } from "./pageGuard";
import { PageInputQueue } from "./pageInput";
import { PagePicture } from "./pagePicture";
import type { Workshop } from "./workshop";

/** What a page does within this of her input is her doing. */
const HER_DOING_MS = 5_000;
/** A member's own action answers its dialog first. */
const DIALOG_WAIT_MS = 100;
/** Of a picture she copies, as the site has it. */
const IMAGE_BYTES_MAX = 32 * 1024 * 1024;

export interface PageViewDependencies {
  tab(conversationId: string, tabId: string): ChromeTab | undefined;
  workshop: Workshop;
  /** Where the files she chose for a page wait for it. */
  uploadsDir: string;
  /** She used a page: the machine is in use. */
  noteUse(): void;
  send(news: PageViewNews, bytes?: Uint8Array): void;
  log(event: string, payload: Record<string, unknown>): void;
}

type WatchAsk = Extract<PageViewAsk, { type: "watch" }>;

/** The tab she looks at. */
interface Look {
  view: number;
  conversationId: string;
  tab: ChromeTab;
  picture: PagePicture;
  input: PageInputQueue;
  end(): void;
}

/** What the page asked of her last, by the number it was asked with. */
interface Asked {
  id: number;
  pick?(value: string): Promise<void>;
  signIn?: true;
}

/** Files on their way to a page that wants them. */
interface Upload {
  id: number;
  tab: ChromeTab;
  /** None: she gave none, or they did not come whole. */
  give(paths: string[]): Promise<void>;
  /** Where each is, in her order. */
  paths: Promise<string[]>;
  pieces: number;
}

/** The User at a page of this machine: she gets its live picture, and what
 *  she does there goes to it. One page at a time, the one in her panel. */
export class PageView {
  private look?: Look;
  /** She looks at a tab that is only on its way here. */
  private awaited?: WatchAsk;
  private asked?: Asked;
  private lastId = 0;
  private usedAt = 0;
  /** Where she pressed the mouse last, in the page's own pixels. */
  private pressed = { x: 0, y: 0 };
  /** Of the picture she right-clicked last. */
  private imageUrl?: string;
  private upload?: Upload;
  /** Kept for a page until its tab closes: it reads them as it sends them. */
  private readonly uploads = new Map<ChromeTab, string[]>();
  private signInAsked?: string;

  constructor(private readonly deps: PageViewDependencies) {
    void rm(deps.uploadsDir, { recursive: true, force: true }).catch(() => undefined);
  }

  take(ask: PageViewAsk, bytes: Uint8Array): void {
    switch (ask.type) {
      case "watch": return this.watch(ask);
      case "leave": return this.left();
      case "seen": if (ask.view === this.look?.view) this.look.picture.seen(ask.frame); return;
      case "input": {
        if (!this.look) return;
        const { input } = ask;
        this.usedAt = Date.now();
        this.deps.noteUse();
        if (input.type === "mouse" && input.action === "down") this.pressed = { x: input.x, y: input.y };
        this.look.picture.acted(input.type !== "mouse" || input.action !== "move" || input.buttons > 0);
        return this.look.input.add(input, bytes);
      }
      case "dialog": if (ask.id === this.asked?.id) void this.look?.tab.answerDialog(ask.accept).catch(() => undefined); return;
      // A time and a color are chosen in several steps.
      case "picked": if (ask.id === this.asked?.id) void this.asked.pick?.(ask.value).catch(() => undefined); return;
      case "drag": void this.look?.tab.dragFiles(ask.at).catch(() => undefined); return;
      case "drop": return this.awaitDropped(ask);
      case "file": return this.keepFile(ask, bytes);
      case "files": void this.giveFiles(ask.id, ask.count); return;
      case "sign-in":
        if (this.answered(ask.id)?.signIn && ask.name !== undefined) this.look?.tab.signIn(ask.name, ask.password ?? "");
        return;
      case "copy-image": void this.copyImage().catch((error: Error) => this.deps.log("machine-browser.image-not-copied", { message: error.message }));
    }
  }

  /** Nobody looks any more. */
  left(): void {
    const { look } = this;
    this.look = undefined;
    this.awaited = undefined;
    this.asked = undefined;
    this.upload = undefined;
    this.signInAsked = undefined;
    look?.end();
  }

  /** A tab may have another page, or be closed. */
  tabChanged(conversationId: string, tab: ChromeTab): void {
    const closed = this.deps.tab(conversationId, tab.id) !== tab;
    if (closed) {
      for (const folder of this.uploads.get(tab) ?? []) void rm(folder, { recursive: true, force: true }).catch(() => undefined);
      this.uploads.delete(tab);
    }
    if (!closed && this.awaited?.tabId === tab.id) return this.watch(this.awaited);
    if (this.look?.tab !== tab) return;
    if (closed) return this.left();
    this.look.picture.follow();
    if (tab.livePage()) this.deps.workshop.listen();
    this.askSignIn(tab);
  }

  /** What a frame of a tab's page says. */
  told(tab: ChromeTab, told: GuardTold): void {
    if (this.look?.tab !== tab || !this.herDoing()) return;
    switch (told.type) {
      case "cursor": return this.deps.send(told);
      case "menu":
        this.imageUrl = told.menu.image;
        return this.deps.send({ type: "menu", menu: { ...told.menu, ...this.pressed, image: this.imageUrl !== undefined } });
      case "picker": {
        const { at = this.pressed, picker, pick } = told;
        const place = { ...picker.place, x: picker.place.x + this.pressed.x - at.x, y: picker.place.y + this.pressed.y - at.y };
        return this.deps.send({ type: "picker", picker: { ...picker, place, id: this.ask({ pick }) } });
      }
      case "files":
        this.upload = { id: ++this.lastId, tab, give: told.give, paths: Promise.resolve([]), pieces: 0 };
        return this.deps.send({ type: "files", multiple: told.multiple, id: this.upload.id });
    }
  }

  /** Something was copied on this machine. */
  copied(): void {
    if (!this.look || !this.herDoing()) return;
    void this.deps.workshop.readClipboard().then(({ image, text, html }) => {
      const size = Buffer.byteLength(text ?? "") + Buffer.byteLength(html ?? "");
      if (size > CLIPBOARD_BYTES_MAX) return this.deps.send({ type: "copied", text: text?.slice(0, CLIPBOARD_BYTES_MAX / 4) });
      this.deps.send({ type: "copied", text, html }, image && image.length + size <= CLIPBOARD_BYTES_MAX ? image : undefined);
    }).catch(() => undefined);
  }

  // ---------------------------------------------------------------------------

  private watch(ask: WatchAsk): void {
    const { view, conversationId, tabId, video, ...size } = ask;
    const tab = this.deps.tab(conversationId, tabId);
    if (!tab) {
      this.left();
      this.awaited = ask;
      return;
    }
    if (this.look?.view === view && this.look.tab === tab) {
      tab.show(size);
      return this.look.picture.follow();
    }
    this.left();
    const { workshop, log } = this.deps;
    tab.show(size);
    tab.start();
    const release = workshop.hold();
    const stopHearing = tab.onCdp((method) => {
      if (method === "Page.javascriptDialogOpening") this.askDialog(tab);
      else if (method === "Page.javascriptDialogClosed") this.deps.send({ type: "dialog-over" });
    });
    const picture = new PagePicture({ tab, bench: workshop.bench(), view, video, log, send: (news, bytes) => this.deps.send(news, bytes) });
    this.look = {
      view, conversationId, tab, picture, input: new PageInputQueue(tab, workshop),
      end: () => {
        stopHearing();
        picture.stop();
        release();
        tab.show(undefined);
        // Its dialog is a member's to answer again.
        tab.tellDialog();
      }
    };
    if (tab.livePage()) workshop.listen();
    if (tab.dialog) this.askDialog(tab);
    this.askSignIn(tab);
  }

  private herDoing(): boolean {
    return Date.now() - this.usedAt < HER_DOING_MS;
  }

  private ask(asked: Omit<Asked, "id">): number {
    this.asked = { ...asked, id: ++this.lastId };
    return this.lastId;
  }

  private answered(id: number): Asked | undefined {
    if (this.asked?.id !== id) return undefined;
    const { asked } = this;
    this.asked = undefined;
    return asked;
  }

  private askDialog(tab: ChromeTab): void {
    const { dialog } = tab;
    setTimeout(() => {
      if (!dialog || tab.dialog !== dialog || this.look?.tab !== tab) return;
      // A page in the app has none of these on her own computer either.
      if (dialog.type !== "alert" && dialog.type !== "confirm") return void tab.answerDialog(false).catch(() => undefined);
      this.deps.send({ type: "dialog", id: this.ask({}), kind: dialog.type, message: dialog.message });
    }, DIALOG_WAIT_MS);
  }

  /** A page behind a name and a password: asked once each time it is opened. */
  private askSignIn(tab: ChromeTab): void {
    const site = tab.signInSite();
    if (site === this.signInAsked) return;
    this.signInAsked = site;
    this.deps.send({ type: "sign-in", id: site ? this.ask({ signIn: true }) : 0, site });
  }

  // --- files she gives the page ------------------------------------------------

  /** The page has them over itself until they are all here. */
  private awaitDropped({ id, at }: Extract<PageViewAsk, { type: "drop" }>): void {
    const { look } = this;
    if (!look) return;
    this.usedAt = Date.now();
    this.deps.noteUse();
    this.upload = { id, tab: look.tab, give: (files) => look.tab.dragFiles(files.length ? at : undefined, files), paths: Promise.resolve([]), pieces: 0 };
  }

  private keepFile({ id, index, name }: Extract<PageViewAsk, { type: "file" }>, bytes: Uint8Array): void {
    const { upload } = this;
    if (upload?.id !== id) return;
    upload.paths = upload.paths.then(async (paths) => {
      let file = paths[index];
      if (!file) {
        const folder = path.join(this.deps.uploadsDir, randomUUID());
        this.uploads.set(upload.tab, [...this.uploads.get(upload.tab) ?? [], folder]);
        await mkdir(folder, { recursive: true });
        file = paths[index] = path.join(folder, path.basename(name) || "file");
      }
      await appendFile(file, bytes);
      this.deps.send({ type: "kept", id, pieces: ++upload.pieces });
      return paths;
    });
    upload.paths.catch(() => undefined);
  }

  private async giveFiles(id: number, count: number): Promise<void> {
    const { upload } = this;
    if (upload?.id !== id) return;
    this.upload = undefined;
    try {
      const paths = await upload.paths;
      await upload.give(paths.length === count ? paths : []);
    } catch (error) {
      this.deps.log("machine-browser.files-not-given", { message: (error as Error).message });
    }
  }

  private async copyImage(): Promise<void> {
    const image = this.imageUrl ? await this.look?.tab.readResource(this.imageUrl, IMAGE_BYTES_MAX) : undefined;
    if (image?.bytes.length) this.deps.send({ type: "copied" }, await this.deps.workshop.png(image));
  }
}
