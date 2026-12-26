import { observeElementRect as defaultObserveElementRect, type Rect, type Virtualizer } from "@tanstack/react-virtual";

import { measureRowAndRemember } from "./chat-timeline-row-clip";

export const FOCUS_HIGHLIGHT_MS = 1600;
export const FOCUS_RETRY_MS = 600;
// How long after a wheel turn, touch, key or press on the scrollbar a move counts as the User's.
export const USER_SCROLL_INTENT_MS = 900;
// At most 6 rows above + 6 below = 12 overscan rows (within the 16-row side-panel budget).
export const DEFAULT_PANEL_OVERSCAN = 6;
export const INITIAL_PANEL_RECT = { width: 420, height: 600 };

export interface ChatVirtualPanelFocus {
  messageId: string;
  nonce: number;
}

export interface ChatVirtualPanelAnchor {
  rowId: string;
  /** Pixels of the anchor row scrolled above the top of the scroll container. */
  offsetInRow: number;
  nonce: number;
}

export interface ChatVirtualPanelListHandle {
  scrollToBottom: () => void;
}

export function isVirtualizableScrollElement(node: HTMLDivElement | null): node is HTMLDivElement {
  return Boolean(node && typeof node.addEventListener === "function");
}

export function escapeMessageId(messageId: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(messageId);
  }
  return messageId.replace(/["\\]/g, "\\$&");
}

export function measurePanelRow(
  element: Element,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLDivElement, Element>
): number {
  const measured = measureRowAndRemember(element, entry, instance);
  if (measured > 0) return measured;
  const index = instance.indexFromElement(element);
  return instance.options.estimateSize(index);
}

export function observePanelRect(
  instance: Virtualizer<HTMLDivElement, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return defaultObserveElementRect(instance, (rect) => {
    cb({
      width: rect.width > 0 ? rect.width : INITIAL_PANEL_RECT.width,
      height: rect.height > 0 ? rect.height : INITIAL_PANEL_RECT.height
    });
  });
}

export function estimatedOffsetBefore<Row extends { id: string }>(
  rows: readonly Row[],
  targetIndex: number,
  estimateSize: (row: Row) => number
): number {
  let offset = 0;
  for (let index = 0; index < targetIndex && index < rows.length; index += 1) {
    offset += estimateSize(rows[index]!);
  }
  return offset;
}

function parseTranslateY(transform: string): number | undefined {
  const match = /translateY\((-?\d+(?:\.\d+)?)px\)/.exec(transform);
  if (!match) return undefined;
  const value = Number.parseFloat(match[1]!);
  return Number.isFinite(value) ? value : undefined;
}

/** Captures the visible anchor row of a virtualized panel body so "Back to
 *  thread" can restore the same row even when remounted with estimated heights. */
export function capturePanelScrollAnchor(body: HTMLElement | null): Omit<ChatVirtualPanelAnchor, "nonce"> | undefined {
  if (!body) return undefined;
  const items = Array.from(body.querySelectorAll<HTMLElement>("[data-row-id]"));
  if (items.length === 0) return undefined;
  const bodyRect = body.getBoundingClientRect();
  const paddingTop = Number.parseFloat(window.getComputedStyle(body).paddingTop) || 0;
  if (bodyRect.height > 0) {
    let fallback: HTMLElement | undefined;
    for (const item of items) {
      const rect = item.getBoundingClientRect();
      if (rect.bottom <= bodyRect.top + 1) continue;
      if (!fallback) fallback = item;
      if (rect.top >= bodyRect.top - 1) {
        const rowId = item.dataset.rowId;
        if (rowId) return { rowId, offsetInRow: bodyRect.top + paddingTop - rect.top };
      }
    }
    if (fallback?.dataset.rowId) {
      return { rowId: fallback.dataset.rowId, offsetInRow: bodyRect.top + paddingTop - fallback.getBoundingClientRect().top };
    }
    return undefined;
  }
  // Fallback when layout geometry is unavailable (e.g. jsdom): match against transform offsets.
  let best: { rowId: string; start: number } | undefined;
  for (const item of items) {
    const rowId = item.dataset.rowId;
    const start = parseTranslateY(item.style.transform);
    if (!rowId || start === undefined) continue;
    if (start >= body.scrollTop - 1) {
      return { rowId, offsetInRow: body.scrollTop - start };
    }
    best = { rowId, start };
  }
  return best ? { rowId: best.rowId, offsetInRow: body.scrollTop - best.start } : undefined;
}

/** How far a body stands from where its anchor was captured; 0 while the
 *  anchor's row is not drawn. */
export function panelAnchorDrift(body: HTMLElement, anchor: Omit<ChatVirtualPanelAnchor, "nonce">): number {
  const bodyRect = body.getBoundingClientRect();
  const row = Array.from(body.querySelectorAll<HTMLElement>("[data-row-id]")).find((item) => item.dataset.rowId === anchor.rowId);
  if (!row || bodyRect.height === 0) return 0;
  const paddingTop = Number.parseFloat(window.getComputedStyle(body).paddingTop) || 0;
  return row.getBoundingClientRect().top - (bodyRect.top + paddingTop - anchor.offsetInRow);
}
