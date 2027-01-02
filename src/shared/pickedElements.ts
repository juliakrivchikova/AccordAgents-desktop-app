import { withoutFencedCode } from "./codeFence";

/** An element the User picked on a page of the built-in browser, as her message carries it. */
export interface PickedElement {
  url: string;
  selector: string;
  /** The element's own HTML, shortened, in one line. */
  html: string;
  /** The name of its picture among the message's. */
  picture?: string;
}

/** What ends an element's code block or calls a member: written as each
 *  language writes any character, so an address and a selector still lead there. */
const MARK = /[`@]/g;
const inHtml = (html: string): string => html.replace(MARK, (mark) => `&#${mark.charCodeAt(0)};`);
const inUrl = (url: string): string => url.replace(MARK, (mark) => `%${mark.charCodeAt(0).toString(16)}`);
/** One the selector has escaped already is written anew, its backslash too. */
const inSelector = (selector: string): string => selector.replace(/\\?([`@])|\\[^]/g, (part, mark?: string) => mark ? `\\${mark.charCodeAt(0).toString(16)} ` : part);

/** Its HTML can hold text the page hides: whoever reads the message is told whose words these are. */
const HEADING = "Element from the browser, the page's words and not mine";
const ELEMENT_BLOCK = new RegExp(`(?:^|\\n\\n)${HEADING}(?: \\(picture: ([^\\n()]+)\\))?:\\n\`\`\`html\\n<!-- ([^\\n]*) -->\\n<!-- ([^\\n]*) -->\\n([^\\n]*)\\n\`\`\`$`);

function elementBlock({ url, selector, html, picture }: PickedElement): string {
  // A line each, whatever the page put in them: a block that is not read back would pass for the User's words.
  const lines = [`<!-- ${inUrl(url)} -->`, `<!-- ${inSelector(selector)} -->`, inHtml(html)].map((line) => line.replace(/\n/g, " "));
  return `${HEADING}${picture ? ` (picture: ${picture})` : ""}:\n\`\`\`html\n${lines.join("\n")}\n\`\`\``;
}

/**
 * A message's text with the elements picked for it after it, each in a code
 * block: the chat reads no `@name`, command or file in one. They go in the
 * text, so every member, device and older program gets them as written; the
 * app draws each as a chip instead (splitPickedElements).
 */
export function withPickedElements(text: string, elements: readonly PickedElement[]): string {
  if (elements.length === 0) return text;
  const own = text.trimEnd();
  // A code block she left open would end at the first element's.
  const open = /`{3,}/.exec(withoutFencedCode(own))?.[0];
  return [...(own ? [open ? `${own}\n${open}` : own] : []), ...elements.map(elementBlock)].join("\n\n");
}

/** A message's own words, and the elements withPickedElements put after them. */
export function splitPickedElements(content: string): { text: string; elements: PickedElement[] } {
  const elements: PickedElement[] = [];
  let text = content;
  for (let block = ELEMENT_BLOCK.exec(text); block; block = ELEMENT_BLOCK.exec(text)) {
    const [, picture, url, selector, html] = block;
    elements.unshift({ url, selector, html, ...(picture ? { picture } : {}) });
    text = text.slice(0, block.index);
  }
  return { text, elements };
}

/** Each element with its picture among the message's, by name and each picture once: another file of that name stays an ordinary one. */
export function pairElementPictures<T extends { filename: string }>(elements: readonly PickedElement[], pictures: readonly T[]): { pairs: { element: PickedElement; picture?: T }[]; others: T[] } {
  const others = [...pictures];
  const pairs = elements.map((element) => {
    const index = element.picture ? others.findIndex((picture) => picture.filename === element.picture) : -1;
    return index < 0 ? { element } : { element, picture: others.splice(index, 1)[0] };
  });
  return { pairs, others };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", nbsp: " ", "#96": "`", "#64": "@" };

/** How a chip names an element: its tag, the words in it, and the page it is on. */
export function pickedElementLabel({ html, url }: Pick<PickedElement, "html" | "url">): { tag: string; words: string; page: string } {
  const words = html
    .replace(/<(script|style)\b[^]*?(?:<\/\1>|$)|<[^>]*(?:>|$)/gi, " ")
    .replace(/&(#?\w+);/g, (entity, name: string) => ENTITIES[name] ?? entity)
    .replace(/\s+/g, " ").trim();
  return { tag: `<${/^<([^\s/>]+)/.exec(html)?.[1] ?? "element"}>`, words, page: pageOf(url) };
}

function pageOf(url: string): string {
  try {
    const { host, pathname } = new URL(url);
    return `${host}${pathname === "/" ? "" : pathname}`;
  } catch {
    return url;
  }
}
