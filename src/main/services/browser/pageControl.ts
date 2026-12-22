import { nativeImage, type BrowserWindow, type NativeImage } from "electron";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserTab } from "./browserTab";
import { keyPresses } from "./keyPresses";
import { DESCRIBE_PICKED_ELEMENT, pageScript, type PageScript } from "./pageScripts";

/** The world of the page the tools' scripts run in. */
const TOOLS_WORLD = "accordagents-browser";
/** The longest side of a picture a model reads without shrinking it itself,
 *  which would move every coordinate it names. */
const SCREENSHOT_MAX_SIDE = 1_568;
const SCREENSHOT_QUALITY = 80;
/** A click's or a key's effect shows within this, or as a page loading. */
const SETTLE_MS = 150;
const LOAD_WAIT_MS = 15_000;

export interface PagePoint {
  x: number;
  y: number;
}

type MouseButton = "left" | "right";

/** Drives one tab the way a person does: through its input, never the
 *  computer's mouse and keyboard, so it works while the tab is hidden. */
export class PageControl {
  /** How many of the page's pixels one of the last picture's is. */
  private pictureScale = 1;

  /** Members' actions running now, each with what the page said meanwhile. */
  private readonly actions = new Set<string[]>();

  constructor(private readonly tab: BrowserTab, private readonly window: () => BrowserWindow | undefined) {
    tab.onCdp((method, params) => {
      if (method === "Page.javascriptDialogOpening") this.answerDialog(params.type, params.message);
      if (method === "Page.fileChooserOpened") this.note("The page asked for a file. Give it one with app_browser_upload.");
    });
  }

  /** Runs a member's action. A dialog the page raises meanwhile (alert,
   *  confirm) would stop the page for good: it is answered, and told in
   *  `notes`. A file chooser would open on the User's screen: it does not. */
  async acting<T>(action: () => Promise<T>): Promise<{ value: T; notes: string[] }> {
    const notes: string[] = [];
    this.actions.add(notes);
    try {
      await this.interceptFileChooser(true);
      return { value: await action(), notes };
    } finally {
      this.actions.delete(notes);
      if (!this.busy()) void this.interceptFileChooser(false).catch(() => undefined);
    }
  }

  /** Whether a member acts on the page now. */
  busy(): boolean {
    return this.actions.size > 0;
  }

  /** The middle of the page in view. */
  async center(): Promise<PagePoint> {
    const { width, height } = await this.run<{ width: number; height: number }>("size");
    return { x: width / 2, y: height / 2 };
  }

  async run<T>(script: PageScript, input?: Record<string, unknown>): Promise<T> {
    const response = await this.evaluate(pageScript(script, input), await this.world());
    return response.value as T;
  }

  /** The member's own code in the page's own world, as its console runs it. */
  async runCode(code: string): Promise<unknown> {
    const { value, description } = await this.evaluate(code);
    return value === undefined ? description : value;
  }

  async screenshot(region?: { x: number; y: number; width: number; height: number }): Promise<string> {
    const image = await this.picture(region && {
      x: region.x * this.pictureScale, y: region.y * this.pictureScale,
      width: region.width * this.pictureScale, height: region.height * this.pictureScale
    });
    const size = region ? undefined : await this.run<{ width: number; height: number }>("size");
    const { width, height } = size ?? image.getSize();
    const shrink = Math.min(1, SCREENSHOT_MAX_SIDE / Math.max(width, height));
    if (size) this.pictureScale = 1 / shrink;
    return image.resize({ width: Math.round(width * shrink), height: Math.round(height * shrink), quality: "best" }).toJPEG(SCREENSHOT_QUALITY).toString("base64");
  }

  /** The page as it is drawn now, at the screen's own resolution. */
  async picture(clip?: { x: number; y: number; width: number; height: number }, beyondViewport = false): Promise<NativeImage> {
    const { data } = await this.tab.whilePaintable(this.window(), () => this.tab.send<{ data: string }>("Page.captureScreenshot", {
      format: "jpeg", quality: 90, ...(clip ? { clip: { ...clip, scale: 1 } } : {}), ...(beyondViewport ? { captureBeyondViewport: true } : {})
    }));
    return nativeImage.createFromBuffer(Buffer.from(data, "base64"));
  }

  /** A point of the last picture as a point of the page. */
  fromPicture(point: PagePoint): PagePoint {
    return { x: point.x * this.pictureScale, y: point.y * this.pictureScale };
  }

  async click(point: PagePoint, options: { button?: MouseButton; count?: number; modifiers?: number } = {}): Promise<void> {
    const { button = "left", count = 1, modifiers = 0 } = options;
    await this.focus();
    await this.mouse("mouseMoved", point, { modifiers });
    for (let clickCount = 1; clickCount <= count; clickCount += 1) {
      await this.mouse("mousePressed", point, { button, clickCount, modifiers });
      await this.mouse("mouseReleased", point, { button, clickCount, modifiers });
    }
    await this.settle();
  }

  async hover(point: PagePoint): Promise<void> {
    await this.mouse("mouseMoved", point);
    await delay(SETTLE_MS);
  }

  async drag(from: PagePoint, to: PagePoint): Promise<void> {
    await this.focus();
    await this.mouse("mouseMoved", from);
    await this.mouse("mousePressed", from, { button: "left", clickCount: 1 });
    const steps = 10;
    for (let step = 1; step <= steps; step += 1) {
      const at = { x: from.x + (to.x - from.x) * step / steps, y: from.y + (to.y - from.y) * step / steps };
      await this.mouse("mouseMoved", at, { button: "left", buttons: 1 });
    }
    await this.mouse("mouseReleased", to, { button: "left", clickCount: 1 });
    await this.settle();
  }

  async scroll(point: PagePoint, deltaX: number, deltaY: number): Promise<void> {
    await this.mouse("mouseWheel", point, { deltaX, deltaY });
    await delay(SETTLE_MS);
  }

  async type(text: string): Promise<void> {
    await this.focus();
    // Line breaks are the Enter key: a form or an editor acts on it.
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      if (index > 0) await this.press("Enter");
      if (line) await this.tab.send("Input.insertText", { text: line });
    }
    await this.settle();
  }

  async press(keys: string, repeat = 1, signal?: AbortSignal): Promise<void> {
    await this.focus();
    const presses = keyPresses(keys, process.platform === "darwin");
    for (let count = 0; count < repeat; count += 1) {
      signal?.throwIfAborted();
      for (const { down, up } of presses) {
        await this.tab.send("Input.dispatchKeyEvent", { ...down });
        await this.tab.send("Input.dispatchKeyEvent", { ...up });
      }
    }
    await this.settle();
  }

  async setFiles(ref: string, files: string[]): Promise<void> {
    const { objectId } = await this.evaluate(pageScript("handle", { ref }), await this.world(), false);
    await this.tab.send("DOM.setFileInputFiles", { files, objectId });
  }

  async responseBody(requestId: string): Promise<string> {
    const { body, base64Encoded } = await this.tab.send<{ body: string; base64Encoded: boolean }>("Network.getResponseBody", { requestId });
    return base64Encoded ? `(binary, ${Buffer.byteLength(body, "base64")} bytes)` : body;
  }

  /** The next element the User clicks on the page; undefined once `signal` ends the wait. */
  async pickElement(signal: AbortSignal): Promise<{ selector: string; html: string; image?: string } | undefined> {
    await this.tab.send("DOM.enable");
    await this.tab.send("Overlay.enable");
    const picked = new Promise<number | undefined>((resolve) => {
      const stop = this.tab.onCdp((method, params) => {
        if (method === "Overlay.inspectNodeRequested") finish(params.backendNodeId);
        if (method === "Overlay.inspectModeCanceled") finish(undefined);
      });
      const finish = (node: number | undefined): void => { stop(); resolve(node); };
      if (signal.aborted) finish(undefined);
      else signal.addEventListener("abort", () => finish(undefined), { once: true });
    });
    await this.tab.send("Overlay.setInspectMode", {
      mode: "searchForNode",
      highlightConfig: { showInfo: true, contentColor: { r: 111, g: 168, b: 220, a: 0.4 }, paddingColor: { r: 147, g: 196, b: 125, a: 0.35 }, marginColor: { r: 246, g: 178, b: 107, a: 0.35 } }
    });
    const backendNodeId = await picked;
    await this.tab.send("Overlay.setInspectMode", { mode: "none", highlightConfig: {} });
    await this.tab.send("Overlay.disable");
    if (backendNodeId === undefined) return undefined;
    const { object } = await this.tab.send("DOM.resolveNode", { backendNodeId });
    const { result } = await this.tab.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: DESCRIBE_PICKED_ELEMENT, returnByValue: true });
    const { selector, html, box } = result.value;
    const image = box.width > 0 && box.height > 0 ? await this.picture(box, true).catch(() => undefined) : undefined;
    return { selector, html, ...(image && !image.isEmpty() ? { image: `data:image/jpeg;base64,${image.toJPEG(SCREENSHOT_QUALITY).toString("base64")}` } : {}) };
  }

  /** Waits for what an action set off: a moment, then the page it opened. */
  async settle(): Promise<void> {
    await delay(SETTLE_MS);
    await this.loaded();
  }

  /** The page as it is, or the one it is on the way to. */
  async loaded(): Promise<void> {
    const until = Date.now() + LOAD_WAIT_MS;
    while (this.tab.contents().isLoadingMainFrame() && Date.now() < until) await delay(SETTLE_MS);
  }

  /** On screen with no member acting, the dialog is the User's to answer. */
  private answerDialog(type: string, message: string): void {
    if (!this.busy() && this.tab.onScreen()) return;
    const accept = type === "alert" || type === "beforeunload";
    void this.tab.send("Page.handleJavaScriptDialog", { accept }).catch(() => undefined);
    this.note(`The page showed ${type === "alert" ? "an alert" : `a ${type} dialog`} (${accept ? "accepted" : "dismissed"}): ${message}`);
  }

  private note(text: string): void {
    for (const notes of this.actions) notes.push(text);
  }

  private async interceptFileChooser(enabled: boolean): Promise<void> {
    // An empty tab has no page yet to answer.
    if (this.tab.pageUrl()) await this.tab.send("Page.setInterceptFileChooserDialog", { enabled });
  }

  private async focus(): Promise<void> {
    // A page off the screen acts as one in front of the User.
    await this.tab.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  private mouse(type: string, point: PagePoint, options: Record<string, unknown> = {}): Promise<unknown> {
    const scale = this.tab.inputScale();
    return this.tab.send("Input.dispatchMouseEvent", { type, x: point.x * scale, y: point.y * scale, ...options });
  }

  private async world(): Promise<number> {
    const { frameTree } = await this.tab.send("Page.getFrameTree");
    const { executionContextId } = await this.tab.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: TOOLS_WORLD });
    return executionContextId;
  }

  private async evaluate(expression: string, contextId?: number, returnByValue = true): Promise<{ value?: unknown; objectId?: string; description?: string }> {
    const { result, exceptionDetails } = await this.tab.send("Runtime.evaluate", {
      expression, returnByValue, awaitPromise: true, userGesture: true, replMode: contextId === undefined, ...(contextId === undefined ? {} : { contextId })
    });
    if (exceptionDetails) {
      const thrown = String(exceptionDetails.exception?.description ?? exceptionDetails.text);
      throw new Error(contextId === undefined ? thrown : thrown.split("\n")[0]!.replace(/^Error: /, ""));
    }
    return result;
  }
}
