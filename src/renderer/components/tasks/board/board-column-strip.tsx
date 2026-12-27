import { useLayoutEffect, useState, type RefObject } from "react";
import { CaretLeftIcon, CaretRightIcon, KeyboardIcon } from "@phosphor-icons/react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { prefersReducedMotion } from "../../../lib/use-panel-motion";
import { IconButton } from "../../primitives";
import { ColumnIcon } from "./board-icons";
import type { BoardLane } from "./board-lanes";

/** Which columns the board shows now, by the middle of each. */
interface ColumnsInSight {
  first: number;
  last: number;
  atStart: boolean;
  atEnd: boolean;
}

const ALL_IN_SIGHT: ColumnsInSight = { first: 0, last: 0, atStart: true, atEnd: true };

function columnsInSight(board: HTMLElement): ColumnsInSight {
  const left = board.scrollLeft;
  const right = left + board.clientWidth;
  const seen = Array.from(board.children, (column) => {
    const { offsetLeft, offsetWidth } = column as HTMLElement;
    const middle = offsetLeft + offsetWidth / 2;
    return middle >= left && middle <= right;
  });
  return { first: seen.indexOf(true), last: seen.lastIndexOf(true), atStart: left < 1, atEnd: board.scrollWidth - right < 1 };
}

function useColumnsInSight(scroller: RefObject<HTMLElement>): ColumnsInSight {
  const [sight, setSight] = useState(ALL_IN_SIGHT);
  const read = (): void => {
    if (!scroller.current) return;
    const next = columnsInSight(scroller.current);
    setSight((current) => (Object.keys(next) as Array<keyof ColumnsInSight>).every((key) => next[key] === current[key]) ? current : next);
  };
  // Columns come and go, and another density makes them narrower.
  useLayoutEffect(read);
  useLayoutEffect(() => {
    const board = scroller.current;
    if (!board) return undefined;
    const observer = new ResizeObserver(read);
    observer.observe(board);
    board.addEventListener("scroll", read, { passive: true });
    return () => {
      observer.disconnect();
      board.removeEventListener("scroll", read);
    };
  }, [scroller]);
  return sight;
}

const SHORTCUTS: ReadonlyArray<[what: string, keys: string]> = [
  ["Move between tasks", "← ↑ ↓ →"], ["Open the task", "Enter"], ["Close the task", "Esc"], ["New task", "N"], ["Search", "/"], ["Filter", "F"]
];

const Shortcuts = (): JSX.Element => (
  <Popover>
    <PopoverTrigger asChild><IconButton icon={KeyboardIcon} label="Keyboard shortcuts" tooltip="Keyboard shortcuts" tooltipSide="top" /></PopoverTrigger>
    <PopoverContent align="end" aria-label="Keyboard shortcuts" className="w-60 gap-0 p-3">
      <dl className="tasks-board-shortcuts">
        {SHORTCUTS.map(([what, keys]) => <div key={what}><dt>{what}</dt><dd><kbd>{keys}</kbd></dd></div>)}
      </dl>
    </PopoverContent>
  </Popover>
);

export interface BoardColumnStripProps {
  /** The columns shown. */
  lanes: readonly BoardLane[];
  /** The columns listed: while a card is held, also the empty ones not shown, to drop it there. */
  targets: readonly BoardLane[];
  /** The board: its children are the columns, in the same order. */
  scroller: RefObject<HTMLElement>;
  /** How a column takes the card held over it (data-drop). */
  dropOn: (columnId: string) => string | undefined;
}

/** The columns in one row under the board, while they are not all in sight:
 *  a click goes to one, and a card held can be dropped on it without
 *  scrolling there. */
export const BoardColumnStrip = ({ lanes, targets, scroller, dropOn }: BoardColumnStripProps): JSX.Element | null => {
  const { first, last, atStart, atEnd } = useColumnsInSight(scroller);
  if (atStart && atEnd && targets.length === lanes.length) return null;
  const goTo = (index: number): void => {
    const board = scroller.current;
    const column = board?.children[Math.max(0, Math.min(lanes.length - 1, index))] as HTMLElement | undefined;
    if (!board || !column) return;
    board.scrollTo({ left: column.offsetLeft - (board.firstElementChild as HTMLElement).offsetLeft, top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  };
  return (
    <nav className="tasks-board-strip" aria-label="Columns" data-testid="tasks-board-strip">
      <IconButton icon={CaretLeftIcon} label="Previous column" tooltip="Previous column" tooltipSide="top" disabled={atStart} onClick={() => goTo(first - 1)} />
      <div className="tasks-board-strip-columns">
        {targets.map((lane) => ({ ...lane, index: lanes.indexOf(lane) })).map(({ column, count, index }) => (
          <Tooltip key={column.id}>
            <TooltipTrigger asChild>
              <button type="button" className="tasks-board-strip-column" aria-label={`Go to ${column.name}, ${count} ${count === 1 ? "task" : "tasks"}`}
                data-column-id={column.id} data-in-sight={(index >= 0 && index >= first && index <= last) || undefined} data-drop={dropOn(column.id)}
                onClick={() => goTo(index)}>
                <ColumnIcon kind={column.kind} /><span className="truncate">{column.name}</span><span className="tasks-board-count">{count}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">{column.name}. Click to go there, or drop a task here.</TooltipContent>
          </Tooltip>
        ))}
      </div>
      <IconButton icon={CaretRightIcon} label="Next column" tooltip="Next column" tooltipSide="top" disabled={atEnd} onClick={() => goTo(first + 1)} />
      <Shortcuts />
    </nav>
  );
};
