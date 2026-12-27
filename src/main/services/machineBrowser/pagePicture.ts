import { PAGE_SQUARE, type PageSquares, type PageViewNews } from "../../../shared/pageView";
import type { ChromePage } from "./chromePages";
import type { ChromeTab } from "./chromeTab";
import type { PictureBench, PictureLook } from "./workshop";

/** What rests this long is sent once more, as sharp as her screen. */
const SHARP_AFTER_MS = 700;
/** A caret, a clock: little of the page, and no more often than this. Sharp
 *  at once, it does not blur each time. */
const SELDOM_MS = 400;
const LITTLE_SQUARES = 64;
/** A page that is busy or asks something gives no picture until it is done. */
const CAPTURE_WAIT_MS = 2_000;
const SELDOM_WAIT_MS = 400;
/** What comes of her input does not wait to be sharp. */
const HER_DOING_MS = 300;
/** What moves stands still while a sharp picture is made: no more often than
 *  this, unless all of the page rests. */
const WHILE_IT_MOVES_MS = 3_000;
/** More of the squares than this share: the whole picture is as quick. */
const PIECE_SHARE = 0.25;
/** The next is tried when a picture is too large to come at once. */
const SHARP_QUALITIES = [85, 60, 35];
const SHARP_BASE64_MAX = 2_500_000;
/** Of what video is made of. */
const CAST_QUALITY = 80;
/** Where there is no video. */
const PLAIN_QUALITY = 60;
/** So many are on their way to her at most: a slow line gets fewer pictures, not older ones. */
const IN_FLIGHT_MAX = 8;
const START_RETRY_MS = 100;
const START_RETRIES = 50;

interface CastFrame {
  data: string;
  sessionId: number;
}

type FrameNews = Extract<PageViewNews, { type: "frame" }>;

export interface PagePictureDependencies {
  tab: ChromeTab;
  bench: PictureBench;
  view: number;
  video: boolean;
  send(news: FrameNews, bytes: Uint8Array): void;
  log(event: string, payload: Record<string, unknown>): void;
}

/** The live picture of one tab: what moves in it is H.264, what rests is
 *  sharp. The next moment is made only as the ones before arrive. */
export class PagePicture {
  private page?: ChromePage;
  private size = "";
  private last?: string;
  /** The one she was sent something of last. */
  private shown?: string;
  private sent = 0;
  private seenUpTo = 0;
  private held?: () => void;
  private afresh = true;
  private video: boolean;
  private videoFailed = false;
  private work: Promise<unknown> = Promise.resolve();
  private rest?: NodeJS.Timeout;
  /** Whether she has a sharp picture, which pieces can go on. */
  private sharp = false;
  private squares = 0;
  private across = 0;
  /** When each square changed last. */
  private changedAt: number[] = [];
  /** The ones she has as video. */
  private readonly soft = new Set<number>();
  /** Where a sharp picture may have what no other had. */
  private readonly doubtful = new Set<number>();
  private actedAt = 0;
  private movedAt = 0;
  private sharpenedAt = 0;
  private stopped = false;
  private readonly stopHearing: () => void;

  constructor(private readonly deps: PagePictureDependencies) {
    this.video = deps.video;
    this.stopHearing = deps.tab.onCdp((method, params) => { if (method === "Page.screencastFrame") this.take(params); });
    this.follow();
  }

  /** The tab may have another page, or another size. */
  follow(): void {
    const page = this.deps.tab.livePage();
    const { width, height, scale } = this.deps.tab.drawn();
    const size = `${width}x${height}@${scale}`;
    if (this.stopped || page === this.page && size === this.size) return;
    const before = this.page;
    this.page = page;
    this.size = size;
    this.last = undefined;
    this.held = undefined;
    this.afresh = true;
    this.soft.clear();
    this.doubtful.clear();
    if (page) void this.cast(page, before === page).catch((error: Error) => { if (this.page === page) this.deps.log("machine-browser.no-picture", { message: error.message }); });
  }

  seen(frame: number): void {
    this.seenUpTo = Math.max(this.seenUpTo, frame);
    const { held } = this;
    this.held = undefined;
    held?.();
  }

  /** She did something there. `moves`: it may move the page. */
  acted(moves: boolean): void {
    this.actedAt = Date.now();
    if (moves) this.movedAt = this.actedAt;
  }

  stop(): void {
    this.stopped = true;
    this.stopHearing();
    clearTimeout(this.rest);
    void this.page?.send("Page.stopScreencast").catch(() => undefined);
  }

  // ---------------------------------------------------------------------------

  private async cast(page: ChromePage, again: boolean): Promise<void> {
    if (again) await page.send("Page.stopScreencast");
    const { width, height } = this.deps.tab.drawn();
    for (let left = START_RETRIES; this.page === page && !this.stopped; left -= 1) {
      try {
        await page.send("Page.startScreencast", {
          format: "jpeg", quality: this.video ? CAST_QUALITY : PLAIN_QUALITY, maxWidth: width, maxHeight: height, everyNthFrame: 1, maxFramesInFlight: 1, sendLastFrame: true
        });
        return;
      } catch (error) {
        // A page on its way to another cannot be shown yet.
        if (left === 0 || !/active page/.test((error as Error).message)) throw error;
        await new Promise((resolve) => setTimeout(resolve, START_RETRY_MS));
      }
    }
  }

  private take({ data, sessionId }: CastFrame): void {
    const { page } = this;
    if (!page) return;
    const next = (): void => { void page.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined); };
    // Drawn anew with nothing changed: its sharp picture does that.
    if (data === this.last) return next();
    this.last = data;
    const at = Date.now();
    this.queue(page, async () => {
      const rare = await this.show(data, at).catch(() => undefined);
      if (this.sent - this.seenUpTo < IN_FLIGHT_MAX) next();
      else this.held = next;
      if (rare && !await this.sharpen(page, rare.squares, true).catch(() => false)) await this.sendMoment(data, false, rare);
      this.sharpenRested(page);
    });
  }

  /** Gives what is new in it back when that is to be sharp at once. */
  private async show(jpeg: string, at: number): Promise<PageSquares | undefined> {
    this.shown = jpeg;
    const { afresh } = this;
    this.afresh = false;
    const { changed: different, ...size } = await this.look(jpeg, afresh);
    // The page has another size by now.
    if (this.afresh) return undefined;
    const changed = different && [...new Set([...different, ...this.doubtful])];
    if (changed?.length === 0) return undefined;
    if (!changed) {
      this.sharp = false;
      this.across = Math.ceil(size.width / PAGE_SQUARE);
      this.squares = this.across * Math.ceil(size.height / PAGE_SQUARE);
      this.soft.clear();
    }
    this.doubtful.clear();
    const rare = this.sharp && changed && at - this.actedAt > HER_DOING_MS && this.around(changed) <= LITTLE_SQUARES && changed.every((square) => at - this.changedAt[square]! > SELDOM_MS);
    for (const square of changed ?? Array(this.squares).keys()) {
      this.changedAt[square] = at;
      this.soft.add(square);
    }
    const squares = changed && { ...size, squares: changed };
    if (rare) return squares;
    await this.sendMoment(jpeg, afresh, squares);
    return undefined;
  }

  /** How many squares a piece with all of these has. */
  private around(squares: number[]): number {
    const [columns, rows] = [squares.map((square) => square % this.across), squares.map((square) => Math.floor(square / this.across))];
    return (Math.max(...columns) - Math.min(...columns) + 1) * (Math.max(...rows) - Math.min(...rows) + 1);
  }

  private async look(jpeg: string, afresh: boolean): Promise<PictureLook> {
    try {
      const { changed, ...size } = await this.deps.bench.look(jpeg);
      return { ...size, ...(changed && !afresh ? { changed } : {}) };
    } catch {
      // Its video says why.
      return this.deps.tab.drawn();
    }
  }

  private async sendMoment(jpeg: string, afresh: boolean, changed?: PageSquares): Promise<void> {
    if (this.video) {
      try {
        const { data, ...piece } = await this.deps.bench.encode(afresh);
        this.videoFailed = false;
        return this.send({ ...piece, ...(changed ? { changed } : {}) }, data);
      } catch (error) {
        if (this.stopped) return;
        this.deps.log("machine-browser.no-video", { message: (error as Error).message });
        // Chrome may have ended and be back: once more, then pictures.
        if (this.videoFailed) this.video = false;
        this.videoFailed = true;
        this.afresh = true;
      }
    }
    this.send(changed ? { changed } : {}, Buffer.from(jpeg, "base64"));
  }

  /** Once some of it rests, and she does not move the page. */
  private sharpenRested(page: ChromePage): void {
    clearTimeout(this.rest);
    if (this.soft.size === 0) return;
    const changes = Array.from(this.soft, (square) => this.changedAt[square]!);
    const allRest = Math.max(...changes) + SHARP_AFTER_MS;
    const due = Math.max(Math.min(...changes) + SHARP_AFTER_MS, this.movedAt + SHARP_AFTER_MS, this.sharp ? Math.min(this.sharpenedAt + WHILE_IT_MOVES_MS, allRest) : 0);
    this.rest = setTimeout(() => this.queue(page, async () => {
      const before = Date.now() - SHARP_AFTER_MS;
      const rested = [...this.soft].filter((square) => this.changedAt[square]! <= before);
      if (rested.length > 0 && this.movedAt <= before) {
        const piece = this.sharp && this.around(rested) <= this.squares * PIECE_SHARE ? rested : undefined;
        await this.sharpen(page, piece, false).catch(() => {
          // Once more, as if they had only changed now.
          for (const square of rested) this.changedAt[square] = Date.now();
        });
      }
      this.sharpenRested(page);
    }), Math.max(due - Date.now(), 1));
  }

  /** These squares of the page as sharp as her screen, or all of it. `still`:
   *  only while nothing moves. Says whether it was sent. */
  private async sharpen(page: ChromePage, squares: number[] | undefined, still: boolean): Promise<boolean> {
    const startedAt = Date.now();
    // A picture waits, or would if there were not too many on their way.
    const moves = (): boolean => this.last !== this.shown || this.held !== undefined;
    // She moves it on: the picture of then would hide what comes of it.
    const late = (): boolean => this.movedAt >= startedAt;
    for (const quality of SHARP_QUALITIES) {
      let picture = await this.capture(page, quality, still ? SELDOM_WAIT_MS : CAPTURE_WAIT_MS);
      if (late()) return false;
      if (!squares && picture.length > SHARP_BASE64_MAX && quality !== SHARP_QUALITIES.at(-1)) continue;
      if (moves()) {
        if (still) return false;
        // Something moved meanwhile, and the pictures around this one may not
        // have it where this one does: what the next one is compared with is
        // not what she has. It is drawn there anew, wherever two sharp ones differ.
        const before = picture;
        this.last = undefined;
        picture = await this.capture(page, quality, CAPTURE_WAIT_MS);
        if (late()) return false;
        for (const square of await this.deps.bench.compare(before, picture)) this.doubtful.add(square);
      }
      if (squares) {
        const { place, data } = await this.deps.bench.cut(picture, squares);
        this.send({ place }, data);
      } else {
        this.send({}, Buffer.from(picture, "base64"));
        this.sharp = true;
      }
      for (const square of squares ?? [...this.soft]) this.soft.delete(square);
      this.sharpenedAt = Date.now();
      return true;
    }
    return false;
  }

  private async capture(page: ChromePage, quality: number, waitMs: number): Promise<string> {
    if (this.deps.tab.dialog) throw new Error("The page waits for an answer.");
    const { data } = await page.send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality }, waitMs);
    if (!data) throw new Error("The page has no picture.");
    return data;
  }

  /** One after another, and none of a page that is not shown any more. */
  private queue(page: ChromePage, step: () => Promise<void>): void {
    this.work = this.work.then(async () => { if (this.page === page && !this.stopped) await step(); }).catch(() => undefined);
  }

  private send(piece: Pick<FrameNews, "codec" | "key" | "changed" | "place">, bytes: Uint8Array): void {
    const { width, height } = this.deps.tab.drawn();
    if (!this.stopped) this.deps.send({ type: "frame", view: this.deps.view, frame: ++this.sent, width, height, ...piece }, bytes);
  }
}
