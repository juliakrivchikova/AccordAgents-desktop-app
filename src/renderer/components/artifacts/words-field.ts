import type { WordsRun } from "../../../shared/types";
import type { Letter } from "../../../shared/writtenText";

/** The words being changed, as their field holds them: drawn by hand, as the browser edits them itself. */

export interface Caret { from: number; to: number }

const LINKS: Partial<Record<string, string>> = { externalLink: "message-link external-link", fileLink: "message-link file-link", messageLink: "message-link" };

/** One look of the text around: bold, emphasis, and code or a link that leads nowhere while its words change. */
function dressed(text: string, { marks = [], piece }: Letter): Node {
  let node: Node = document.createTextNode(text);
  const link = piece && LINKS[piece.node.type];
  for (const tag of [piece?.node.type === "code" ? "code" : link ? "span" : undefined, ...marks.map(({ stars }) => (stars === "**" ? "strong" : "em")).reverse()]) {
    if (!tag) continue;
    const around = document.createElement(tag);
    if (tag === "span") around.className = link!;
    around.append(node);
    node = around;
  }
  return node;
}

/** Draws the runs, each letter as the one it stands for; what is drawn that way already is left alone, with its caret. */
export function drawWords(field: HTMLElement, runs: readonly WordsRun[], letters: readonly Letter[]): void {
  const drawn = document.createElement("span");
  let [text, look] = ["", undefined as Letter | undefined];
  const flush = (): void => { if (text && look) drawn.append(dressed(text, look)); };
  for (const run of runs) {
    for (let index = 0; index < run.text.length; index += 1) {
      const next = letters[run.typed ? run.at : run.at + index] ?? letters[0]!;
      if (look && (look.marks !== next.marks || look.piece !== next.piece)) {
        flush();
        text = "";
      }
      text += run.text[index];
      look = next;
    }
  }
  flush();
  if (field.innerHTML !== drawn.innerHTML) field.replaceChildren(...drawn.childNodes);
}

/** Where the selection stands in the field, in letters. */
export function caretIn(field: HTMLElement): Caret | undefined {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !field.contains(selection.anchorNode) || !field.contains(selection.focusNode)) return undefined;
  const { startContainer, startOffset, endContainer, endOffset } = selection.getRangeAt(0);
  const lettersTo = (node: Node, offset: number): number => {
    const before = document.createRange();
    before.selectNodeContents(field);
    before.setEnd(node, offset);
    return before.toString().length;
  };
  return { from: lettersTo(startContainer, startOffset), to: lettersTo(endContainer, endOffset) };
}

export function putCaret(field: HTMLElement, { from, to }: Caret): void {
  const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
  const placeOf = (letters: number): [Node, number] => {
    walker.currentNode = field;
    let left = letters;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const { length } = node as Text;
      if (left <= length) return [node, left];
      left -= length;
    }
    return [field, field.childNodes.length];
  };
  window.getSelection()?.setBaseAndExtent(...placeOf(from), ...placeOf(to));
}

/** Pasted text: words alone, in one line. */
export const oneLine = (text: string): string => text.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ");
