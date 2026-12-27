import type { PagePoint } from "../../../shared/pageView";
import type { ChromeEvent } from "./chrome";
import type { ChromePage } from "./chromePages";
import { dragFiles, FILES_TO_COME, OUTSIDE } from "./pagePaste";

/** Something dragged on a page. Chromium would hand it to the machine's own
 *  screen, which has none: the mouse goes on as the drag's events instead. */
export class PageDrag {
  private data?: Record<string, unknown>;
  private entered = false;
  /** Files of the User's own computer are over the page. */
  private carried = false;
  /** What they did is told in its order. */
  private steps: Promise<void> = Promise.resolve();

  constructor(private readonly page: ChromePage) {}

  setUp(): Promise<unknown> {
    return this.page.send("Input.setInterceptDrags", { enabled: true });
  }

  take({ method, params }: ChromeEvent): void {
    if (method !== "Input.dragIntercepted") return;
    this.data = params.data;
    this.entered = false;
  }

  /** What the mouse does while something is dragged; false: nothing is. */
  async mouse({ type, x, y, modifiers }: Record<string, unknown>): Promise<boolean> {
    const { data } = this;
    if (!data || type !== "mouseMoved" && type !== "mouseReleased") return false;
    const step = (name: string): Promise<unknown> => this.page.send("Input.dispatchDragEvent", { type: name, x, y, data, modifiers: modifiers ?? 0 });
    if (!this.entered) await step("dragEnter");
    this.entered = true;
    await step("dragOver");
    if (type === "mouseMoved") return true;
    this.data = undefined;
    await step("drop");
    return false;
  }

  /** Files of the User's own computer: over the page, or, once they are here, let go there. */
  files(at: PagePoint | undefined, dropped?: string[]): Promise<void> {
    return this.inTurn(() => this.carry(at, dropped));
  }

  /** What drags something else over the page: files that are over it leave it, and come anew. */
  apart(work: () => Promise<void>): Promise<void> {
    return this.inTurn(async () => {
      await this.carry(undefined);
      await work();
    });
  }

  private inTurn(work: () => Promise<void>): Promise<void> {
    const step = this.steps.then(work);
    this.steps = step.catch(() => undefined);
    return step;
  }

  private async carry(at: PagePoint | undefined, dropped?: string[]): Promise<void> {
    if (!at && !this.carried) return;
    const step = (type: string): Promise<unknown> => dragFiles((method, params) => this.page.send(method, params), type, at ?? OUTSIDE, dropped ?? FILES_TO_COME);
    if (!this.carried) await step("dragEnter");
    this.carried = at !== undefined && !dropped;
    await step("dragOver");
    if (at && dropped) await step("drop");
  }
}
