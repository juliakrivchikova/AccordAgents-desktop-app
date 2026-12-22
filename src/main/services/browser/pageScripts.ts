/** An element's place in the top page, through the frames around it, and that page's view. */
const BOX_OF = String.raw`const boxOf = (element) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  const box = { x: left, y: top, width, height, view: element.ownerDocument.defaultView };
  for (let frame = box.view.frameElement; frame; frame = box.view.frameElement) {
    const outer = frame.getBoundingClientRect();
    box.x += outer.left + frame.clientLeft;
    box.y += outer.top + frame.clientTop;
    box.view = frame.ownerDocument.defaultView;
  }
  return box;
};`;

/**
 * What the browser tools run inside a page, in a world of its own (the page
 * neither sees it nor can change it). Kept as text: the main process has no
 * DOM types, and the bundler must not touch what the page runs.
 *
 * An element a member is told about gets a ref (`ref_3_12`: the tab's third
 * page, its 12th element), kept until the page goes: the member clicks and
 * fills by it.
 */
const PAGE_LIBRARY = String.raw`
const refs = globalThis.__refs ??= { byId: new Map(), ids: new WeakMap(), next: 1 };
const refOf = (element) => {
  let id = refs.ids.get(element);
  if (!id) {
    id = "ref_" + pageNumber + "_" + refs.next++;
    refs.ids.set(element, id);
    refs.byId.set(id, new WeakRef(element));
  }
  return id;
};
const elementOf = (ref) => {
  const element = refs.byId.get(ref)?.deref();
  if (!element?.isConnected) throw new Error("No element " + ref + " on this page any more. Read the page again.");
  return element;
};
const oneLine = (text, max = 200) => {
  const line = String(text ?? "").replace(/\s+/g, " ").trim();
  return line.length > max ? line.slice(0, max) + "…" : line;
};
const ROLES = {
  A: "link", BUTTON: "button", SELECT: "combobox", TEXTAREA: "textbox", IMG: "image", NAV: "navigation", MAIN: "main", HEADER: "banner",
  FOOTER: "contentinfo", ASIDE: "complementary", FORM: "form", UL: "list", OL: "list", LI: "listitem", TABLE: "table", TR: "row", TD: "cell",
  TH: "columnheader", DIALOG: "dialog", LABEL: "label", SUMMARY: "button", OPTION: "option", IFRAME: "frame", VIDEO: "video", AUDIO: "audio",
  H1: "heading", H2: "heading", H3: "heading", H4: "heading", H5: "heading", H6: "heading", P: "paragraph", SECTION: "region", ARTICLE: "article"
};
const INPUT_ROLES = { button: "button", submit: "button", reset: "button", image: "button", checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton", search: "searchbox", file: "file" };
const roleOf = (element) => element.getAttribute("role")
  || (element.tagName === "INPUT" ? INPUT_ROLES[element.type] || "textbox" : ROLES[element.tagName]) || "";
const INTERACTIVE = new Set(["link", "button", "combobox", "textbox", "checkbox", "radio", "slider", "spinbutton", "searchbox", "file", "switch", "tab", "menuitem", "option"]);
const isInteractive = (element) => INTERACTIVE.has(roleOf(element)) || element.isContentEditable && !element.parentElement?.isContentEditable
  || element.hasAttribute("onclick") || element.tabIndex >= 0 && element.hasAttribute("tabindex");
const isShown = (element) => element.checkVisibility ? element.checkVisibility({ visibilityProperty: true, opacityProperty: false }) : element.getClientRects().length > 0;
/** The words of a label, without those of the field inside it, as many as a name shows. */
const wordsOf = (node, room = { left: 400 }) => {
  if (node.nodeType === Node.TEXT_NODE) {
    room.left -= node.textContent.trim().length;
    return node.textContent;
  }
  let words = "";
  if (/^(SELECT|TEXTAREA|SCRIPT|STYLE)$/.test(node.tagName)) return words;
  for (let child = node.firstChild; child && room.left > 0; child = child.nextSibling) words += wordsOf(child, room);
  return words;
};
/** The top of the page: a drawing or a feed has no body, nor has a page that only begins. */
const pageTop = () => document.body ?? document.documentElement;
const pageText = (element) => element.innerText ?? element.textContent ?? "";
const nameOf = (element) => {
  const labelled = element.getAttribute("aria-labelledby")?.split(/\s+/).map((id) => element.ownerDocument.getElementById(id)?.textContent).filter(Boolean).join(" ");
  const field = /^(INPUT|SELECT|TEXTAREA)$/.test(element.tagName);
  return oneLine(element.getAttribute("aria-label") || labelled || element.getAttribute("alt")
    || (field ? [...(element.labels ?? [])].map((label) => wordsOf(label)).join(" ") || element.placeholder || element.title || element.name : "")
    || (!field && isInteractive(element) || /^(H[1-6]|LABEL|TH|OPTION)$/.test(element.tagName) ? wordsOf(element) : "") || element.title);
};
const stateOf = (element) => {
  const state = [];
  if (/^H[1-6]$/.test(element.tagName)) state.push("level=" + element.tagName[1]);
  if (element.tagName === "A" && element.href) state.push("href=" + oneLine(element.getAttribute("href"), 120));
  if (element.type === "password") state.push(element.value ? "filled" : "empty");
  else if (element.type === "checkbox" || element.type === "radio") state.push(element.checked ? "checked" : "unchecked");
  else if (/^(INPUT|TEXTAREA)$/.test(element.tagName) && element.value) state.push("value=" + JSON.stringify(oneLine(element.value)));
  else if (element.tagName === "SELECT") state.push("value=" + JSON.stringify(oneLine(element.selectedOptions[0]?.textContent)));
  if (element.disabled || element.getAttribute("aria-disabled") === "true") state.push("disabled");
  for (const name of ["expanded", "selected", "pressed", "current"]) {
    const value = element.getAttribute("aria-" + name);
    if (value && value !== "false") state.push(name + (value === "true" ? "" : "=" + value));
  }
  return state;
};
const lineOf = (element) => {
  const name = nameOf(element);
  return [roleOf(element) || element.tagName.toLowerCase(), name && JSON.stringify(name), "[" + refOf(element) + "]", ...stateOf(element)].filter(Boolean).join(" ");
};
const childrenOf = (element) => {
  if (element.tagName === "IFRAME") {
    try { return element.contentDocument?.body ? [element.contentDocument.body] : []; } catch { return []; }
  }
  const root = element.shadowRoot ?? element;
  return element.tagName === "SLOT" && element.assignedNodes().length ? [...element.assignedNodes()] : [...root.childNodes];
};
const SKIPPED = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "svg", "SVG"]);
const walk = (node, visit, depth = 0) => {
  if (node.nodeType === Node.TEXT_NODE) { visit.text?.(node, depth); return; }
  if (node.nodeType !== Node.ELEMENT_NODE || SKIPPED.has(node.tagName) || !isShown(node) && getComputedStyle(node).display !== "contents") return;
  const inner = visit.element(node, depth);
  if (inner === false) return;
  for (const child of childrenOf(node)) walk(child, visit, inner ?? depth);
};
${BOX_OF}
`;

const SCRIPTS = {
  /** The page as a tree of roles, names and refs. */
  tree: String.raw`({ interactiveOnly, ref }) => {
    const lines = [];
    walk(ref ? elementOf(ref) : pageTop(), {
      element: (element, depth) => {
        const interactive = isInteractive(element);
        const shown = interactive || !interactiveOnly && (roleOf(element) || element.hasAttribute("aria-label"));
        if (shown) lines.push("  ".repeat(depth) + "- " + lineOf(element));
        // Its text is its name already.
        if (interactive && !element.querySelector("a,button,input,select,textarea,[role],[tabindex]")) return false;
        if (/^(H[1-6]|LABEL)$/.test(element.tagName) && element.children.length === 0) return false;
        return shown && !interactiveOnly ? depth + 1 : depth;
      },
      text: (node, depth) => {
        const text = oneLine(node.textContent, 500);
        if (text && !interactiveOnly) lines.push("  ".repeat(depth) + "- text: " + text);
      }
    });
    return lines.join("\n");
  }`,
  /** Elements whose line in the tree has the words. */
  find: String.raw`({ query, limit }) => {
    const wanted = query.toLowerCase();
    const lines = [];
    let total = 0;
    walk(pageTop(), {
      element: (element) => {
        const own = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join(" ");
        const line = (roleOf(element) + " " + nameOf(element) + " " + own + " " + (element.placeholder ?? "")).toLowerCase();
        if (!isInteractive(element) && !oneLine(own) || !line.includes(wanted)) return;
        total += 1;
        if (total <= limit) lines.push("- " + lineOf(element) + (isInteractive(element) ? "" : " text: " + oneLine(own)));
      }
    });
    return { lines, total };
  }`,
  text: String.raw`() => pageText(document.querySelector("article, main, [role=main]") ?? pageTop()).replace(/\n{3,}/g, "\n\n").trim()`,
  hasText: String.raw`({ text }) => pageText(pageTop()).toLowerCase().includes(text.toLowerCase())`,
  /** Where to click an element, once it is scrolled into view. */
  locate: String.raw`({ ref }) => {
    const element = elementOf(ref);
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const box = boxOf(element);
    if (!box.width || !box.height) throw new Error("Element " + ref + " has no size on the page, so it cannot be clicked.");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }`,
  fill: String.raw`({ ref, value }) => {
    const element = elementOf(ref);
    const refuse = (why) => { throw new Error("Element " + ref + " was not filled in: " + why + "."); };
    if (element.matches(":disabled") || element.getAttribute("aria-disabled") === "true") refuse("it is disabled");
    if (element.readOnly) refuse("it is read-only");
    element.scrollIntoView({ block: "center", behavior: "instant" });
    element.focus();
    const changed = () => { for (const type of ["input", "change"]) element.dispatchEvent(new Event(type, { bubbles: true })); };
    if (element.tagName === "SELECT") {
      const wanted = String(value);
      const option = [...element.options].find((item) => item.value === wanted || oneLine(item.textContent) === wanted);
      if (!option) throw new Error("No option " + JSON.stringify(wanted) + ". It has: " + [...element.options].map((item) => oneLine(item.textContent)).join(", "));
      element.value = option.value;
      changed();
    } else if (element.type === "checkbox" || element.type === "radio") {
      const wanted = value === true || value === "true";
      if (element.checked !== wanted) element.click();
      if (element.checked !== wanted) refuse("it stayed " + (wanted ? "unchecked" : "checked"));
    } else if (element.isContentEditable) {
      element.ownerDocument.getSelection().selectAllChildren(element);
      if (String(value)) element.ownerDocument.execCommand("insertText", false, String(value));
      else element.ownerDocument.execCommand("delete");
    } else if ("value" in element) {
      // The setter of the element itself, so a framework that watches it (React) sees the change.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set.call(element, String(value));
      if (String(value) && !element.value) refuse("a field of type " + element.type + " does not take " + JSON.stringify(value));
      changed();
    } else {
      throw new Error("Element " + ref + " cannot be filled in.");
    }
    return lineOf(element);
  }`,
  size: String.raw`() => ({ width: innerWidth, height: innerHeight, scrollX, scrollY })`,
  /** Marks the element for the CDP call that needs a handle on it. */
  handle: String.raw`({ ref }) => elementOf(ref)`
} as const;

export type PageScript = keyof typeof SCRIPTS;

/** `pageNumber`: which of its tab's pages it runs in, for the refs it gives out. */
export function pageScript(name: PageScript, pageNumber: number, input: Record<string, unknown> = {}): string {
  return `(() => {const pageNumber = ${pageNumber};${PAGE_LIBRARY}\nreturn (${SCRIPTS[name]})(${JSON.stringify(input)});})()`;
}

/** Run on an element the User picked: a short selector that finds it, and its HTML. */
export const DESCRIBE_PICKED_ELEMENT = String.raw`function () {
  const escape = (value) => CSS.escape(value);
  const unique = (selector) => this.ownerDocument.querySelectorAll(selector).length === 1;
  const parts = [];
  for (let element = this; element && element.nodeType === 1; element = element.parentElement) {
    const tag = element.tagName.toLowerCase();
    if (element.id && unique("#" + escape(element.id))) { parts.unshift("#" + escape(element.id)); break; }
    const twins = element.parentElement ? [...element.parentElement.children].filter((item) => item.tagName === element.tagName) : [];
    const test = element.getAttribute("data-testid");
    parts.unshift(test ? tag + "[data-testid=" + JSON.stringify(test) + "]" : tag + (twins.length > 1 ? ":nth-of-type(" + (twins.indexOf(element) + 1) + ")" : ""));
    if (unique(parts.join(" > "))) break;
  }
  const html = this.outerHTML.replace(/\s+/g, " ");
  ${BOX_OF}
  const { x, y, width, height, view } = boxOf(this);
  return {
    selector: parts.join(" > "),
    html: html.length > 1500 ? html.slice(0, 1500) + "…" : html,
    box: { x: x + view.scrollX, y: y + view.scrollY, width, height }
  };
}`;
