import { CLIPBOARD_BYTES_MAX, type PageViewAsk, type PageViewNews } from "../../../shared/pageView";
import type { ChromeTab } from "./chromeTab";
import type { GuardTold } from "./pageGuard";
import { PageInputQueue } from "./pageInput";
import { PagePicture } from "./pagePicture";
import { PageUploads } from "./pageUploads";
import type { Workshop } from "./workshop";

/** What a page does within this of her input is her doing. */
const HER_DOING_MS = 5_000;
/** What may lead the page elsewhere, beside her input. */
const LEADING: ReadonlySet<PageViewAsk["type"]> = new Set(["picked", "dialog", "drop", "paste-files", "sign-in"]);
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
  /** Suggestions keep their number while they change: she may have picked from those before. */
  suggestions?: boolean;
  signIn?: true;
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
  private readonly uploads: PageUploads;
  private signInAsked?: string;

  constructor(private readonly deps: PageViewDependencies) {
    this.uploads = new PageUploads({ dir: deps.uploadsDir, send: deps.send, log: deps.log });
  }

  take(ask: PageViewAsk, bytes: Uint8Array): void {
    if (LEADING.has(ask.type)) this.look?.tab.actedOn("user");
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
      case "picked": return this.takePicked(ask);
      case "drag": void this.look?.tab.dragFiles(ask.at).catch(() => undefined); return;
      // The page has them over itself until they are all here.
      case "drop": return this.takeDropped(ask);
      case "paste-files": return this.takePasted(ask);
      case "file": return this.uploads.keep(ask, bytes);
      case "files": void this.uploads.all(ask.id, ask.count); return;
      case "sign-in":
        if (this.answered(ask.id)?.signIn && ask.name !== undefined) this.look?.tab.signIn(ask.name, ask.password ?? "");
        return;
      case "copy-image": void this.copyImage().catch((error: Error) => this.deps.log("machine-browser.image-not-copied", { message: error.message }));
    }
  }

  /** Nobody looks any more. */
  left(): void {
    this.uploads.left();
    this.endLook();
  }

  /** A tab may have another page, or be closed. */
  tabChanged(conversationId: string, tab: ChromeTab): void {
    const closed = this.deps.tab(conversationId, tab.id) !== tab;
    if (closed) this.uploads.closed(tab);
    if (!closed && this.awaited?.tabId === tab.id) return this.watch(this.awaited);
    if (this.look?.tab !== tab) return;
    if (closed) return this.left();
    this.look.picture.follow();
    if (tab.livePage()) this.deps.workshop.listen();
    this.askSignIn(tab);
  }

  /** What a frame of a tab's page says. */
  told(tab: ChromeTab, told: GuardTold): void {
    if (this.look?.tab !== tab) return;
    if (told.type === "suggestions-over") {
      if (!this.asked?.suggestions) return;
      this.asked = undefined;
      return this.deps.send(told);
    }
    if (!this.herDoing()) return;
    switch (told.type) {
      case "cursor": return this.deps.send(told);
      case "menu":
        this.imageUrl = told.menu.image;
        return this.deps.send({ type: "menu", menu: { ...told.menu, ...this.pressed, image: this.imageUrl !== undefined } });
      case "picker": {
        const { origin, picker, pick } = told;
        const place = { ...picker.place, x: picker.place.x + origin.x, y: picker.place.y + origin.y };
        const suggestions = picker.kind === "suggestions";
        if (suggestions && this.asked?.suggestions) this.asked.pick = pick;
        const id = suggestions && this.asked?.suggestions ? this.asked.id : this.ask({ pick, suggestions });
        return this.deps.send({ type: "picker", picker: { ...picker, place, id } });
      }
      case "files":
        this.uploads.await(++this.lastId, tab, told.give);
        return this.deps.send({ type: "files", multiple: told.multiple, folder: told.folder, accept: told.accept, id: this.lastId });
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
    const { workshop, log } = this.deps;
    // The same page with another picture: what she gave it and does on it goes on.
    const input = this.look?.tab === tab ? this.look.input : undefined;
    const { asked } = this;
    if (input) {
      this.endLook();
      // Its list is still open.
      if (asked?.pick) this.asked = asked;
    } else this.left();
    tab.show(size);
    tab.start();
    const release = workshop.hold();
    const stopHearing = tab.onCdp((method) => {
      if (method === "Page.javascriptDialogOpening") this.askDialog(tab);
      else if (method === "Page.javascriptDialogClosed") this.deps.send({ type: "dialog-over" });
    });
    const picture = new PagePicture({ tab, bench: workshop.bench(), view, video, log, send: (news, bytes) => this.deps.send(news, bytes) });
    this.look = {
      view, conversationId, tab, picture, input: input ?? new PageInputQueue(tab, workshop),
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

  private endLook(): void {
    const { look } = this;
    this.look = undefined;
    this.awaited = undefined;
    this.asked = undefined;
    this.signInAsked = undefined;
    look?.end();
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

  /** Files the page did not ask for. */
  private takeFiles(id: number, give: (files: string[]) => Promise<boolean>): void {
    if (!this.look) return;
    this.usedAt = Date.now();
    this.deps.noteUse();
    this.uploads.await(id, this.look.tab, give);
  }

  private takeDropped({ id, at }: Extract<PageViewAsk, { type: "drop" }>): void {
    const tab = this.look?.tab;
    const document = tab?.documentId();
    document?.catch(() => undefined);
    this.takeFiles(id, async (files) => {
      // Another page that came meanwhile gets none of them.
      const given = files.length > 0 && await document === await tab?.documentId();
      await tab?.dragFiles(given ? at : undefined, given ? files : []);
      return given;
    });
  }

  /** What she does next waits for them, or a message would go without its file.
   *  They go where the keyboard was when she pasted them. */
  private takePasted({ id, text }: Extract<PageViewAsk, { type: "paste-files" }>): void {
    const { look } = this;
    if (!look) return;
    let came!: (files: string[]) => void;
    const files = new Promise<string[]>((resolve) => { came = resolve; });
    // The page she pasted them into is gone: nothing waits for them.
    const stop = look.tab.onCdp((method, params) => { if (method === "Page.frameNavigated" && !params.frame.parentId) came([]); });
    const pasted = look.input.hold(async () => {
      try {
        const paste = await look.tab.pasteHere();
        const paths = await files;
        if (paths.length > 0) await paste(paths, text);
        return paths.length > 0;
      } finally {
        stop();
      }
    });
    pasted.catch(() => undefined);
    this.takeFiles(id, (paths) => {
      came(paths);
      return pasted;
    });
  }

  /** In its order among her keys: the text it is for comes before it, and what she types next after. */
  private takePicked({ id, value }: Extract<PageViewAsk, { type: "picked" }>): void {
    this.usedAt = Date.now();
    this.deps.noteUse();
    const pick = this.asked?.id === id ? this.asked.pick : undefined;
    if (pick) this.look?.input.among(() => pick(value));
  }

  private async copyImage(): Promise<void> {
    const image = this.imageUrl ? await this.look?.tab.readResource(this.imageUrl, IMAGE_BYTES_MAX) : undefined;
    if (image?.bytes.length) this.deps.send({ type: "copied" }, await this.deps.workshop.png(image));
  }
}
