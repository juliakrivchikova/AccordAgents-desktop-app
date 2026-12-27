import { useEffect, useRef, type RefObject } from "react";

import { pressesLetter } from "../../../lib/pressed-letter";
import { isCardStep, type CardStep } from "./card-motion";

export interface BoardShortcuts {
  /** Closes the task open, or takes the words off. */
  onEscape: () => void;
  onNewTask: () => void;
  onSearch: () => void;
  onFilter: () => void;
  /** An arrow key, and the card it was pressed on. */
  onStep: (step: CardStep, from: string | undefined) => void;
}

const TYPED_IN = 'input:not([type="checkbox"], [type="radio"]), textarea, [contenteditable="true"]';

/** The board's own keys, while the focus is on the board and in nothing that
 *  takes keys itself: a field, a menu or a dialog (they are drawn outside the
 *  board), or the panel's tabs, which have the arrows. */
export function useBoardShortcuts(root: RefObject<HTMLElement>, shortcuts: BoardShortcuts): void {
  const latest = useRef(shortcuts);
  latest.current = shortcuts;
  useEffect(() => {
    // An open tooltip closes with Escape and marks the key as used: the board still answers it.
    let tooltipCloses = false;
    /** Where a key for the board was pressed. */
    const pressedAt = (event: KeyboardEvent): HTMLElement | undefined => {
      if ((event.defaultPrevented && !tooltipCloses) || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return undefined;
      const at = event.target instanceof HTMLElement ? event.target : document.body;
      // A dialog or a menu that lost its focus still has the keys.
      const taken = at === document.body ? document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]') : !root.current?.contains(at) || at.matches(TYPED_IN);
      return taken ? undefined : at;
    };
    // Before what has the focus: a closed select takes a letter as a value of its own.
    const pressLetter = (event: KeyboardEvent): void => {
      tooltipCloses = event.key === "Escape" && Boolean(document.querySelector('[data-slot="tooltip-content"]'));
      if (!pressedAt(event)) return;
      if (pressesLetter(event, "n")) latest.current.onNewTask();
      else if (pressesLetter(event, "f")) latest.current.onFilter();
      // The same key on a Russian keyboard types a full stop.
      else if (event.key === "/" || (event.code === "Slash" && event.key === ".")) latest.current.onSearch();
      else return;
      event.preventDefault();
    };
    const press = (event: KeyboardEvent): void => {
      const at = pressedAt(event);
      if (!at) return;
      if (event.key === "Escape") latest.current.onEscape();
      else if (isCardStep(event.key) && (at === document.body || at.closest("[data-board-steps]"))) latest.current.onStep(event.key, at.dataset.taskId);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", pressLetter, true);
    window.addEventListener("keydown", press);
    return () => {
      window.removeEventListener("keydown", pressLetter, true);
      window.removeEventListener("keydown", press);
    };
  }, [root]);
}
