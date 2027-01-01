import type { PageMenu, PagePicker, PagePoint } from "../../../shared/pageView";
import type { ChromeEvent } from "./chrome";
import type { ChromePage } from "./chromePages";
import { pasteFiles } from "./pagePaste";

/** The world of a page the guard looks from: the page sees nothing of it. */
const WORLD = "accordagents-guard";
const BINDING = "accordagentsTold";
const ONLY_FRAMES = [{ type: "iframe" }, { exclude: true }];

/** What a frame says. */
export type GuardTold =
  /** `origin`: where the frame is in the page. */
  | { type: "picker"; origin: PagePoint; picker: Omit<PagePicker, "id">; pick(value: string): Promise<void> }
  | { type: "suggestions-over" }
  /** `image`: where the page has it. */
  | { type: "menu"; menu: Omit<PageMenu, "image"> & { image?: string } }
  | { type: "cursor"; cursor: string }
  /** The page wants a file. */
  | { type: "files"; multiple: boolean; folder: boolean; accept?: string; give(paths: string[]): Promise<void> };

/** As many as Electron shows (kMaxListSize in its electron_autofill_agent.cc). */
const SUGGESTIONS_MAX = 512;
const ASKED = "accordagents-show-picker";

/** Runs in every frame, among the page's own scripts: what a page opens itself
 *  would open unseen, and the guard shows it instead. The browser's own way
 *  goes on where it would refuse. */
const SHOW_PICKER = `(() => {
  const foreign = () => { try { return !top.location.href; } catch { return true; } };
  const opens = (field) => field.localName === "select" ? !field.multiple && field.size < 2 && getComputedStyle(field).appearance !== "base-select" : field.list || /^(date|datetime-local|month|week|time|color)$/.test(field.type);
  for (const { prototype } of [HTMLInputElement, HTMLSelectElement]) {
    prototype.showPicker = new Proxy(prototype.showPicker, {
      apply: (show, field, given) => field instanceof Element && field.isConnected && opens(field) && !field.disabled && !field.readOnly && navigator.userActivation.isActive && (field.type === "color" || !foreign())
        ? void field.dispatchEvent(new Event("${ASKED}", { composed: true }))
        : Reflect.apply(show, field, given)
    });
  }
})()`;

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
  const suggested = ({ value, label }) => ({ text: value, label: label === value ? undefined : label });
  const show = (field, suggestions) => {
    picked = field;
    // Suggestions that were open are over by it, with nothing to tell of them.
    if (!suggestions) {
      changed.disconnect();
      clearInterval(watch);
      watch = undefined;
    }
    const { x, y, width, height } = field.getBoundingClientRect();
    const style = getComputedStyle(field);
    const about = suggestions ?? (field.localName === "select" ? {
      kind: "select",
      options: [...field.options].map((option) => ({
        text: option.label, group: option.parentElement?.localName === "optgroup" ? option.parentElement.label : undefined,
        disabled: option.matches(":disabled") || undefined, selected: option.selected || undefined
      }))
    } : { kind: field.type, min: field.min || undefined, max: field.max || undefined, step: field.step || undefined, options: field.list ? [...field.list.options].map(suggested) : undefined });
    tell({ type: "picker", picker: { value: field.value, ...about, place: { x, y, width, height }, fontSize: parseFloat(style.fontSize), rtl: style.direction === "rtl" } });
  };
  /** Its icon opens the calendar; the rest of the field is typed in. */
  const onIcon = (field, { clientX }, size = 2) => {
    const { left, right } = field.getBoundingClientRect();
    const style = getComputedStyle(field);
    const icon = parseFloat(style.fontSize) * size;
    return style.direction === "rtl" ? clientX < left + parseFloat(style.paddingLeft) + icon : clientX > right - parseFloat(style.paddingRight) - icon;
  };
  // The suggestions of a text field (datalist), when and as Electron shows them.
  const textOf = (event) => {
    const field = event.composedPath()[0];
    return field?.localName === "input" && /^(text|search|url|tel|email|number)$/.test(field.type) && !field.readOnly && !field.matches(":disabled") ? field : undefined;
  };
  let asked;
  let watch;
  const unlist = () => {
    if (watch === undefined) return;
    clearInterval(watch);
    watch = undefined;
    tell({ type: "suggestions-over" });
  };
  // The page may fill the list, put another in its place, or give the field one only later.
  let listed;
  const changed = new MutationObserver((changes) => {
    if (asked.list !== listed || listed && changes.some(({ target }) => listed.contains(target))) suggest(asked, { typed: true });
  });
  // "typed": only for a text; "atEnd": only where it ends.
  const suggest = (field, { typed = false, atEnd = typed } = {}) => {
    asked = field;
    changed.disconnect();
    if (typed && !field.matches(":focus")) return unlist();
    listed = field.list;
    changed.observe(field, { attributeFilter: ["list"] });
    if (field.hasAttribute("list")) changed.observe(field.getRootNode(), { childList: true, subtree: true, attributeFilter: ["id"] });
    if (listed) changed.observe(listed, { childList: true, subtree: true, characterData: true, attributes: true });
    const { value, selectionStart: start, selectionEnd: end } = field;
    if (!field.list || typed && !value || atEnd && start !== null && (start !== end || end !== value.length)) return unlist();
    // The one she takes stands in place of them all, as in Electron.
    const part = field.type === "email" && field.multiple ? value.split(",").pop().trim() : value;
    // In a document of its own no script of the page's runs.
    const probe = document.implementation.createHTMLDocument("").importNode(field);
    const options = [];
    for (const option of field.list.options) {
      const { value, label } = option;
      if (options.length === ${SUGGESTIONS_MAX}) break;
      if (!value || option.matches(":disabled") || ![value, label].some((text) => text.toLowerCase().includes(part.toLowerCase()))) continue;
      probe.value = value;
      if (probe.value === value && probe.validity.valid) options.push(suggested({ value, label }));
    }
    if (!options.length) return unlist();
    // Nothing tells of a field that is removed. One a page shows them for may be without the keyboard.
    const focused = field.matches(":focus");
    clearInterval(watch);
    watch = setInterval(() => { if (!field.isConnected || field.matches(":focus") !== focused) unlist(); }, 200);
    show(field, { kind: "suggestions", value: part, options });
  };
  addEventListener("input", (event) => {
    const field = event.isTrusted && textOf(event);
    // The page may change its list first.
    if (field) setTimeout(() => suggest(field, { typed: true }));
  }, true);
  addEventListener("scroll", ({ target }) => { if (target === document) unlist(); }, true);
  addEventListener("${ASKED}", (event) => {
    event.stopImmediatePropagation();
    if (!navigator.userActivation.isActive) return;
    const field = textOf(event);
    if (field) suggest(field);
    else show(event.composedPath()[0]);
  }, true);
  const point = ({ clientX, clientY }) => ({ x: clientX, y: clientY });
  let hadFocus = false;
  addEventListener("mousedown", (event) => {
    hadFocus = event.composedPath()[0].matches?.(":focus") ?? false;
    if (event.button !== 0 || event.ctrlKey) return;
    const field = fieldOf(event);
    if (field?.localName !== "select") return;
    event.preventDefault();
    field.focus({ preventScroll: true });
    show(field);
  }, true);
  addEventListener("click", (event) => {
    const text = event.isTrusted && textOf(event);
    if (text && (hadFocus || onIcon(text, event, 1.5))) return suggest(text);
    // A page clicks its own palette open too.
    const field = (event.isTrusted || event.composedPath()[0].type === "color" && navigator.userActivation.isActive) && fieldOf(event);
    if (!field || field.localName === "select" || field.type !== "color" && !onIcon(field, event)) return;
    event.preventDefault();
    show(field);
  }, true);
  addEventListener("keydown", (event) => {
    const upOrDown = /^Arrow(Down|Up)$/.test(event.key);
    const text = event.isTrusted && upOrDown && textOf(event);
    if (text) return suggest(text, { atEnd: true });
    const opens = event.key === "F4" || event.altKey && upOrDown;
    const field = (opens || event.key === " " || event.key === "Enter") && fieldOf(event);
    if (!field || !opens && DATES.test(field.type)) return;
    event.preventDefault();
    show(field);
  }, true);
  let pasting;
  const DRAGS = ["dragenter", "dragover", "dragleave", "drop"];
  /** The outermost of the frames around this one that are of the same site. */
  const around = () => {
    let there = window;
    try { while (there.parent !== there && there.parent.document) there = there.parent; } catch { /* Another site's. */ }
    return there;
  };
  /** A place of it that no other frame covers, from its root element's corner. */
  const openPlaceOf = ({ document, innerWidth, innerHeight }) => {
    const { left, top } = document.documentElement.getBoundingClientRect();
    for (const across of [0.5, 0.1, 0.9]) for (const down of [0.5, 0.1, 0.9]) {
      const [x, y] = [across * innerWidth, down * innerHeight];
      if (document.elementFromPoint(x, y)?.matches(":not(iframe, frame, object, embed)")) return { x: x - left, y: y - top };
    }
  };
  /** Whether the page left the rest to the browser, and she is still there. */
  const paste = (field, clipboardData) => field.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true, composed: true })) && field.getRootNode().activeElement === field;
  globalThis.accordagentsPaste = {
    /** The files that come over the page next are a paste into this field: the page is told of nothing else. */
    next: (field) => {
      if (pasting && pasting.outer !== window) for (const type of DRAGS) pasting.outer.removeEventListener(type, takePasted, true);
      pasting = undefined;
      if (!field) return;
      const outer = around();
      if (outer !== window) for (const type of DRAGS) outer.addEventListener(type, takePasted, true);
      return pasting = { field, outer, openPlace: openPlaceOf(outer), came: false, ...Promise.withResolvers() };
    },
    files: (field, { files }, text) => {
      const data = new DataTransfer();
      for (const file of files) data.items.add(file);
      if (text) data.setData("text/plain", text);
      return paste(field, data);
    }
  };
  const takePasted = (event) => {
    if (!pasting) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    pasting.came = true;
    if (event.type === "drop") pasting.resolve(paste(pasting.field, event.dataTransfer));
  };
  for (const type of DRAGS) addEventListener(type, takePasted, true);
  // Files the page has no use for would open in a tab: a page in the app leaves them.
  const refuse = (event) => {
    const [target] = event.composedPath();
    if (event.defaultPrevented || !event.dataTransfer.types.includes("Files") || target.matches?.("input[type=file]:enabled")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "none";
  };
  // Last, whatever the page listens on.
  addEventListener("dragover", () => addEventListener("dragover", refuse, { once: true }), true);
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
  /** Without its `#…`. */
  url: string;
  urlFragment?: string;
  /** The address of an error page. */
  unreachableUrl?: string;
  loaderId?: string;
}

/** The page's own first. */
export function framesOf({ frame, childFrames = [] }: FrameTree): PageFrame[] {
  return [frame, ...childFrames.flatMap(framesOf)];
}

export type Send = (method: string, params?: Record<string, unknown>) => Promise<any>;

/** What the keyboard is in, of a frame's own; another frame may have it in turn. */
const FOCUSED = `(() => {
  let field = document.activeElement;
  while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
  return field ?? document.documentElement;
})()`;

/** The guard of a page and of every frame in it. */
export class PageGuard {
  /** The frames with a session of their own, by it. */
  private readonly frames = new Map<string, { frameId: string; send: Send; outer: Send }>();
  /** The document whose list was asked for last. */
  private list?: { contextId: number; send: Send };
  private readonly send: Send = (method, params) => this.page.send(method, params);

  constructor(private readonly page: ChromePage, private readonly told: (told: GuardTold) => void) {}

  async setUp(): Promise<void> {
    await this.guard(this.send);
    await this.listenToAll(this.send).catch(() => undefined);
  }

  /** An event of the page's session. */
  take(event: ChromeEvent): void {
    this.hear(event, this.send);
  }

  /** Pastes files of this machine where the keyboard is now. */
  async pasteHere(): Promise<(files: string[], text?: string) => Promise<void>> {
    let { send } = this;
    for (let frameId = this.page.id; ;) {
      const { executionContextId: contextId } = await send("Page.createIsolatedWorld", { frameId, worldName: WORLD });
      const there = send;
      const focused: string = (await there("Runtime.evaluate", { expression: FOCUSED, contextId })).result.objectId;
      const inner: string | undefined = (await there("DOM.describeNode", { objectId: focused })).node.frameId;
      if (inner && inner !== frameId) {
        frameId = inner;
        send = [...this.frames.values()].find((frame) => frame.frameId === inner)?.send ?? send;
        continue;
      }
      return async (files, text) => {
        if (await pasteFiles(there, focused, files, text) && text) await this.send("Input.insertText", { text });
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
      send("Page.addScriptToEvaluateOnNewDocument", { source: SHOW_PICKER, runImmediately: true }),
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

  /** Where a frame is in the page. */
  private async originOf(contextId: number, send: Send): Promise<PagePoint> {
    const { result: { objectId } } = await send("Runtime.evaluate", { expression: "document.documentElement", contextId });
    const origin = { x: 0, y: 0 };
    // Of all elements this one is told with the frame it is in.
    let { frameId } = (await send("DOM.describeNode", { objectId })).node;
    for (let there = send; frameId !== this.page.id;) {
      const frames = [...this.frames.values()];
      there = frames.find((frame) => frame.frameId === frameId)?.outer ?? there;
      const { backendNodeId } = await there("DOM.getFrameOwner", { frameId });
      const [x, y] = (await there("DOM.getBoxModel", { backendNodeId })).model.content;
      origin.x += x;
      origin.y += y;
      // Chrome counts from the frame that has the session.
      frameId = frames.find((frame) => frame.send === there)?.frameId ?? this.page.id;
    }
    return origin;
  }

  private endList(): void {
    this.list = undefined;
    this.told({ type: "suggestions-over" });
  }

  /** A document that is gone does not tell. */
  private checkList(): void {
    const { list } = this;
    list?.send("Runtime.evaluate", { expression: "0", contextId: list.contextId }).catch(() => { if (this.list === list) this.endList(); });
  }

  private hearGuard(told: GuardTold, contextId: number, send: Send): void {
    if (told.type === "suggestions-over") {
      // Another frame may have opened its own since.
      if (this.list?.contextId === contextId && this.list.send === send) this.endList();
      return;
    }
    if (told.type !== "picker") return this.told(told);
    const list = this.list = { contextId, send };
    const pick = async (value: string): Promise<void> => {
      await send("Runtime.evaluate", { expression: `accordagentsPick(${JSON.stringify(value)})`, contextId, userGesture: true });
    };
    this.originOf(contextId, send).then((origin) => { if (this.list === list) this.told({ ...told, origin, pick }); }, () => undefined);
  }

  private hear({ method, params }: ChromeEvent, send: Send): void {
    if (method === "Page.frameNavigated" && !params.frame.parentId) this.endList();
    else if (method === "Page.frameNavigated" || method === "Page.frameDetached" || method === "Target.detachedFromTarget") this.checkList();
    if (method === "Target.attachedToTarget") {
      // A frame of another site.
      const frame: Send = this.page.frame(params.sessionId, (event) => this.hear(event, frame));
      this.frames.set(params.sessionId, { frameId: params.targetInfo.targetId, send: frame, outer: send });
      void this.guard(frame).catch(() => undefined).then(() => frame("Runtime.runIfWaitingForDebugger")).then(() => this.listenToAll(frame)).catch(() => undefined);
    } else if (method === "Target.detachedFromTarget") {
      this.frames.delete(params.sessionId);
    } else if (method === "Page.frameNavigated" || method === "Page.frameAttached") {
      void this.listenTo(params.frameId ?? params.frame.id, send).catch(() => undefined);
    } else if (method === "Page.documentOpened") {
      // A script writes the document itself (document.write).
      void this.listenTo(params.frame.id, send, true).catch(() => undefined);
    } else if (method === "Runtime.bindingCalled" && params.name === BINDING) {
      this.hearGuard(JSON.parse(params.payload) as GuardTold, params.executionContextId, send);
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
