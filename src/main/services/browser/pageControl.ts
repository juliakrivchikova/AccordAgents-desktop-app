import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { abortable } from "./abortable";
import { CARD_PICTURE } from "./chatBrowser";
import { keyPresses } from "./keyPresses";
import { DESCRIBE_PICKED_ELEMENT, pageScript, type PageScript } from "./pageScripts";
import type { PageTab, PictureRequest } from "./pageTab";

/** The world of the page the tools' scripts run in. */
const TOOLS_WORLD = "accordagents-browser";
/** The longest side of a picture a model reads without shrinking it itself,
 *  which would move every coordinate it names. */
const SCREENSHOT_MAX_SIDE = 1_568;
const SCREENSHOT_QUALITY = 80;
/** A click's or a key's effect shows within this, or as a page loading. */
const SETTLE_MS = 150;
/** A page that has not loaded by then is left to go on. */
export const LOAD_WAIT_MS = 15_000;
export const NOT_ANSWERED = "The page has not answered yet. Look at it in a while.";
/** How an element under the pointer is marked while one is picked, in the colours of Chromium's own inspector. */
const PICK_HIGHLIGHT = {
  showInfo: true, contentColor: { r: 111, g: 168, b: 220, a: 0.4 }, paddingColor: { r: 147, g: 196, b: 125, a: 0.35 }, marginColor: { r: 246, g: 178, b: 107, a: 0.35 }
};

export interface PagePoint {
  x: number;
  y: number;
}

type MouseButton = "left" | "right";

/** Whose action on the page it is. */
export interface ActionOf {
  /** Its call: given up, the action ends at once. */
  signal?: AbortSignal;
  /** Why the member may not go on. */
  refusal: () => string | undefined;
  /** Whether it may be told what the page that is there now says. */
  hears: () => boolean;
  /** The page opened a tab meanwhile. */
  opened?: (tab: PageTab) => void;
}

/** Something a member does to the page. */
interface PageAction extends ActionOf {
  /** What the page said meanwhile. */
  notes: string[];
  over: boolean;
}

/** Drives one tab the way a person does: through its input, never the
 *  computer's mouse and keyboard, so it works while the tab is hidden. */
export class PageControl {
  /** How many of the page's pixels one of the last picture's is. */
  private pictureScale = 1;

  /** Members' actions running now. */
  private readonly actions = new Set<PageAction>();
  /** The one a command to the page is part of. */
  private readonly action = new AsyncLocalStorage<PageAction>();
  /** The one of them whose input the page got last: what the page does next is its doing. */
  private driver?: PageAction;
  /** Keys on their way to the page. */
  private keys = 0;

  /** `drives`: a member gives the page input. */
  constructor(private readonly tab: PageTab, private readonly drives?: () => void) {
    tab.onCdp((method, params) => {
      if (method === "Page.javascriptDialogOpening") this.answerDialog(params.type, params.message);
      if (method === "Page.fileChooserOpened") this.note("The page asked for a file. Give it one with app_browser_upload.");
    });
  }

  /** Runs a member's action; whether it may go on is looked at before each
   *  command it sends the page. A dialog the page raises meanwhile (alert,
   *  confirm) would stop the page for good: it is answered, and told in
   *  `notes`. A file chooser would open on the User's screen: it does not. */
  async acting<T>(action: () => Promise<T>, by: ActionOf): Promise<{ value: T; notes: string[] }> {
    const own: PageAction = { ...by, notes: [], over: false };
    this.check(own);
    this.actions.add(own);
    try {
      const value = await abortable(this.action.run(own, async () => {
        const intercepted = this.interceptFileChooser(true);
        if (this.tab.waits()) intercepted.catch(() => undefined);
        else await intercepted;
        this.check();
        return action();
      }), by.signal);
      return { value, notes: own.notes };
    } finally {
      own.over = true;
      this.actions.delete(own);
      if (this.driver === own) this.driver = undefined;
      if (!this.busy()) void this.interceptFileChooser(false).catch(() => undefined);
    }
  }

  /** Whether a member acts on the page now. */
  busy(): boolean {
    return this.actions.size > 0;
  }

  /** Whether what the page does next is the doing of a member who acts on it now. */
  isDriven(): boolean {
    return this.driver !== undefined;
  }

  /** Whether a key a member pressed is on its way to the page. */
  typing(): boolean {
    return this.keys > 0;
  }

  /** The page opened a tab: it is of the member whose action made it, if one did. */
  pageOpened(tab: PageTab): void {
    this.driver?.opened?.(tab);
  }

  /** The middle of the page in view. */
  async center(): Promise<PagePoint> {
    const { width, height } = await this.run<{ width: number; height: number }>("size");
    return { x: width / 2, y: height / 2 };
  }

  async run<T>(script: PageScript, input?: Record<string, unknown>): Promise<T> {
    if (script === "fill") this.drive();
    const response = await this.evaluate(pageScript(script, this.tab.pageNumber(), input), await this.world());
    return response.value as T;
  }

  /** The member's own code in the page's own world, as its console runs it. */
  async runCode(code: string): Promise<unknown> {
    this.drive();
    const { value, description } = await this.evaluate(code);
    return value === undefined ? description : value;
  }

  async screenshot(region?: { x: number; y: number; width: number; height: number }): Promise<string> {
    const page = await this.run<{ width: number; height: number; scrollX: number; scrollY: number }>("size");
    if (!region) this.pictureScale = Math.max(1, Math.max(page.width, page.height) / SCREENSHOT_MAX_SIDE);
    const scale = this.pictureScale;
    const image = await this.picture(region ? {
      // Chromium cuts a part out of the whole page, a member out of what is in view.
      clip: { x: page.scrollX + region.x * scale, y: page.scrollY + region.y * scale, width: region.width * scale, height: region.height * scale },
      maxSide: SCREENSHOT_MAX_SIDE, quality: SCREENSHOT_QUALITY
    } : { width: Math.round(page.width / scale), quality: SCREENSHOT_QUALITY });
    if (!image) throw new Error("The page could not be pictured.");
    return image;
  }

  /** The page as it is drawn now. */
  async picture(picture: PictureRequest): Promise<string | undefined> {
    await this.ready();
    const image = await this.tab.capture(picture);
    // It may be of a page that came meanwhile.
    this.check();
    return image;
  }

  /** The page as its card in the chat shows it, unless another came to the
   *  tab meanwhile. `shown`: the address the card names and which page that was. */
  async cardPicture(shown: { url: string; page: number }): Promise<string | undefined> {
    const { tab } = this;
    const isThere = (): boolean => tab.started() && tab.pageNumber() === shown.page && tab.pageUrl() === shown.url && !tab.state().problem;
    const image = isThere() ? await this.picture(CARD_PICTURE) : undefined;
    return isThere() ? image : undefined;
  }

  /** A point of the last picture as a point of the page. */
  fromPicture(point: PagePoint): PagePoint {
    return { x: point.x * this.pictureScale, y: point.y * this.pictureScale };
  }

  async click(point: PagePoint, options: { button?: MouseButton; count?: number; modifiers?: number } = {}): Promise<void> {
    const { button = "left", count = 1, modifiers = 0 } = options;
    await this.takeInput();
    await this.mouse("mouseMoved", point, { modifiers });
    for (let clickCount = 1; clickCount <= count; clickCount += 1) {
      await this.mouse("mousePressed", point, { button, clickCount, modifiers });
      await this.mouse("mouseReleased", point, { button, clickCount, modifiers });
    }
    await this.settle();
  }

  async hover(point: PagePoint): Promise<void> {
    await this.takeInput();
    await this.mouse("mouseMoved", point);
    await delay(SETTLE_MS);
  }

  async drag(from: PagePoint, to: PagePoint): Promise<void> {
    await this.takeInput();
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
    await this.takeInput();
    await this.mouse("mouseWheel", point, { deltaX, deltaY });
    await delay(SETTLE_MS);
  }

  async type(text: string): Promise<void> {
    await this.takeInput();
    // Line breaks are the Enter key: a form or an editor acts on it.
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      if (index > 0) await this.press("Enter");
      if (line) await this.send("Input.insertText", { text: line });
    }
    await this.settle();
  }

  async press(keys: string, repeat = 1): Promise<void> {
    await this.takeInput();
    const presses = keyPresses(keys, process.platform === "darwin");
    for (let count = 0; count < repeat; count += 1) {
      for (const { down, up } of presses) {
        await this.key(down);
        await this.key(up);
      }
    }
    await this.settle();
  }

  async setFiles(ref: string, files: string[]): Promise<void> {
    this.drive();
    const { objectId } = await this.evaluate(pageScript("handle", this.tab.pageNumber(), { ref }), await this.world(), false);
    await this.send("DOM.setFileInputFiles", { files, objectId });
  }

  async responseBody(requestId: string): Promise<string> {
    const { body, base64Encoded } = await this.send<{ body: string; base64Encoded: boolean }>("Network.getResponseBody", { requestId });
    return base64Encoded ? `(binary, ${Buffer.byteLength(body, "base64")} bytes)` : body;
  }

  /** The next element the User clicks on the page; undefined once `signal`
   *  ends the wait or the page goes. */
  async pickElement(signal: AbortSignal): Promise<{ selector: string; html: string; image?: string } | undefined> {
    await this.send("DOM.enable");
    await this.send("Overlay.enable");
    let finish: (node?: number) => void = () => undefined;
    const picked = new Promise<number | undefined>((resolve) => { finish = resolve; });
    const cancel = (): void => finish();
    const stop = this.tab.onCdp((method, params) => {
      if (method === "Overlay.inspectNodeRequested") finish(params.backendNodeId);
      if (method === "Overlay.inspectModeCanceled" || method === "Page.frameNavigated" && !params.frame.parentId) finish();
    });
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    try {
      await this.send("Overlay.setInspectMode", { mode: "searchForNode", highlightConfig: PICK_HIGHLIGHT });
      const node = await picked;
      const element = node === undefined || !this.tab.started() ? undefined : await this.describe(node);
      return signal.aborted ? undefined : element;
    } finally {
      stop();
      signal.removeEventListener("abort", cancel);
      // A page that crashed took it along.
      if (this.tab.started()) await this.endPicking().catch(() => undefined);
    }
  }

  private async endPicking(): Promise<void> {
    await this.send("Overlay.setInspectMode", { mode: "none", highlightConfig: {} });
    await this.send("Overlay.disable");
  }

  private async describe(backendNodeId: number): Promise<{ selector: string; html: string; image?: string }> {
    // Its picture is without the mark it was picked with.
    await this.endPicking();
    const { object } = await this.send("DOM.resolveNode", { backendNodeId });
    const { result, exceptionDetails } = await this.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: DESCRIBE_PICKED_ELEMENT, returnByValue: true });
    if (exceptionDetails) throw new Error("This element could not be read.");
    const { selector, html, box } = result.value;
    const image = box.width > 0 && box.height > 0
      ? await this.picture({ clip: box, beyondViewport: true, quality: SCREENSHOT_QUALITY }).catch(() => undefined) : undefined;
    return { selector, html, ...(image ? { image: `data:image/jpeg;base64,${image}` } : {}) };
  }

  /** Waits for what an action set off: a moment, then the page it opened. */
  async settle(): Promise<void> {
    await delay(SETTLE_MS, undefined, { signal: this.action.getStore()?.signal });
    await this.loaded();
  }

  /** The page as it is, or the one it is on the way to; a slow one is waited for only so long. */
  async loaded(signal = this.action.getStore()?.signal): Promise<void> {
    const until = Date.now() + LOAD_WAIT_MS;
    while (this.tab.loading() && Date.now() < until) await delay(SETTLE_MS, undefined, { signal });
  }

  /** On screen with no member acting, the dialog is the User's to answer. */
  private answerDialog(type: string, message: string): void {
    if (!this.busy() && this.tab.onScreen()) return;
    const accept = type === "alert" || type === "beforeunload";
    void this.tab.send("Page.handleJavaScriptDialog", { accept }).catch(() => undefined);
    this.note(`The page showed ${type === "alert" ? "an alert" : `a ${type} dialog`} (${accept ? "accepted" : "dismissed"}): ${message}`);
  }

  private note(text: string): void {
    for (const { notes, hears } of this.actions) if (hears()) notes.push(text);
  }

  /** Throws once the member's action may not go on. */
  check(action = this.action.getStore()): void {
    action?.signal?.throwIfAborted();
    const refusal = action?.over ? undefined : action?.refusal();
    if (refusal) throw new Error(refusal);
  }

  private async send<T = any>(method: string, params?: Record<string, unknown>): Promise<T> {
    await this.ready();
    return this.tab.send<T>(method, params);
  }

  /** Whether the next command may go. Chromium keeps one for the page that is
   *  on its way: whose page that is, is looked at once it came. */
  private async ready(): Promise<void> {
    if (this.tab.waits()) await this.loaded();
    if (this.tab.waits()) throw new Error(NOT_ANSWERED);
    this.check();
  }

  private async interceptFileChooser(enabled: boolean): Promise<void> {
    // An empty tab has no page yet to answer.
    if (this.tab.pageUrl() && this.tab.started()) await this.tab.send("Page.setInterceptFileChooserDialog", { enabled });
  }

  /** The page gets the action's input: what it does next is that action's doing. */
  private drive(): void {
    this.check();
    this.driver = this.action.getStore();
    this.drives?.();
  }

  /** Makes a page off the screen take input as one in front of the User:
   *  Chromium drops it before the page is drawn once and holds it back while
   *  the page is hidden. */
  private async takeInput(): Promise<void> {
    this.drive();
    if (!this.tab.takesInput()) await this.picture({ quality: SCREENSHOT_QUALITY });
    await this.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  private async key(event: object): Promise<void> {
    await this.ready();
    this.keys += 1;
    try {
      await this.tab.send("Input.dispatchKeyEvent", { ...event });
    } finally {
      this.keys -= 1;
    }
  }

  private mouse(type: string, point: PagePoint, options: Record<string, unknown> = {}): Promise<unknown> {
    const scale = this.tab.inputScale();
    return this.send("Input.dispatchMouseEvent", { type, x: point.x * scale, y: point.y * scale, ...options });
  }

  private async world(): Promise<number> {
    const { frameTree } = await this.send("Page.getFrameTree");
    const { executionContextId } = await this.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: TOOLS_WORLD });
    return executionContextId;
  }

  private async evaluate(expression: string, contextId?: number, returnByValue = true): Promise<{ value?: unknown; objectId?: string; description?: string }> {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression, returnByValue, awaitPromise: true, userGesture: true, replMode: contextId === undefined, ...(contextId === undefined ? {} : { contextId })
    });
    if (exceptionDetails) {
      const thrown = String(exceptionDetails.exception?.description ?? exceptionDetails.text);
      throw new Error(contextId === undefined ? thrown : thrown.split("\n")[0]!.replace(/^Error: /, ""));
    }
    return result;
  }
}
