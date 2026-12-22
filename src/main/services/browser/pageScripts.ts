/**
 * What the browser tools run inside a page, in a world of its own (the page
 * neither sees it nor can change it). Kept as text: the main process has no
 * DOM types, and the bundler must not touch what the page runs.
 *
 * An element a member is told about gets a ref (`ref_12`), kept until the
 * page goes: the member clicks and fills by it.
 */
const PAGE_LIBRARY = String.raw`
const refs = globalThis.__refs ??= { byId: new Map(), ids: new WeakMap(), next: 1 };
const refOf = (element) => {
  let id = refs.ids.get(element);
  if (!id) {
    id = "ref_" + refs.next++;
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
/** The words of a label, without those of the field inside it. */
const wordsOf = (node) => node.nodeType === Node.TEXT_NODE ? node.textContent
  : /^(SELECT|TEXTAREA|SCRIPT|STYLE)$/.test(node.tagName) ? "" : [...node.childNodes].map(wordsOf).join("");
const nameOf = (element) => {
  const labelled = element.getAttribute("aria-labelledby")?.split(/\s+/).map((id) => element.ownerDocument.getElementById(id)?.textContent).filter(Boolean).join(" ");
  const field = /^(INPUT|SELECT|TEXTAREA)$/.test(element.tagName);
  return oneLine(element.getAttribute("aria-label") || labelled || element.getAttribute("alt")
    || (field ? [...(element.labels ?? [])].map(wordsOf).join(" ") || element.placeholder || element.title || element.name : "")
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
/** The element's place in the top page, through the frames around it. */
const boxOf = (element) => {
  const box = element.getBoundingClientRect();
  let { left, top } = box;
  for (let frame = element.ownerDocument.defaultView?.frameElement; frame; frame = frame.ownerDocument.defaultView?.frameElement) {
    const outer = frame.getBoundingClientRect();
    left += outer.left + frame.clientLeft;
    top += outer.top + frame.clientTop;
  }
  return { x: left, y: top, width: box.width, height: box.height };
};
`;

const SCRIPTS = {
  /** The page as a tree of roles, names and refs. */
  tree: String.raw`({ interactiveOnly, ref }) => {
    const lines = [];
    walk(ref ? elementOf(ref) : document.body, {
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
    const found = [];
    walk(document.body, {
      element: (element) => {
        const own = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join(" ");
        const line = (roleOf(element) + " " + nameOf(element) + " " + own + " " + (element.placeholder ?? "")).toLowerCase();
        if ((isInteractive(element) || oneLine(own)) && line.includes(wanted)) found.push("- " + lineOf(element) + (isInteractive(element) ? "" : " text: " + oneLine(own)));
      }
    });
    return { lines: found.slice(0, limit), total: found.length };
  }`,
  text: String.raw`() => (document.querySelector("article, main, [role=main]") ?? document.body).innerText.replace(/\n{3,}/g, "\n\n").trim()`,
  hasText: String.raw`({ text }) => document.body.innerText.toLowerCase().includes(text.toLowerCase())`,
  /** Where to click an element, once it is scrolled into view. */
  locate: String.raw`({ ref }) => {
    const element = elementOf(ref);
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const box = boxOf(element);
    if (!box.width || !box.height) throw new Error("Element " + ref + " has no size on the page, so it cannot be clicked.");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, line: lineOf(element) };
  }`,
  fill: String.raw`({ ref, value }) => {
    const element = elementOf(ref);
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
      if (element.checked !== (value === true || value === "true")) element.click();
    } else if (element.isContentEditable) {
      element.ownerDocument.getSelection().selectAllChildren(element);
      element.ownerDocument.execCommand("insertText", false, String(value));
    } else if ("value" in element) {
      // The setter of the element itself, so a framework that watches it (React) sees the change.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set.call(element, String(value));
      changed();
    } else {
      throw new Error("Element " + ref + " cannot be filled in.");
    }
    return lineOf(element);
  }`,
  size: String.raw`() => ({ width: innerWidth, height: innerHeight, title: document.title, url: location.href })`,
  /** Marks the element for the CDP call that needs a handle on it. */
  handle: String.raw`({ ref }) => elementOf(ref)`
} as const;

export type PageScript = keyof typeof SCRIPTS;

export function pageScript(name: PageScript, input: Record<string, unknown> = {}): string {
  return `(() => {${PAGE_LIBRARY}\nreturn (${SCRIPTS[name]})(${JSON.stringify(input)});})()`;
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
  const box = this.getBoundingClientRect();
  return {
    selector: parts.join(" > "),
    html: html.length > 1500 ? html.slice(0, 1500) + "…" : html,
    box: { x: box.x + scrollX, y: box.y + scrollY, width: box.width, height: box.height }
  };
}`;
