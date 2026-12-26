import { CLIPBOARD_BYTES_MAX, PAGE_SQUARE, type PagePoint } from "../../../shared/pageView";
import type { ChromePage } from "./chromePages";

/** Its page has an address of its own, which nothing outside this Chrome answers. */
export const WORKSHOP_ORIGIN = "https://workshop.accordagents.invalid";
/** Seen by nobody for this long, it goes. */
const IDLE_CLOSE_MS = 30_000;
const VIDEO = { bitrate: 8_000_000, bitrateMode: "variable", latencyMode: "realtime", contentHint: "text", framerate: 30, avc: { format: "annexb" } };
const FRAME_US = Math.round(1_000_000 / VIDEO.framerate);
/** With more of its squares new than this share, all of the picture is. */
const ALL_NEW = 0.75;

export interface PictureLook {
  width: number;
  height: number;
  /** Which of its squares are not as in the picture before; none given: all of them. */
  changed?: number[];
}

export interface VideoPiece {
  codec: string;
  key: boolean;
  data: Buffer;
}

/** What is done with the pictures of one page. */
export interface PictureBench {
  /** The next one, beside the one before. */
  look(jpeg: string): Promise<PictureLook>;
  /** The one looked at last, as video. `afresh`: whoever gets it has none of the ones before. */
  encode(afresh: boolean): Promise<VideoPiece>;
  /** The squares in which two larger ones of the same page differ. */
  compare(before: string, after: string): Promise<number[]>;
  /** The piece of a larger one these squares are in, and its place there. */
  cut(jpeg: string, squares: number[]): Promise<{ place: PagePoint; data: Buffer }>;
}

/** Her clipboard as it goes between the two computers. */
export interface ClipboardContent {
  text?: string;
  html?: string;
  /** PNG. */
  image?: Buffer;
}

/** H.264 names how large its pictures may be: the smallest level that holds this one. */
const PAGE = `globalThis.workshop = (() => {
  const LEVELS = [[5120, "20"], [8192, "28"], [22080, "32"], [Infinity, "33"]];
  const SQUARE = ${PAGE_SQUARE};
  const base64 = (bytes) => bytes.toBase64();
  const decode = async (jpeg) => (await new ImageDecoder({ data: Uint8Array.fromBase64(jpeg), type: "image/jpeg" }).decode()).image;
  // The one she looks at, by its number: what is still done for one before gets nothing.
  let current = 0, seen, encoder, size = "", count = 0, codec, done;
  const mine = (picture) => {
    if (picture < current) throw new Error("Another page is looked at.");
    if (picture === current) return;
    current = picture;
    seen?.image.close();
    seen = undefined;
  };
  const read = async (jpeg) => {
    const image = await decode(jpeg);
    const { displayWidth: width, displayHeight: height } = image;
    const points = new Uint32Array(width * height);
    await image.copyTo(points, { format: "RGBA" });
    return { image, width, height, points };
  };
  // Where squares of the picture seen last are on one of the same page that may be larger.
  const place = (left, top, right, bottom, width, height) => {
    const x = SQUARE * width / seen.width, y = SQUARE * height / seen.height;
    return { x: Math.floor(left * x), y: Math.floor(top * y), right: Math.min(Math.ceil(right * x), width), bottom: Math.min(Math.ceil(bottom * y), height) };
  };
  const differing = (before, { points, width, height }) => {
    const differs = ({ x, y, right, bottom }) => {
      for (let row = y; row < bottom; row += 1) for (let at = row * width + x; at < row * width + right; at += 1) if (points[at] !== before.points[at]) return true;
      return false;
    };
    const across = Math.ceil(seen.width / SQUARE), down = Math.ceil(seen.height / SQUARE), squares = [];
    for (let top = 0; top < down; top += 1) for (let left = 0; left < across; left += 1) if (differs(place(left, top, left + 1, top + 1, width, height))) squares.push(top * across + left);
    return squares;
  };
  // What this page puts there itself is nobody's copy.
  let own = 0, copied = Promise.withResolvers();
  navigator.clipboard.addEventListener("clipboardchange", () => {
    if (own > 0) { own -= 1; return; }
    copied.resolve(true);
    copied = Promise.withResolvers();
  });
  const configure = (width, height) => {
    if (encoder && encoder.state !== "closed") encoder.close();
    codec = "avc1.42e0" + LEVELS.find(([most]) => Math.ceil(width / 16) * Math.ceil(height / 16) <= most)[1];
    encoder = new VideoEncoder({
      output: (chunk) => { const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes); done.resolve({ codec, key: chunk.type === "key", data: base64(bytes) }); },
      error: (error) => done.reject(error)
    });
    encoder.configure({ codec, width, height, ...${JSON.stringify(VIDEO)} });
    size = width + "x" + height;
    count = 0;
  };
  return {
    async look(picture, jpeg) {
      mine(picture);
      const before = seen;
      seen = undefined;
      before?.image.close();
      const next = await read(jpeg);
      mine(picture);
      seen = next;
      const { width, height } = seen;
      if (before?.width !== width || before.height !== height) return { width, height };
      const changed = differing(before, seen);
      return changed.length > Math.ceil(width / SQUARE) * Math.ceil(height / SQUARE) * ${ALL_NEW} ? { width, height } : { width, height, changed };
    },
    async compare(picture, ...jpegs) {
      const pictures = await Promise.all(jpegs.map(read));
      for (const { image } of pictures) image.close();
      mine(picture);
      return differing(...pictures);
    },
    async cut(picture, jpeg, squares) {
      const image = await decode(jpeg);
      mine(picture);
      const across = Math.ceil(seen.width / SQUARE), lefts = squares.map((square) => square % across), tops = squares.map((square) => Math.floor(square / across));
      const { x, y, right, bottom } = place(Math.min(...lefts), Math.min(...tops), Math.max(...lefts) + 1, Math.max(...tops) + 1, image.displayWidth, image.displayHeight);
      const canvas = new OffscreenCanvas(right - x, bottom - y);
      canvas.getContext("2d").drawImage(image, -x, -y);
      image.close();
      const piece = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
      return { place: { x, y }, data: base64(new Uint8Array(await piece.arrayBuffer())) };
    },
    async encode(picture, afresh) {
      mine(picture);
      const width = seen.width & ~1, height = seen.height & ~1;
      if (afresh || !encoder || encoder.state === "closed" || size !== width + "x" + height) configure(width, height);
      const frame = new VideoFrame(seen.image, { timestamp: count * ${FRAME_US}, visibleRect: { x: 0, y: 0, width, height } });
      done = Promise.withResolvers();
      encoder.encode(frame, { keyFrame: count === 0 });
      frame.close();
      count += 1;
      return done.promise;
    },
    async put({ text, html, image }) {
      const blobs = {
        ...(text === undefined ? {} : { "text/plain": new Blob([text], { type: "text/plain" }) }),
        ...(html === undefined ? {} : { "text/html": new Blob([html], { type: "text/html" }) }),
        ...(image === undefined ? {} : { "image/png": new Blob([Uint8Array.fromBase64(image)], { type: "image/png" }) })
      };
      own += 1;
      await navigator.clipboard.write([new ClipboardItem(blobs)]).catch((error) => { own -= 1; throw error; });
    },
    async take() {
      const [item] = await navigator.clipboard.read();
      const read = async (type) => item?.types.includes(type) ? item.getType(type) : undefined;
      const image = await read("image/png");
      return { text: await (await read("text/plain"))?.text(), html: await (await read("text/html"))?.text(), image: image && base64(new Uint8Array(await image.arrayBuffer())) };
    },
    changed: () => copied.promise,
    async png(data, type, maxBytes) {
      const image = new Image();
      image.src = URL.createObjectURL(new Blob([Uint8Array.fromBase64(data)], { type }));
      await image.decode();
      for (let scale = 1; ; scale *= 0.7) {
        const canvas = new OffscreenCanvas(Math.max(1, image.naturalWidth * scale), Math.max(1, image.naturalHeight * scale));
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        const png = await canvas.convertToBlob();
        if (png.size <= maxBytes) return base64(new Uint8Array(await png.arrayBuffer()));
      }
    }
  };
})();`;

/**
 * A page of the program's own in the machine's Chrome, for as long as the
 * User looks at another one: it makes video of the pictures, and reads and
 * writes the clipboard, which only pages can.
 */
export class Workshop {
  private page?: Promise<ChromePage>;
  private idle?: NodeJS.Timeout;
  /** Whether what is copied next is still waited for. */
  private listening = false;
  private pictures = 0;
  private readonly inUse = new Set<object>();

  constructor(private readonly openPage: () => Promise<ChromePage>, private readonly copied: () => void) {}

  /** Kept while somebody holds it. */
  hold(): () => void {
    const hold = {};
    this.inUse.add(hold);
    clearTimeout(this.idle);
    return () => {
      this.inUse.delete(hold);
      if (this.inUse.size > 0) return;
      clearTimeout(this.idle);
      this.idle = setTimeout(() => this.close(), IDLE_CLOSE_MS);
      this.idle.unref();
    };
  }

  /** For the page she looks at from now on: the one before gets nothing more. */
  bench(): PictureBench {
    const picture = this.pictures += 1;
    return {
      look: (jpeg) => this.run("look", picture, jpeg),
      encode: async (afresh) => {
        const piece = await this.run<Omit<VideoPiece, "data"> & { data: string }>("encode", picture, afresh);
        return { ...piece, data: Buffer.from(piece.data, "base64") };
      },
      compare: (before, after) => this.run("compare", picture, before, after),
      cut: async (jpeg, squares) => {
        const { place, data } = await this.run<{ place: PagePoint; data: string }>("cut", picture, jpeg, squares);
        return { place, data: Buffer.from(data, "base64") };
      }
    };
  }

  async putOnClipboard({ image, ...content }: ClipboardContent): Promise<void> {
    await this.run("put", { ...content, ...(image ? { image: image.toString("base64") } : {}) });
  }

  async readClipboard(): Promise<ClipboardContent> {
    const { image, ...content } = await this.run<{ text?: string; html?: string; image?: string }>("take");
    return { ...content, ...(image ? { image: Buffer.from(image, "base64") } : {}) };
  }

  /** A picture of any kind a page may draw, as a PNG that can go over. */
  async png({ bytes, type }: { bytes: Buffer; type: string }): Promise<Buffer> {
    return Buffer.from(await this.run<string>("png", bytes.toString("base64"), type, CLIPBOARD_BYTES_MAX), "base64");
  }

  /** Says each time something is copied, from now on. */
  listen(): void {
    if (this.listening) return;
    this.listening = true;
    void this.run<boolean>("changed").then(() => {
      this.listening = false;
      if (this.inUse.size === 0) return;
      this.copied();
      this.listen();
    }, () => { this.listening = false; });
  }

  close(): void {
    const { page } = this;
    this.page = undefined;
    page?.then((open) => open.close(), () => undefined);
  }

  // ---------------------------------------------------------------------------

  private async run<T>(name: string, ...args: unknown[]): Promise<T> {
    const page = this.page ??= this.open();
    // Its Chrome ended, or it never came: made anew when it is next needed.
    const failed = (error: Error): never => {
      if (this.page === page) this.page = undefined;
      throw error;
    };
    const { result, exceptionDetails } = await (await page.catch(failed)).send("Runtime.evaluate", {
      expression: `workshop.${name}(${args.map((arg) => JSON.stringify(arg) ?? "undefined").join(",")})`, returnByValue: true, awaitPromise: true, userGesture: true
    }, 0).catch(failed);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value as T;
  }

  private async open(): Promise<ChromePage> {
    const page = await this.openPage();
    const loaded = new Promise<void>((resolve) => page.onEvent(({ method, params }) => {
      if (method === "Fetch.requestPaused") {
        void page.send("Fetch.fulfillRequest", {
          requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/html" }], body: Buffer.from("<!doctype html>").toString("base64")
        }).catch(() => undefined);
      } else if (method === "Page.loadEventFired") resolve();
      else if (method === "Inspector.targetCrashed") page.close();
    }));
    await Promise.all([
      page.send("Page.enable"), page.send("Fetch.enable", { patterns: [{ urlPattern: `${WORKSHOP_ORIGIN}/*` }] }), page.send("Emulation.setFocusEmulationEnabled", { enabled: true }), page.run()
    ]);
    await page.send("Page.navigate", { url: WORKSHOP_ORIGIN });
    await loaded;
    await page.send("Runtime.evaluate", { expression: PAGE });
    return page;
  }
}
