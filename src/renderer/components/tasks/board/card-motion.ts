import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

import { PANEL_MOTION_MS, prefersReducedMotion } from "../../../lib/use-panel-motion";
import type { BoardLane } from "./board-lanes";

/** A task's card where the board shows it. */
export function cardNode(board: HTMLElement | null, taskId: string): HTMLElement | undefined {
  return [...board?.querySelectorAll<HTMLElement>("[data-task-id]") ?? []].find((element) => element.dataset.taskId === taskId);
}

/** The least scroll that shows a card whole; the board's scroll-padding keeps its margin. */
export function revealCard(card: HTMLElement): void {
  card.scrollIntoView({ block: "nearest", inline: "nearest" });
}

const CARD_STEPS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
export type CardStep = typeof CARD_STEPS[number];
export const isCardStep = (key: string): key is CardStep => (CARD_STEPS as readonly string[]).includes(key);

/** The card an arrow key goes to from this one: along its column, or as far
 *  down the next column that has cards. From none, the board's first. */
export function cardBeside(lanes: readonly BoardLane[], from: string | undefined, step: CardStep): string | undefined {
  const columns = lanes.filter((lane) => lane.cards.length > 0).map((lane) => lane.cards.map((card) => card.task.id));
  const column = columns.findIndex((ids) => from !== undefined && ids.includes(from));
  if (column < 0) return columns[0]?.[0];
  const row = columns[column]!.indexOf(from!) + (step === "ArrowDown" ? 1 : step === "ArrowUp" ? -1 : 0);
  const next = columns[column + (step === "ArrowRight" ? 1 : step === "ArrowLeft" ? -1 : 0)];
  return next?.[Math.max(0, Math.min(next.length - 1, row))];
}

function glide(card: HTMLElement, x: number, y: number): void {
  if ((!x && !y) || prefersReducedMotion() || typeof card.animate !== "function") return;
  card.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }],
    { duration: PANEL_MOTION_MS.opening, easing: getComputedStyle(card).getPropertyValue("--ui-ease-out") || "ease-out" });
}

/**
 * Cards that change places go there: one dropped, from where it was let go
 * (`land`); one an agent moved, or another order, from where it stood.
 * Measured inside the board, so scrolling it moves nothing, and not when the
 * columns themselves changed width (the window, another density): the whole
 * board would slide.
 */
export function useCardGlide(scroller: RefObject<HTMLElement>): (taskId: string, from: DOMRect) => void {
  const stood = useRef<{ columnWidth?: number; places: ReadonlyMap<string, { x: number; y: number }> }>({ places: new Map() });
  const landing = useRef<{ taskId: string; from: DOMRect }>();
  useLayoutEffect(() => {
    const board = scroller.current;
    if (!board) return;
    const cards = [...board.querySelectorAll<HTMLElement>("[data-task-id]")];
    const columnWidth = (board.firstElementChild as HTMLElement | null)?.offsetWidth;
    const places = new Map(cards.map((card) => [card.dataset.taskId!, { x: card.offsetLeft, y: card.offsetTop }]));
    const before = stood.current;
    stood.current = { columnWidth, places };
    const landed = landing.current;
    landing.current = undefined;
    for (const card of cards) {
      const id = card.dataset.taskId!;
      if (landed?.taskId === id) {
        const box = card.getBoundingClientRect();
        glide(card, landed.from.left - box.left, landed.from.top - box.top);
        continue;
      }
      const from = before.columnWidth === columnWidth ? before.places.get(id) : undefined;
      const to = places.get(id)!;
      if (from) glide(card, from.x - to.x, from.y - to.y);
    }
  });
  return useCallback((taskId, from) => { landing.current = { taskId, from }; }, []);
}

/** Keeps the task open in the panel in sight on the board (the User,
 *  2026-12-05): the panel narrows the board, which would otherwise leave a
 *  task of a right-hand column (Done) under it. Brought into sight whenever
 *  its card shows on the board (opened; read after a chat opened it; shown
 *  again once a filter or a search no longer hides it) or moves (to another
 *  column, by its new priority, in another order), and whenever the board's outer width changes (the panel opened
 *  or dragged, the window made narrower or wider). The User's own
 *  scrolling is left alone otherwise: a re-read, a scrollbar showing or a
 *  height change do not scroll. */
export function useOpenTaskInSight(scrollerRef: RefObject<HTMLElement>,
  /** The open task while its card is on the board. */ taskId: string | undefined, /** What its place there follows from. */ place: string): void {
  const taskIdRef = useRef(taskId);
  const reveal = (): void => {
    const card = taskIdRef.current === undefined ? undefined : cardNode(scrollerRef.current, taskIdRef.current);
    if (card) revealCard(card);
  };
  useLayoutEffect(() => {
    taskIdRef.current = taskId;
    reveal();
  }, [scrollerRef, taskId, place]);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || typeof ResizeObserver === "undefined") return undefined;
    // Its outer width: a scrollbar showing (a task added) or a height change
    // is not the board narrowing.
    let width = scroller.offsetWidth;
    // Called after layout and before paint: the board never shows the card hidden.
    const observer = new ResizeObserver(() => {
      if (scroller.offsetWidth === width) return;
      width = scroller.offsetWidth;
      reveal();
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [scrollerRef]);
}
