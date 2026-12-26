import type { PageViewNews } from "../../../shared/pageView";
import type { ChromePage } from "./chromePages";
import type { ChromeTab } from "./chromeTab";
import type { Workshop } from "./workshop";

/** The page rests this long: it is sent once more, as sharp as her screen. */
const SHARP_AFTER_MS = 700;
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
  workshop: Workshop;
  view: number;
  video: boolean;
  send(news: FrameNews, bytes: Uint8Array): void;
  log(event: string, payload: Record<string, unknown>): void;
}

/** The live picture of one tab: H.264 while it moves, a sharp one once it
 *  rests. The next moment is made only as the ones before arrive. */
export class PagePicture {
  private page?: ChromePage;
  private size = "";
  private last?: string;
  private sent = 0;
  private seenUpTo = 0;
  private held?: () => void;
  private afresh = true;
  private video: boolean;
  private videoFailed = false;
  private work: Promise<unknown> = Promise.resolve();
  private rest?: NodeJS.Timeout;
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
    if (page) void this.cast(page, before === page).catch((error: Error) => { if (this.page === page) this.deps.log("machine-browser.no-picture", { message: error.message }); });
  }

  seen(frame: number): void {
    this.seenUpTo = Math.max(this.seenUpTo, frame);
    const { held } = this;
    this.held = undefined;
    held?.();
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
    clearTimeout(this.rest);
    this.rest = setTimeout(() => this.sharpen(page), SHARP_AFTER_MS);
    this.queue(page, async () => {
      if (this.video) await this.sendVideo(data);
      else this.sendStill(data);
      if (this.sent - this.seenUpTo < IN_FLIGHT_MAX) next();
      else this.held = next;
    });
  }

  private async sendVideo(jpeg: string): Promise<void> {
    const afresh = this.afresh;
    this.afresh = false;
    try {
      const { data, ...piece } = await this.deps.workshop.encode(jpeg, afresh);
      this.videoFailed = false;
      this.send(piece, data);
    } catch (error) {
      this.deps.log("machine-browser.no-video", { message: (error as Error).message });
      // Chrome may have ended and be back: once more, then pictures.
      if (this.videoFailed) this.video = false;
      this.videoFailed = true;
      this.afresh = true;
      this.sendStill(jpeg);
    }
  }

  private sendStill(jpeg: string): void {
    const { width, height } = this.deps.tab.drawn();
    this.send({ width, height }, Buffer.from(jpeg, "base64"));
  }

  private sharpen(page: ChromePage): void {
    this.queue(page, async () => {
      const { last } = this;
      for (const quality of SHARP_QUALITIES) {
        const { data } = await page.send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality });
        // It moved on meanwhile: the picture of then would hide it.
        if (!data || this.last !== last) return;
        if (data.length <= SHARP_BASE64_MAX || quality === SHARP_QUALITIES.at(-1)) return this.sendStill(data);
      }
    });
  }

  /** One after another, and none of a page that is not shown any more. */
  private queue(page: ChromePage, step: () => Promise<void>): void {
    this.work = this.work.then(async () => { if (this.page === page && !this.stopped) await step(); }).catch(() => undefined);
  }

  private send(piece: Omit<FrameNews, "type" | "view" | "frame">, bytes: Uint8Array): void {
    if (!this.stopped) this.deps.send({ type: "frame", view: this.deps.view, frame: ++this.sent, ...piece }, bytes);
  }
}
