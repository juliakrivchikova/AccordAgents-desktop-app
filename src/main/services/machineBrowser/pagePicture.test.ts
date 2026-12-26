import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { PageViewNews } from "../../../shared/pageView";
import type { ChromeTab } from "./chromeTab";
import { PagePicture } from "./pagePicture";
import type { PictureBench } from "./workshop";

type Frame = Extract<PageViewNews, { type: "frame" }>;

/** A page of 40 by 25 squares whose pictures say themselves what is new in them. */
class Page {
  /** What went to her: video, a sharp picture of all of it, or sharp squares. */
  sent: string[] = [];
  readonly picture: PagePicture;
  capture: () => Promise<{ data: string }> = async () => ({ data: "c2hhcnA=" });
  private frame!: (method: string, params: unknown) => void;
  private count = 0;

  constructor(private readonly t: TestContext) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const page = {
      send: async (method: string, _params: unknown, waitMs = 0) => method !== "Page.captureScreenshot" ? {}
        : Promise.race([this.capture(), new Promise((_resolve, reject) => { setTimeout(() => reject(new Error("Too late.")), waitMs); })])
    };
    const tab = {
      onCdp: (listener: typeof this.frame) => { this.frame = listener; return () => undefined; },
      livePage: () => page, drawn: () => ({ width: 1280, height: 800, scale: 2 })
    };
    const bench = {
      look: async (jpeg: string) => ({ width: 1280, height: 800, changed: (JSON.parse(jpeg) as { changed?: number[] }).changed }),
      encode: async () => ({ codec: "avc1", key: false, data: Buffer.from("video") }),
      compare: async (before: string, after: string) => before === after ? [] : [500, 501],
      cut: async (_jpeg: string, squares: number[]) => ({ place: { x: squares[0]!, y: 0 }, data: Buffer.from("piece") })
    };
    this.picture = new PagePicture({
      tab: tab as unknown as ChromeTab, bench: bench as PictureBench, view: 1, video: true, log: () => undefined,
      send: ({ codec, changed, place, frame }: Frame) => {
        this.sent.push(codec ? `video ${changed ? changed.squares.join() : "all"}` : place ? `sharp ${place.x}` : "sharp all");
        this.picture.seen(frame);
      }
    });
  }

  async shows(changed?: number[]): Promise<void> {
    this.frame("Page.screencastFrame", { data: JSON.stringify({ changed, count: this.count += 1 }), sessionId: 1 });
    await this.passes(0);
  }

  async passes(ms: number): Promise<void> {
    for (let left = ms; left >= 0; left -= 50) {
      this.t.mock.timers.tick(Math.min(left, 50));
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** Each is made only when it is told what it shows. */
  holdCaptures(): Array<(data: string) => void> {
    const made: Array<(data: string) => void> = [];
    this.capture = () => new Promise((resolve) => made.push((data) => resolve({ data })));
    return made;
  }

  told(): string[] {
    return this.sent.splice(0);
  }
}

const rested = async (t: TestContext): Promise<Page> => {
  const page = new Page(t);
  await page.shows();
  await page.passes(800);
  assert.deepEqual(page.told(), ["video all", "sharp all"]);
  return page;
};

test("a blinking caret never blurs a page that rests, nor keeps it from getting sharp", async (t) => {
  const page = new Page(t);
  await page.shows();
  for (let blink = 0; blink < 3; blink += 1) {
    await page.passes(500);
    await page.shows([7]);
  }
  await page.passes(2_000);
  assert.deepEqual(page.told(), ["video all", "video 7", "sharp all", "sharp 7", "sharp 7"]);
});

test("what moves in a page is video, the rest of it stays sharp, and so does what she types once it rests", async (t) => {
  const page = await rested(t);
  await page.shows([3]);
  for (let moment = 0; moment < 40; moment += 1) {
    await page.passes(50);
    if (moment === 5) page.picture.acted(true);
    await page.shows(moment === 5 ? [3, 90] : [3]);
  }
  const told = page.told();
  assert.equal(told.shift(), "sharp 3");
  assert.equal(told[5], "video 3,90");
  assert.deepEqual(told.filter((news) => !news.startsWith("video")), []);
  for (let moment = 0; moment < 40; moment += 1) {
    await page.passes(50);
    await page.shows([3]);
  }
  assert.deepEqual(page.told().filter((news) => !news.startsWith("video")), ["sharp 90"]);
  await page.passes(800);
  assert.deepEqual(page.told(), ["sharp 3"]);
});

test("a sharp picture made while she began to scroll is not shown over what came of it", async (t) => {
  const page = new Page(t);
  const made = page.holdCaptures();
  await page.shows();
  await page.passes(700);
  page.picture.acted(true);
  made.shift()!("b2xk");
  await page.shows();
  assert.deepEqual(page.told(), ["video all", "video all"]);
  await page.passes(800);
  made.shift()!("bmV3");
  await page.passes(0);
  assert.deepEqual(page.told(), ["sharp all"]);
});

test("what only a sharp picture caught on its way is drawn over by the next one", async (t) => {
  const page = await rested(t);
  await page.shows([3, 90]);
  assert.deepEqual(page.told(), ["sharp 3"]);
  page.picture.acted(false);
  await page.shows([3]);
  const made = page.holdCaptures();
  await page.passes(700);
  await page.shows([4]);
  made.shift()!("b25l");
  await page.passes(0);
  made.shift()!("dHdv");
  await page.passes(0);
  assert.deepEqual(page.told(), ["video 3", "sharp 3", "video 4,500,501"]);
});

test("a change is shown though no sharp picture of it can be made", async (t) => {
  const page = await rested(t);
  page.capture = async () => { throw new Error("Not now."); };
  await page.shows([7]);
  await page.passes(3_000);
  assert.deepEqual(page.told(), ["video 7"]);
  page.capture = async () => ({ data: "c2hhcnA=" });
  await page.passes(800);
  assert.deepEqual(page.told(), ["sharp 7"]);
});

test("a page that asks something is shown as it is, not once it has its answer", async (t) => {
  const page = await rested(t);
  page.capture = () => new Promise(() => undefined);
  await page.shows([7]);
  await page.passes(400);
  assert.deepEqual(page.told(), ["video 7"]);
});

test("two small changes far apart do not make one large piece", async (t) => {
  const page = await rested(t);
  await page.shows([0, 999]);
  await page.passes(800);
  assert.deepEqual(page.told(), ["video 0,999", "sharp all"]);
});
