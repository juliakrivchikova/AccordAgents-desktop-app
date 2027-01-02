/** The approved text, folded to a line, that a node of an open paper stands in (PieceFrame). Its words stay in the page, unseen. */
export const foldedPieceOf = (node: Node): HTMLElement | undefined =>
  (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>("[data-folded]") ?? undefined;

export interface OpenedPiece {
  /** Whether a node is in it, or between its frames: a question breaks the frame of an open piece in two. */
  holds: (node: Node) => boolean;
  fold: () => void;
}

/** Opens the folded piece a node stands in, as a press on its line does; undefined where nothing is folded. */
export function openPieceOf(node: Node): OpenedPiece | undefined {
  const piece = foldedPieceOf(node);
  const text = piece?.closest(".artifact-text");
  if (!piece || !text) return undefined;
  const frames = (): HTMLElement[] => [...text.querySelectorAll<HTMLElement>(`:is(.locked-box, .comparison-cell)[data-mark="${CSS.escape(piece.dataset.mark!)}"]`)];
  const press = (button: string): void => frames()[0]?.querySelector<HTMLButtonElement>(button)?.click();
  press(".folded-piece");
  return {
    holds: (other) => {
      const [first, last] = [frames()[0], frames().at(-1)];
      if (!first || !last) return false;
      const all = document.createRange();
      all.setStartBefore(first);
      all.setEndAfter(last);
      return all.intersectsNode(other);
    },
    fold: () => press(".is-collapse > button")
  };
}
