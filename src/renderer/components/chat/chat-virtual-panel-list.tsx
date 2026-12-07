import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type MutableRefObject,
  type ReactNode,
  type RefObject
} from "react";
import { observeElementRect as defaultObserveElementRect, useVirtualizer, type Rect, type Virtualizer } from "@tanstack/react-virtual";

import { followsLatestAfterScroll, isScrollKey, SUBPIXEL_PX } from "./chat-timeline-follow";
import { measureRowAndRemember, unmeasuredRowClip } from "./chat-timeline-row-clip";
import { useAnchoredVirtualItems } from "./chat-timeline-scroll";

const FOCUS_HIGHLIGHT_MS = 1600;
const FOCUS_RETRY_MS = 600;
// How long after a wheel turn, touch, key or press on the scrollbar a move counts as the User's.
const USER_SCROLL_INTENT_MS = 900;
// At most 6 rows above + 6 below = 12 overscan rows (within the 16-row side-panel budget).
const DEFAULT_PANEL_OVERSCAN = 6;
const INITIAL_PANEL_RECT = { width: 420, height: 600 };

export interface ChatVirtualPanelFocus {
  messageId: string;
  nonce: number;
}

export interface ChatVirtualPanelListHandle {
  scrollToBottom: () => void;
}

export interface ChatVirtualPanelListProps<Row extends { id: string }> {
  className: string;
  rows: readonly Row[];
  estimateSize: (row: Row) => number;
  renderRow: (row: Row, index: number) => ReactNode;
  empty?: ReactNode;
  focus?: ChatVirtualPanelFocus;
  findRowIndex?: (rows: readonly Row[], messageId: string) => number;
  /** Changes when the tail content grows or updates while stuck to bottom. */
  followKey?: string | number;
  listRef?: RefObject<ChatVirtualPanelListHandle | null> | MutableRefObject<ChatVirtualPanelListHandle | null>;
  overscan?: number;
}

function defaultFindRowIndex<Row extends { id: string }>(rows: readonly Row[], messageId: string): number {
  return rows.findIndex((row) => row.id === messageId);
}

function isVirtualizableScrollElement(node: HTMLDivElement | null): node is HTMLDivElement {
  return Boolean(node && typeof node.addEventListener === "function");
}

function escapeMessageId(messageId: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(messageId);
  }
  return messageId.replace(/["\\]/g, "\\$&");
}

function measurePanelRow(
  element: Element,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLDivElement, Element>
): number {
  const measured = measureRowAndRemember(element, entry, instance);
  if (measured > 0) return measured;
  const index = instance.indexFromElement(element);
  return instance.options.estimateSize(index);
}

function observePanelRect(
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

/**
 * Shared virtualized scroll body for side panels (member session and thread):
 * mounts only visible rows plus bounded overscan, anchors the reading position
 * when older messages prepend or rows resize, tracks stick-to-bottom across
 * streaming updates, and scrolls off-screen focus targets into view before
 * highlighting them.
 */
export const ChatVirtualPanelList = <Row extends { id: string }>(
  props: ChatVirtualPanelListProps<Row>
): JSX.Element => {
  const { rows, focus, followKey, listRef } = props;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const virtualScrollElRef = useRef<HTMLDivElement | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const estimateSizeRef = useRef(props.estimateSize);
  estimateSizeRef.current = props.estimateSize;
  const findRowIndexRef = useRef(props.findRowIndex ?? defaultFindRowIndex);
  findRowIndexRef.current = props.findRowIndex ?? defaultFindRowIndex;

  const stuckRef = useRef(!focus);
  const lastScrollTopRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  const userScrollUntilRef = useRef(0);
  const focusedNonceRef = useRef<number | undefined>();
  const scrolledFocusNonceRef = useRef<number | undefined>();
  const focusTimerRef = useRef<number | undefined>();
  const focusFrameRef = useRef<number | undefined>();
  const pinFrameRef = useRef<number | undefined>();

  const noteScrollWritten = useCallback((scrollTop: number): void => {
    lastScrollTopRef.current = scrollTop;
  }, []);

  const cancelPinFrame = useCallback((): void => {
    if (pinFrameRef.current !== undefined) {
      window.cancelAnimationFrame(pinFrameRef.current);
      pinFrameRef.current = undefined;
    }
  }, []);

  const cancelFocusWork = useCallback((): void => {
    if (focusFrameRef.current !== undefined) {
      window.cancelAnimationFrame(focusFrameRef.current);
      focusFrameRef.current = undefined;
    }
    if (focusTimerRef.current !== undefined) {
      window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = undefined;
    }
  }, []);

  const markUserScroll = useCallback((): void => {
    userScrollUntilRef.current = Date.now() + USER_SCROLL_INTENT_MS;
    cancelPinFrame();
  }, [cancelPinFrame]);

  const setBodyRef = useCallback((node: HTMLDivElement | null): void => {
    bodyRef.current = node;
    virtualScrollElRef.current = isVirtualizableScrollElement(node) ? node : null;
  }, []);

  const hasUnconsumedFocus = Boolean(focus && focusedNonceRef.current !== focus.nonce);
  const getItemKey = useCallback((index: number) => rows[index]?.id ?? index, [rows]);
  const estimateSize = useCallback(
    (index: number) => {
      const row = rowsRef.current[index];
      return row ? estimateSizeRef.current(row) : 140;
    },
    []
  );

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => virtualScrollElRef.current,
    estimateSize,
    getItemKey,
    measureElement: measurePanelRow,
    observeElementRect: observePanelRect,
    initialOffset: () => (stuckRef.current && !hasUnconsumedFocus ? Number.MAX_SAFE_INTEGER : 0),
    initialRect: INITIAL_PANEL_RECT,
    overscan: props.overscan ?? DEFAULT_PANEL_OVERSCAN,
    useFlushSync: false,
    useScrollendEvent: true
  });

  const virtualItems = useAnchoredVirtualItems(
    virtualizer,
    virtualScrollElRef,
    () => stuckRef.current && Date.now() > userScrollUntilRef.current,
    noteScrollWritten
  );

  const pinToBottomNow = useCallback((): void => {
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTop = body.scrollHeight;
    noteScrollWritten(body.scrollTop);
  }, [noteScrollWritten]);

  const schedulePinToBottom = useCallback((): void => {
    pinToBottomNow();
    if (pinFrameRef.current !== undefined || typeof window.requestAnimationFrame !== "function") {
      return;
    }
    pinFrameRef.current = window.requestAnimationFrame(() => {
      pinFrameRef.current = undefined;
      if (stuckRef.current && Date.now() > userScrollUntilRef.current) {
        pinToBottomNow();
      }
    });
  }, [pinToBottomNow]);

  useImperativeHandle(listRef, () => ({
    scrollToBottom: () => {
      userScrollUntilRef.current = 0;
      stuckRef.current = true;
      const body = bodyRef.current;
      if (
        body
        && virtualScrollElRef.current
        && rowsRef.current.length > 0
        && typeof window.requestAnimationFrame === "function"
      ) {
        virtualizer.scrollToOffset(body.scrollHeight, { align: "start" });
      }
      schedulePinToBottom();
    }
  }), [schedulePinToBottom, virtualizer]);

  useEffect(() => () => {
    cancelPinFrame();
    cancelFocusWork();
  }, [cancelFocusWork, cancelPinFrame]);

  // Keep bottom pinned if composer height changes while following.
  useEffect(() => {
    const body = virtualScrollElRef.current;
    if (!body || typeof ResizeObserver === "undefined") return undefined;
    let lastHeight = body.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextHeight = body.clientHeight;
      if (nextHeight === lastHeight) return;
      lastHeight = nextHeight;
      if (stuckRef.current && Date.now() > userScrollUntilRef.current) {
        schedulePinToBottom();
      }
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, [schedulePinToBottom]);

  const focusVisibleKeys = hasUnconsumedFocus
    ? virtualItems.map((item) => item.key).join("\u0000")
    : "";

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;

    if (focus && focusedNonceRef.current !== focus.nonce) {
      stuckRef.current = false;
      userScrollUntilRef.current = 0;
      cancelPinFrame();

      const selector = `[data-message-id="${escapeMessageId(focus.messageId)}"]`;
      const markTarget = (target: HTMLElement): void => {
        focusedNonceRef.current = focus.nonce;
        cancelFocusWork();
        target.scrollIntoView?.({ block: "center" });
        lastScrollTopRef.current = body.scrollTop;
        target.classList.add("message-focused");
        focusTimerRef.current = window.setTimeout(() => {
          focusTimerRef.current = undefined;
          target.classList.remove("message-focused");
        }, FOCUS_HIGHLIGHT_MS);
      };

      const existing = body.querySelector<HTMLElement>(selector);
      if (existing) {
        markTarget(existing);
        return;
      }

      const targetIndex = findRowIndexRef.current(rowsRef.current, focus.messageId);
      if (
        targetIndex >= 0
        && virtualScrollElRef.current
        && scrolledFocusNonceRef.current !== focus.nonce
        && typeof window.requestAnimationFrame === "function"
      ) {
        scrolledFocusNonceRef.current = focus.nonce;
        virtualizer.scrollToIndex(targetIndex, { align: "center" });
      }

      if (targetIndex >= 0 && typeof window.requestAnimationFrame === "function") {
        cancelFocusWork();
        const startedAt = performance.now();
        const retry = (): void => {
          focusFrameRef.current = undefined;
          const currentBody = bodyRef.current;
          if (!currentBody || focusedNonceRef.current === focus.nonce) return;
          const found = currentBody.querySelector<HTMLElement>(selector);
          if (found) {
            markTarget(found);
            return;
          }
          if (performance.now() - startedAt < FOCUS_RETRY_MS) {
            focusFrameRef.current = window.requestAnimationFrame(retry);
          }
        };
        focusFrameRef.current = window.requestAnimationFrame(retry);
      }
      return;
    }

    if (stuckRef.current && Date.now() > userScrollUntilRef.current) {
      schedulePinToBottom();
    }
  }, [cancelFocusWork, cancelPinFrame, focus?.messageId, focus?.nonce, focusVisibleKeys, followKey, rows.length, schedulePinToBottom, virtualizer]);

  const measureItem = useCallback((node: HTMLDivElement | null): void => {
    if (!node || node.getAttribute("data-index") !== null) {
      virtualizer.measureElement(node);
    }
  }, [virtualizer]);

  return (
    <div
      className={`${props.className} virtual-timeline`}
      ref={setBodyRef}
      onWheel={markUserScroll}
      onTouchMove={markUserScroll}
      onPointerMove={(event) => {
        if (event.buttons !== 0) markUserScroll();
      }}
      onKeyDown={(event) => {
        if (isScrollKey(event.key)) markUserScroll();
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) markUserScroll();
      }}
      onScroll={(event) => {
        const body = event.currentTarget;
        const moved = body.scrollTop - lastScrollTopRef.current;
        const contentShrank = body.scrollHeight < lastScrollHeightRef.current;
        lastScrollTopRef.current = body.scrollTop;
        lastScrollHeightRef.current = body.scrollHeight;
        const wasFollowing = stuckRef.current;
        stuckRef.current = followsLatestAfterScroll({
          distanceFromBottom: body.scrollHeight - body.scrollTop - body.clientHeight,
          moved,
          contentShrank,
          userScrolling: Date.now() <= userScrollUntilRef.current,
          following: stuckRef.current
        });
        if (!stuckRef.current) {
          cancelPinFrame();
        } else if (!wasFollowing || moved > SUBPIXEL_PX) {
          // Back at the end, her scroll is over: the next message follows at once.
          userScrollUntilRef.current = 0;
        }
      }}
    >
      {rows.length > 0 && (
        <div className="virtual-timeline-inner" style={{ height: `${virtualizer.getTotalSize()}px` }}>
          {virtualItems.map((virtualItem) => {
            const row = rows[virtualItem.index];
            if (!row) return null;
            return (
              <div
                className="virtual-timeline-item"
                data-index={virtualItem.index}
                key={virtualItem.key}
                ref={measureItem}
                style={{
                  transform: `translateY(${virtualItem.start}px)`,
                  ...unmeasuredRowClip(virtualizer, virtualItem)
                }}
              >
                {props.renderRow(row, virtualItem.index)}
              </div>
            );
          })}
        </div>
      )}
      {props.empty}
    </div>
  );
};
