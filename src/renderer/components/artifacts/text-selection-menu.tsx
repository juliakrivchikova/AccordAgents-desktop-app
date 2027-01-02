import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { selectedText, type SelectedText } from "@/components/content/markdown-notes";
import { t, useLocale } from "../../lib/i18n";

/** A selected piece of a document's text, and where it is drawn in `area`. */
export interface TextSelection extends SelectedText {
  /** Its first line's left edge and top, its last line's bottom. */
  left: number;
  top: number;
  bottom: number;
  /** Of the earlier text that stands beside it. */
  isBefore?: boolean;
}

const GAP = 6;

/** Where the names have no room the icons stay, with what each does on hover. */
export function fitNames(menu: HTMLElement, room: number): void {
  menu.removeAttribute("data-compact");
  menu.toggleAttribute("data-compact", menu.offsetWidth > room);
}

/** What the User has selected of `text`, drawn in `area`, from the moment the
 *  pointer lets go until the selection is gone; nothing without a text. */
export function useTextSelection(area: RefObject<HTMLElement | null>, text: string | undefined): { selection?: TextSelection; clear: () => void } {
  const [selection, setSelection] = useState<TextSelection>();
  useEffect(() => {
    if (text === undefined) return undefined;
    let timer: number | undefined;
    const read = (): void => {
      const root = area.current;
      const native = window.getSelection();
      const { anchorNode } = native ?? {};
      const isBefore = (anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement)?.closest<HTMLElement>("[data-apart]")?.dataset.apart === "before";
      const piece = root ? selectedText(root, native, isBefore ? "before" : undefined) : undefined;
      if (!root || !native || !piece) return setSelection(undefined);
      const box = root.getBoundingClientRect();
      const lines = [...native.getRangeAt(0).getClientRects()].filter(({ width, height }) => width > 0 && height > 0);
      const [first, last] = [lines[0], lines[lines.length - 1]];
      if (first && last) setSelection({ ...piece, ...(isBefore ? { isBefore } : {}), left: first.left - box.left, top: first.top - box.top, bottom: last.bottom - box.top });
    };
    // A click on selected text drops the selection only after the pointer is up.
    const readSoon = (): void => { window.clearTimeout(timer); timer = window.setTimeout(read); };
    const onDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-text-menu]")) setSelection(undefined);
    };
    const onKey = (event: KeyboardEvent): void => { if (event.shiftKey || event.key === "Shift") readSoon(); };
    const onChange = (): void => { if (window.getSelection()?.isCollapsed !== false) setSelection(undefined); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("pointerup", readSoon);
    document.addEventListener("keyup", onKey);
    document.addEventListener("selectionchange", onChange);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointerup", readSoon);
      document.removeEventListener("keyup", onKey);
      document.removeEventListener("selectionchange", onChange);
      setSelection(undefined);
    };
  }, [area, text]);
  return { selection, clear: () => { window.getSelection()?.removeAllRanges(); setSelection(undefined); } };
}

/** What can be done with the selected text, over its first line; under its
 *  last one where the first is too close to the top of what is on screen. */
export const TextSelectionMenu = ({ selection, children }: { selection: TextSelection; children: ReactNode }): JSX.Element => {
  useLocale();
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; side: "top" | "bottom" }>();
  useLayoutEffect(() => {
    const { current } = menu;
    const area = current?.offsetParent;
    if (!current || !area) return;
    fitNames(current, area.clientWidth);
    const { offsetWidth, offsetHeight } = current;
    const scroller = current.closest(".artifact-detail, .virtual-timeline") ?? area;
    const over = selection.top - GAP - offsetHeight;
    const fits = area.getBoundingClientRect().top + over >= scroller.getBoundingClientRect().top;
    setPlace({ left: Math.max(0, Math.min(selection.left, area.clientWidth - offsetWidth - GAP)), top: fits ? over : selection.bottom + GAP, side: fits ? "top" : "bottom" });
  }, [selection]);
  return (
    <div
      ref={menu}
      className="text-selection-menu ui-motion-popup"
      role="toolbar"
      aria-label={t("Selected text")}
      data-text-menu=""
      data-side={place?.side}
      style={place ? { left: place.left, top: place.top } : { visibility: "hidden" }}
      // The text stays selected while a button is pressed.
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
    >
      {children}
    </div>
  );
};
