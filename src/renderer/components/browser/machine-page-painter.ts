import { PAGE_SQUARE, type MachinePageEvent, type PageSquares } from "../../../shared/pageView";

type Frame = Extract<MachinePageEvent, { type: "frame" }>;

/** A picture that takes longer to read does not come any more. */
const DECODE_WAIT_MS = 3_000;
/** Tabs whose last picture stays, to be there as she comes back to one. */
const KEPT_TABS = 6;

const kept = new Map<string, HTMLCanvasElement>();

/** The canvas a tab's page is drawn on, with the last picture of it. */
export function pageCanvas(tabId: string): HTMLCanvasElement {
  // One with nothing on it yet takes no room.
  const canvas = kept.get(tabId) ?? Object.assign(document.createElement("canvas"), { width: 0, height: 0 });
  kept.delete(tabId);
  kept.set(tabId, canvas);
  const [oldest] = kept.keys();
  if (kept.size > KEPT_TABS) kept.delete(oldest!);
  return canvas;
}

export interface PagePainterDependencies {
  /** It is on the screen. */
  drawn(frame: Frame): void;
  /** The video of this view cannot be shown. */
  noVideo(view: number): void;
}

/** Draws the live picture of a machine's page, one moment after another. */
export class PagePainter {
  private decoder?: VideoDecoder;
  private decoded?: { resolve(frame: VideoFrame): void; reject(error: Error): void };
  private work: Promise<void> = Promise.resolve();
  private view = 0;
  private stopped = false;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly deps: PagePainterDependencies) {}

  take(frame: Frame): void {
    this.view = Math.max(this.view, frame.view);
    this.work = this.work.then(() => this.draw(frame)).catch((error: unknown) => {
      if (this.stopped || frame.view !== this.view) return;
      console.error("A picture of a machine's page was not drawn.", error);
      if (frame.codec) this.deps.noVideo(frame.view);
      else this.deps.drawn(frame);
    });
  }

  stop(): void {
    this.stopped = true;
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    this.decoded?.reject(new Error("The page is not shown any more."));
  }

  private async draw(frame: Frame): Promise<void> {
    if (this.stopped || frame.view !== this.view) return;
    const picture = frame.codec ? await this.decode(frame, frame.codec) : await createImageBitmap(new Blob([new Uint8Array(frame.data)], { type: "image/jpeg" }));
    if (!this.stopped) {
      const { canvas } = this;
      const { place, changed } = frame;
      const [width, height] = "displayWidth" in picture ? [picture.displayWidth, picture.displayHeight] : [picture.width, picture.height];
      if (!place && !changed && (canvas.width !== width || canvas.height !== height)) {
        canvas.width = width;
        canvas.height = height;
      }
      canvas.style.width = `${frame.drawnWidth}px`;
      canvas.style.height = `${frame.drawnHeight}px`;
      const context = canvas.getContext("2d")!;
      if (place) context.drawImage(picture, place.x, place.y);
      else {
        context.save();
        if (changed) context.clip(squaresPath(changed, canvas));
        context.drawImage(picture, 0, 0, canvas.width, canvas.height);
        context.restore();
      }
      this.deps.drawn(frame);
    }
    picture.close();
  }

  private decode({ data, key }: Frame, codec: string): Promise<VideoFrame> {
    if (key) {
      if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
      this.decoder = new VideoDecoder({
        output: (picture) => {
          if (this.decoded) this.decoded.resolve(picture);
          else picture.close();
        },
        error: (error) => this.decoded?.reject(error)
      });
      this.decoder.configure({ codec, optimizeForLatency: true });
    }
    const { decoder } = this;
    if (!decoder) return Promise.reject(new Error("The video has not begun."));
    return new Promise<VideoFrame>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The video stands still.")), DECODE_WAIT_MS);
      const over = (): void => {
        clearTimeout(timer);
        this.decoded = undefined;
      };
      this.decoded = {
        resolve: (picture) => { over(); resolve(picture); },
        reject: (error) => { over(); reject(error); }
      };
      decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: performance.now() * 1000, data }));
    });
  }
}

/** These squares on a canvas that may have more points than their picture. */
function squaresPath({ width, height, squares }: PageSquares, canvas: HTMLCanvasElement): Path2D {
  const path = new Path2D();
  const across = Math.ceil(width / PAGE_SQUARE);
  const [scaleX, scaleY] = [canvas.width / width, canvas.height / height];
  for (const square of squares) {
    const [left, top] = [square % across * PAGE_SQUARE, Math.floor(square / across) * PAGE_SQUARE];
    const [x, y] = [Math.floor(left * scaleX), Math.floor(top * scaleY)];
    path.rect(x, y, Math.ceil((left + PAGE_SQUARE) * scaleX) - x, Math.ceil((top + PAGE_SQUARE) * scaleY) - y);
  }
  return path;
}
