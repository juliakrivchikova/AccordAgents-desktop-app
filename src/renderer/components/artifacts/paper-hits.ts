import { escapeRegExp } from "../chat/chat-composer-draft-utils";

/** What of an open paper is read: its text with the questions, comments and notes that stand in it. */
const READ = ".artifact-detail :is(.artifact-content-markdown, .artifact-diff-pre)";
/** What is pressed or typed into there, not read, and what is cut off (a long comparison). */
const CONTROLS = "button:not(.decision-card-made), textarea, input, select, .custom-answer-option, [aria-hidden='true'], [inert]";
/** Between two blocks: no words are found across it. */
const BREAK = "\0";

/** The text of a paper as it is drawn now, and the nodes it is in. */
export interface DrawnText {
  text: string;
  nodes: readonly { node: Text; at: number }[];
}

export const readPaper = (panel: Element | null): Element | undefined => panel?.querySelector(READ) ?? undefined;

export function drawnText(root: Element): DrawnText {
  const blocks = new Map<Element, Element>();
  const blockOf = (element: Element): Element => {
    const known = blocks.get(element);
    if (known) return known;
    const isInline = element !== root && element.parentElement && /^(inline|contents)/.test(getComputedStyle(element).display);
    const block = isInline ? blockOf(element.parentElement!) : element;
    blocks.set(element, block);
    return block;
  };
  // What a folded piece hides is found too: it opens for it.
  const isHidden = (element: Element): boolean => getComputedStyle(element).display === "none" && !element.parentElement?.hasAttribute("data-folded");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
    node instanceof Element && (node.matches(CONTROLS) || isHidden(node)) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
  const nodes: { node: Text; at: number }[] = [];
  let text = "";
  let block: Element | undefined;
  while (walker.nextNode()) {
    const { currentNode: node } = walker;
    if (!(node instanceof Text)) {
      if (node.nodeName === "BR") block = undefined;
      continue;
    }
    const own = blockOf(node.parentElement!);
    if (own !== block) text += BREAK;
    block = own;
    nodes.push({ node, at: text.length });
    text += node.data;
  }
  return { text, nodes };
}

/** Where the words of a search stand in a text, in any case; a space stands for any white space. */
export function hitsIn(text: string, query: string): { from: number; to: number }[] {
  if (!query.trim()) return [];
  const words = new RegExp(query.split(/\s+/).map(escapeRegExp).join("\\s+"), "giu");
  return [...text.matchAll(words)].map(({ index, 0: { length } }) => ({ from: index, to: index + length }));
}

/** The same places in what is drawn. `hits`: in order, apart. */
export function rangesOf({ nodes }: DrawnText, hits: readonly { from: number; to: number }[]): Range[] {
  let first = 0;
  return hits.map(({ from, to }) => {
    while (nodes[first + 1] && nodes[first + 1]!.at <= from) first += 1;
    let last = first;
    while (nodes[last]!.at + nodes[last]!.node.length < to) last += 1;
    const range = document.createRange();
    range.setStart(nodes[first]!.node, from - nodes[first]!.at);
    range.setEnd(nodes[last]!.node, to - nodes[last]!.at);
    return range;
  });
}
