import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { opensAsFolder } from "../../../shared/projectTree";
import type { TreeEntryRow, TreeRow } from "./project-tree-rows";
import { ProjectTreeRowView, TREE_ROW_HEIGHT, treeRowId } from "./project-tree-row";

/** Letters typed within this long jump together to a name (VS Code, WebStorm). */
const TYPE_AHEAD_MS = 600;

/** What a menu item does once its menu has closed, in place of the focus going back to the tree
 *  (Add to chat hands the keyboard to the composer). */
export type AfterMenuClose = (next: () => void) => void;

export interface ProjectTreeListProps {
  rows: TreeRow[];
  label: string;
  selected?: string;
  /** A click or Enter on an entry: a folder opens or closes, a file opens. */
  onActivate: (row: TreeEntryRow) => void;
  onToggle: (path: string) => void;
  onLoadMore: (dir: string) => void;
  onSelect: (path: string) => void;
  renderMenu: (row: TreeEntryRow, afterClose: AfterMenuClose) => ReactNode;
  /** Where the list is scrolled, kept with the tree: put back once `settled` when the list is shown again. */
  scrollTop?: React.MutableRefObject<number>;
  onScrolled?: () => void;
  settled?: boolean;
  /** A row to scroll to and make current once it is there. */
  reveal?: { path: string; seq: number };
  onRevealed?: (seq: number) => void;
  /** Keys typed with the tree focused that it does not use (Escape in the filter's list). */
  onKeyDownRest?: (event: KeyboardEvent<HTMLDivElement>) => void;
  focusRef?: React.MutableRefObject<(() => void) | undefined>;
}

function isFocusable(row: TreeRow | undefined): boolean {
  return Boolean(row && row.type !== "note");
}

/**
 * The project tree's rows as a virtual list: about forty row elements
 * whatever the tree's size. The tree itself holds the keyboard focus and
 * names the current row (aria-activedescendant), so a row scrolled out of
 * the list can still be the current one.
 */
export const ProjectTreeList = (props: ProjectTreeListProps): JSX.Element => {
  const { rows } = props;
  const treeId = useId().replace(/:/g, "");
  const scrollRef = useRef<HTMLDivElement>(null);
  const [activeKey, setActiveKey] = useState<string>();
  const [menuRow, setMenuRow] = useState<TreeEntryRow>();
  const typed = useRef({ text: "", at: 0 });
  const restored = useRef(false);
  const revealed = useRef(0);
  const afterMenu = useRef<() => void>();

  // A new key function would make the virtualizer measure every row again on each render.
  const getItemKey = useCallback((index: number) => rows[index]?.key ?? index, [rows]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => TREE_ROW_HEIGHT,
    overscan: 10,
    getItemKey
  });

  let activeIndex = activeKey === undefined ? -1 : rows.findIndex((row) => row.key === activeKey);
  if (activeIndex < 0 && props.selected) activeIndex = rows.findIndex((row) => row.key === props.selected);

  useLayoutEffect(() => {
    if (restored.current || !props.settled) return;
    restored.current = true;
    const top = props.scrollTop?.current ?? 0;
    if (scrollRef.current && top) scrollRef.current.scrollTop = top;
  }, [props.settled, props.scrollTop]);

  useEffect(() => {
    const reveal = props.reveal;
    if (!reveal || revealed.current === reveal.seq) return;
    const index = rows.findIndex((row) => row.key === reveal.path);
    if (index < 0) return;
    revealed.current = reveal.seq;
    setActiveKey(reveal.path);
    virtualizer.scrollToIndex(index, { align: "center" });
    scrollRef.current?.focus({ preventScroll: true });
    props.onRevealed?.(reveal.seq);
  }, [props.reveal, props.onRevealed, rows, virtualizer]);

  useEffect(() => {
    if (!props.focusRef) return;
    props.focusRef.current = () => scrollRef.current?.focus({ preventScroll: true });
    return () => { if (props.focusRef) props.focusRef.current = undefined; };
  }, [props.focusRef]);

  const moveTo = (index: number): void => {
    const row = rows[index];
    if (!row) return;
    setActiveKey(row.key);
    virtualizer.scrollToIndex(index, { align: "auto" });
  };

  /** The next row the keyboard can stop on, `step` rows away (skipping notes). */
  const stepFrom = (from: number, step: number): number => {
    let index = Math.max(0, Math.min(rows.length - 1, from + step));
    const direction = step > 0 ? 1 : -1;
    while (index >= 0 && index < rows.length && !isFocusable(rows[index])) index += direction;
    return isFocusable(rows[index]) ? index : from;
  };

  /** A click, Enter or Space: the row becomes the selected one either way, so Back returns to it. */
  const activate = (row: TreeRow): void => {
    if (row.type === "more") {
      props.onLoadMore(row.dir);
      return;
    }
    if (row.type !== "entry") return;
    props.onSelect(row.path);
    props.onActivate(row);
  };

  /** The keyboard's menu opens under its row; a row scrolled out of the list is brought back first. */
  const openMenuAt = (index: number, frames = 3): void => {
    const element = document.getElementById(treeRowId(treeId, index));
    if (!element) {
      if (frames === 3) virtualizer.scrollToIndex(index, { align: "auto" });
      if (frames > 0) window.requestAnimationFrame(() => openMenuAt(index, frames - 1));
      return;
    }
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(new globalThis.MouseEvent("contextmenu", { bubbles: true, clientX: rect.left + 24, clientY: rect.bottom }));
  };

  const typeAhead = (letter: string): boolean => {
    const now = Date.now();
    const text = now - typed.current.at > TYPE_AHEAD_MS ? letter : typed.current.text + letter;
    typed.current = { text, at: now };
    const from = activeIndex < 0 ? 0 : activeIndex + (text.length === 1 ? 1 : 0);
    for (let offset = 0; offset < rows.length; offset += 1) {
      const index = (from + offset) % rows.length;
      const row = rows[index];
      if (row.type === "entry" && row.name.toLowerCase().startsWith(text)) {
        moveTo(index);
        return true;
      }
    }
    return false;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const row = rows[activeIndex];
    const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? TREE_ROW_HEIGHT) / TREE_ROW_HEIGHT) - 1);
    let handled = true;
    switch (event.key) {
      case "ArrowDown": moveTo(activeIndex < 0 ? stepFrom(-1, 1) : stepFrom(activeIndex, 1)); break;
      case "ArrowUp": moveTo(activeIndex < 0 ? stepFrom(rows.length, -1) : stepFrom(activeIndex, -1)); break;
      case "Home": moveTo(stepFrom(-1, 1)); break;
      case "End": moveTo(stepFrom(rows.length, -1)); break;
      case "PageDown": moveTo(stepFrom(Math.max(activeIndex, 0), page)); break;
      case "PageUp": moveTo(stepFrom(Math.max(activeIndex, 0), -page)); break;
      case "ArrowRight":
        if (row?.type === "entry" && opensAsFolder(row.kind)) {
          if (!row.open) props.onToggle(row.path);
          else if ((rows[activeIndex + 1]?.depth ?? -1) > row.depth) moveTo(stepFrom(activeIndex, 1));
        }
        break;
      case "ArrowLeft":
        if (row?.type === "entry" && opensAsFolder(row.kind) && row.open) {
          props.onToggle(row.path);
        } else if (row) {
          for (let index = activeIndex - 1; index >= 0; index -= 1) {
            if (rows[index].type === "entry" && rows[index].depth < row.depth) {
              moveTo(index);
              break;
            }
          }
        }
        break;
      case "Enter":
      case " ":
        if (row) activate(row);
        break;
      case "ContextMenu":
        if (row?.type === "entry") openMenuAt(activeIndex);
        break;
      case "F10":
        if (event.shiftKey && row?.type === "entry") openMenuAt(activeIndex);
        else handled = false;
        break;
      default:
        handled = event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && typeAhead(event.key.toLowerCase());
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    } else {
      props.onKeyDownRest?.(event);
    }
  };

  // As the ARIA tree pattern: focus coming in with no row active lands on the first row in view.
  const onFocus = (event: FocusEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget || activeIndex >= 0) return;
    const top = scrollRef.current?.scrollTop ?? 0;
    const first = virtualizer.getVirtualItems().find((item) => item.start >= top && isFocusable(rows[item.index]));
    if (first) setActiveKey(rows[first.index].key);
  };

  const rowAt = (event: MouseEvent<HTMLDivElement>): { row: TreeRow; index: number } | undefined => {
    const element = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-row-index]") : null;
    const index = element ? Number(element.dataset.rowIndex) : -1;
    const row = rows[index];
    return row ? { row, index } : undefined;
  };

  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    const hit = rowAt(event);
    if (!hit) return;
    setActiveKey(hit.row.key);
    activate(hit.row);
  };

  const onContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    const hit = rowAt(event);
    if (hit?.row.type !== "entry") {
      // Nothing to act on: no menu, not even the system's.
      event.preventDefault();
      return;
    }
    setActiveKey(hit.row.key);
    setMenuRow(hit.row);
  };

  const items = virtualizer.getVirtualItems();
  return (
    <ContextMenu onOpenChange={(open) => { if (!open) setMenuRow(undefined); }}>
      <ContextMenuTrigger asChild>
        <div
          ref={scrollRef}
          className="pt-tree"
          role="tree"
          aria-label={props.label}
          tabIndex={0}
          aria-activedescendant={activeIndex >= 0 ? treeRowId(treeId, activeIndex) : undefined}
          onKeyDown={onKeyDown}
          onFocus={onFocus}
          onClick={onClick}
          onContextMenu={onContextMenu}
          onScroll={(event) => {
            if (!props.scrollTop || !restored.current) return;
            props.scrollTop.current = event.currentTarget.scrollTop;
            props.onScrolled?.();
          }}
          data-testid="project-tree"
        >
          <div className="pt-rows" style={{ height: virtualizer.getTotalSize() }}>
            {items.map((item) => {
              const row = rows[item.index];
              return (
                <ProjectTreeRowView
                  key={item.key}
                  row={row}
                  treeId={treeId}
                  index={item.index}
                  start={item.start}
                  selected={row.type === "entry" && row.path === props.selected}
                  active={item.index === activeIndex}
                  menuOpen={row.type === "entry" && row.path === menuRow?.path}
                />
              );
            })}
          </div>
        </div>
      </ContextMenuTrigger>
      {menuRow && (
        <ContextMenuContent
          onCloseAutoFocus={(event) => {
            const next = afterMenu.current;
            afterMenu.current = undefined;
            if (!next) return;
            event.preventDefault();
            next();
          }}
        >
          {props.renderMenu(menuRow, (next) => { afterMenu.current = next; })}
        </ContextMenuContent>
      )}
    </ContextMenu>
  );
};
