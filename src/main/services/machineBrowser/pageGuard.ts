import type { PageMenu, PagePicker } from "../../../shared/pageView";
import type { ChromeEvent } from "./chrome";
import type { ChromePage } from "./chromePages";

/** The world of a page the guard looks from: the page sees nothing of it. */
const WORLD = "accordagents-guard";
const BINDING = "accordagentsTold";
const ONLY_FRAMES = [{ type: "iframe" }, { exclude: true }];

/** What a frame says. */
export type GuardTold =
  /** `at`: where the mouse was pressed last, in the frame's own pixels. */
  | { type: "picker"; at?: { x: number; y: number }; picker: Omit<PagePicker, "id">; pick(value: string): Promise<void> }
  /** `image`: where the page has it. */
  | { type: "menu"; menu: Omit<PageMenu, "image"> & { image?: string } }
  | { type: "cursor"; cursor: string }
  /** The page wants a file. */
  | { type: "files"; multiple: boolean; folder: boolean; accept?: string; give(paths: string[]): Promise<void> };

/** Runs in every frame. A list, a calendar and a palette would open in a
 *  window of the machine nobody sees, as would the menu of a right click:
 *  they are told instead, and the User's own computer shows them. */
const GUARD = `(() => {
  if (globalThis.accordagentsPick) return;
  const tell = (told) => globalThis.${BINDING}?.(JSON.stringify(told));
  const DATES = /^(date|datetime-local|month|week|time)$/;
  let picked;
  globalThis.accordagentsPick = (value) => {
    if (!picked?.isConnected) return;
    if (picked.localName === "select") {
      if (picked.selectedIndex === Number(value)) return;
      picked.selectedIndex = Number(value);
    } else {
      if (picked.value === value) return;
      picked.value = value;
    }
    picked.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    picked.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const fieldOf = (event) => {
    const field = event.composedPath()[0]?.closest?.("select, input");
    if (!field || field.matches(":disabled")) return undefined;
    // A list a page draws itself is in its picture.
    if (field.localName === "select") return field.multiple || field.size > 1 || getComputedStyle(field).appearance === "base-select" ? undefined : field;
    return !field.readOnly && DATES.test(field.type) || field.type === "color" ? field : undefined;
  };
  let at;
  const show = (field) => {
    picked = field;
    const { x, y, width, height } = field.getBoundingClientRect();
    const style = getComputedStyle(field);
    const about = field.localName === "select" ? {
      kind: "select",
      options: [...field.options].map((option) => ({
        text: option.label, group: option.parentElement?.localName === "optgroup" ? option.parentElement.label : undefined,
        disabled: option.matches(":disabled") || undefined, selected: option.selected || undefined
      }))
    } : { kind: field.type, min: field.min || undefined, max: field.max || undefined, step: field.step || undefined };
    tell({ type: "picker", at, picker: { ...about, place: { x, y, width, height }, value: field.value, fontSize: parseFloat(style.fontSize), rtl: style.direction === "rtl" } });
  };
  /** Its icon opens the calendar; the rest of the field is typed in. */
  const onIcon = (field, { clientX }) => {
    const { left, right } = field.getBoundingClientRect();
    const style = getComputedStyle(field);
    const icon = parseFloat(style.fontSize) * 2;
    return style.direction === "rtl" ? clientX < left + parseFloat(style.paddingLeft) + icon : clientX > right - parseFloat(style.paddingRight) - icon;
  };
  const point = ({ clientX, clientY }) => ({ x: clientX, y: clientY });
  addEventListener("mousedown", (event) => {
    at = point(event);
    if (event.button !== 0 || event.ctrlKey) return;
    const field = fieldOf(event);
    if (field?.localName !== "select") return;
    event.preventDefault();
    field.focus({ preventScroll: true });
    show(field);
  }, true);
  addEventListener("click", (event) => {
    const field = event.isTrusted && fieldOf(event);
    if (!field || field.localName === "select" || field.type !== "color" && !onIcon(field, event)) return;
    event.preventDefault();
    show(field);
  }, true);
  addEventListener("keydown", (event) => {
    const opens = event.key === "F4" || event.altKey && /^Arrow(Down|Up)$/.test(event.key);
    const field = (opens || event.key === " " || event.key === "Enter") && fieldOf(event);
    if (!field || !opens && DATES.test(field.type)) return;
    event.preventDefault();
    show(field);
  }, true);
  // After the page's own: its menu is its own.
  addEventListener("contextmenu", (event) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    const target = event.composedPath()[0];
    const image = target?.closest?.("img");
    const field = target?.closest?.("input, textarea");
    tell({ type: "menu", menu: {
      ...point(event), link: target?.closest?.("a[href], area[href]")?.href, image: image?.currentSrc || undefined,
      editable: Boolean(target?.isContentEditable || field && !field.readOnly && !field.disabled && field.matches("textarea, input:not([type]), input:is([type=text], [type=search], [type=url], [type=email], [type=tel], [type=number], [type=password])")),
      selection: getSelection()?.toString().trim() !== ""
    } });
  });
  const overText = ({ clientX, clientY }) => {
    const node = document.caretPositionFromPoint?.(clientX, clientY)?.offsetNode;
    if (node?.nodeType !== 3) return false;
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()].some(({ left, right, top, bottom }) => clientX >= left && clientX <= right && clientY >= top && clientY <= bottom);
  };
  let cursor;
  let looking = false;
  addEventListener("mousemove", (event) => {
    if (looking) return;
    looking = true;
    const [target] = event.composedPath();
    requestAnimationFrame(() => {
      looking = false;
      if (target?.nodeType !== 1 || target.localName === "iframe") return;
      const style = getComputedStyle(target);
      const own = style.cursor.split(",").pop().trim();
      const now = own !== "auto" ? own : style.userSelect !== "none" && overText(event) ? "text" : "default";
      if (now === cursor) return;
      cursor = now;
      tell({ type: "cursor", cursor });
    });
  }, { capture: true, passive: true });
  // The pointer comes back from another frame: its cursor is told anew.
  document.addEventListener("mouseleave", () => { cursor = undefined; });
})()`;

interface FrameTree {
  frame: PageFrame;
  childFrames?: FrameTree[];
}

/** A frame as Chrome tells of it. */
export interface PageFrame {
  id: string;
  url: string;
  /** The address of an error page. */
  unreachableUrl?: string;
}

/** The page's own first. */
export function framesOf({ frame, childFrames = [] }: FrameTree): PageFrame[] {
  return [frame, ...childFrames.flatMap(framesOf)];
}

type Send = (method: string, params?: Record<string, unknown>) => Promise<any>;

/** What the keyboard is in, of a frame's own; another frame may have it in turn. */
const FOCUSED = `(() => {
  let field = document.activeElement;
  while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
  return field ?? document.documentElement;
})()`;
const FILE_FIELD = `Object.assign(document.createElement("input"), { type: "file", multiple: true })`;
/** Whether the page left the rest to the browser, and she is still there. */
const PASTE = `function (files, text) {
  const clipboardData = new DataTransfer();
  for (const file of files.files) clipboardData.items.add(file);
  if (text) clipboardData.setData("text/plain", text);
  return this.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true, composed: true })) && this.getRootNode().activeElement === this;
}`;

/** The guard of a page and of every frame in it. */
export class PageGuard {
  /** The frames with a session of their own, by it. */
  private readonly frames = new Map<string, { frameId: string; send: Send }>();

  constructor(private readonly page: ChromePage, private readonly told: (told: GuardTold) => void) {}

  async setUp(): Promise<void> {
    const send: Send = (method, params) => this.page.send(method, params);
    await this.guard(send);
    await this.listenToAll(send).catch(() => undefined);
  }

  /** An event of the page's session. */
  take(event: ChromeEvent): void {
    this.hear(event, (method, params) => this.page.send(method, params));
  }

  /** Pastes files of this machine where the keyboard is now. Chrome's clipboard
   *  takes none from outside: the page is told of them as of any other paste. */
  async pasteHere(): Promise<(files: string[], text?: string) => Promise<void>> {
    let send: Send = (method, params) => this.page.send(method, params);
    for (let frameId = this.page.id; ;) {
      const { executionContextId: contextId } = await send("Page.createIsolatedWorld", { frameId, worldName: WORLD });
      const there = send;
      const evaluate = async (expression: string): Promise<string> => (await there("Runtime.evaluate", { expression, contextId })).result.objectId;
      const focused = await evaluate(FOCUSED);
      const inner: string | undefined = (await there("DOM.describeNode", { objectId: focused })).node.frameId;
      if (inner && inner !== frameId) {
        frameId = inner;
        send = [...this.frames.values()].find((frame) => frame.frameId === inner)?.send ?? send;
        continue;
      }
      return async (files, text) => {
        const field = await evaluate(FILE_FIELD);
        await there("DOM.setFileInputFiles", { files, objectId: field });
        const { result } = await there("Runtime.callFunctionOn", { functionDeclaration: PASTE, objectId: focused, arguments: [{ objectId: field }, { value: text }], returnByValue: true, userGesture: true });
        if (result.value && text) await this.page.send("Input.insertText", { text });
      };
    }
  }

  private guard(send: Send): Promise<unknown> {
    return Promise.all([
      send("Page.enable"),
      // No window of the machine's own can open.
      send("Page.setInterceptFileChooserDialog", { enabled: true }),
      // A page that asks for a passkey or a security key: there is none here, and nothing asks for one.
      send("WebAuthn.enable"),
      send("Page.addScriptToEvaluateOnNewDocument", { source: GUARD, worldName: WORLD, runImmediately: true }),
      send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: ONLY_FRAMES })
    ]);
  }

  /** Its guard is given a way to tell: in its own world, so the page has none.
   *  `anew`: what listened in the frame is gone. */
  private async listenTo(frameId: string, send: Send, anew = false): Promise<void> {
    const { executionContextId } = await send("Page.createIsolatedWorld", { frameId, worldName: WORLD });
    await send("Runtime.addBinding", { name: BINDING, executionContextId });
    if (anew) await send("Runtime.evaluate", { expression: `delete globalThis.accordagentsPick; ${GUARD}`, contextId: executionContextId });
  }

  /** The frames that were there before anything was heard of them. */
  private async listenToAll(send: Send): Promise<void> {
    const { frameTree } = await send("Page.getFrameTree");
    await Promise.all(framesOf(frameTree).map(({ id }) => this.listenTo(id, send)));
  }

  private hear({ method, params }: ChromeEvent, send: Send): void {
    if (method === "Target.attachedToTarget") {
      // A frame of another site.
      const frame: Send = this.page.frame(params.sessionId, (event) => this.hear(event, frame));
      this.frames.set(params.sessionId, { frameId: params.targetInfo.targetId, send: frame });
      void this.guard(frame).catch(() => undefined).then(() => frame("Runtime.runIfWaitingForDebugger")).then(() => this.listenToAll(frame)).catch(() => undefined);
    } else if (method === "Target.detachedFromTarget") {
      this.frames.delete(params.sessionId);
    } else if (method === "Page.frameNavigated" || method === "Page.frameAttached") {
      void this.listenTo(params.frameId ?? params.frame.id, send).catch(() => undefined);
    } else if (method === "Page.documentOpened") {
      // A script writes the document itself (document.write).
      void this.listenTo(params.frame.id, send, true).catch(() => undefined);
    } else if (method === "Runtime.bindingCalled" && params.name === BINDING) {
      this.told({
        ...JSON.parse(params.payload) as GuardTold,
        pick: async (value: string) => {
          await send("Runtime.evaluate", { expression: `accordagentsPick(${JSON.stringify(value)})`, contextId: params.executionContextId, userGesture: true });
        }
      } as GuardTold);
    } else if (method === "Page.fileChooserOpened" && params.backendNodeId !== undefined) {
      const { backendNodeId } = params;
      void send("DOM.describeNode", { backendNodeId }).then(({ node: { attributes = [] } }) => {
        const valueOf = (name: string): string | undefined => attributes.find((_: string, at: number) => at % 2 === 1 && attributes[at - 1] === name);
        this.told({
          type: "files", multiple: params.mode === "selectMultiple", folder: valueOf("webkitdirectory") !== undefined, accept: valueOf("accept"),
          give: async (files) => { if (files.length) await send("DOM.setFileInputFiles", { files, backendNodeId }); }
        });
      }).catch(() => undefined);
    }
  }
}
