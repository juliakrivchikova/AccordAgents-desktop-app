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
import { useVirtualizer } from "@tanstack/react-virtual";

import { followsLatestAfterScroll, isScrollKey, isWrittenIn, SUBPIXEL_PX, watchCommentPress } from "./chat-timeline-follow";
import { unmeasuredRowClip } from "./chat-timeline-row-clip";
import { useAnchoredVirtualItems, useStableRowKeys } from "./chat-timeline-scroll";
import {
  DEFAULT_PANEL_OVERSCAN,
  escapeMessageId,
  estimatedOffsetBefore,
  FOCUS_HIGHLIGHT_MS,
  FOCUS_RETRY_MS,
  INITIAL_PANEL_RECT,
  isVirtualizableScrollElement,
  measurePanelRow,
  observePanelRect,
  USER_SCROLL_INTENT_MS,
  type ChatVirtualPanelAnchor,
  type ChatVirtualPanelFocus,
  type ChatVirtualPanelListHandle
} from "./chat-virtual-panel-helpers";

export type { ChatVirtualPanelAnchor, ChatVirtualPanelFocus, ChatVirtualPanelListHandle } from "./chat-virtual-panel-helpers";

export interface ChatVirtualPanelListProps<Row extends { id: string }> {
  className: string;
  rows: readonly Row[];
  estimateSize: (row: Row) => number;
  renderRow: (row: Row, index: number) => ReactNode;
  empty?: ReactNode;
  focus?: ChatVirtualPanelFocus;
  restoreAnchor?: ChatVirtualPanelAnchor;
  /** When false (classic threads), mounts at offset 0 and never auto-pins to bottom. */
  stickToBottom?: boolean;
  /** Changes when the tail content grows or updates while stuck to bottom. */
  followKey?: string | number;
  listRef?: RefObject<ChatVirtualPanelListHandle | null> | MutableRefObject<ChatVirtualPanelListHandle | null>;
}

/**
 * Shared virtualized scroll body for side panels (member session and thread):
 * mounts only visible rows plus bounded overscan, anchors the reading position
 * when older messages prepend or rows resize, optionally tracks stick-to-bottom
 * across streaming updates, restores an anchor row on remount, and scrolls
 * off-screen focus targets into view before highlighting them.
 */
export const ChatVirtualPanelList = <Row extends { id: string }>(
  props: ChatVirtualPanelListProps<Row>
): JSX.Element => {
  const { rows, focus, restoreAnchor, followKey, listRef } = props;
  const stickToBottom = props.stickToBottom ?? true;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const virtualScrollElRef = useRef<HTMLDivElement | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const estimateSizeRef = useRef(props.estimateSize);
  estimateSizeRef.current = props.estimateSize;

  const focusedNonceRef = useRef<number | undefined>();
  const scrolledFocusNonceRef = useRef<number | undefined>();
  const restoredAnchorNonceRef = useRef<number | undefined>();
  const focusedElementRef = useRef<HTMLElement | null>(null);
  const focusTimerRef = useRef<number | undefined>();
  const focusFrameRef = useRef<number | undefined>();
  const pinFrameRef = useRef<number | undefined>();

  const focusTargetIndex = focus && focusedNonceRef.current !== focus.nonce
    ? rows.findIndex((row) => row.id === focus.messageId)
    : -1;
  const hasResolvableFocus = focusTargetIndex >= 0;
  const restoreAnchorIndex = restoreAnchor && restoredAnchorNonceRef.current !== restoreAnchor.nonce
    ? rows.findIndex((row) => row.id === restoreAnchor.rowId)
    : -1;

  const stuckRef = useRef(stickToBottom && !hasResolvableFocus && restoreAnchorIndex < 0);
  const lastScrollTopRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  const userScrollUntilRef = useRef(0);

  const noteScrollWritten = useCallback((scrollTop: number): void => {
    lastScrollTopRef.current = scrollTop;
  }, []);

  const followsNow = useCallback(
    () => stickToBottom && stuckRef.current && Date.now() > userScrollUntilRef.current && !isWrittenIn(bodyRef.current), [stickToBottom]);

  const cancelPinFrame = useCallback((): void => {
    if (pinFrameRef.current !== undefined) {
      window.cancelAnimationFrame(pinFrameRef.current);
      pinFrameRef.current = undefined;
    }
  }, []);

  const clearFocusHighlight = useCallback((): void => {
    if (focusedElementRef.current) {
      focusedElementRef.current.classList.remove("message-focused");
      focusedElementRef.current = null;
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
    clearFocusHighlight();
  }, [clearFocusHighlight]);

  const markUserScroll = useCallback((): void => {
    userScrollUntilRef.current = Date.now() + USER_SCROLL_INTENT_MS;
    cancelPinFrame();
  }, [cancelPinFrame]);

  const setBodyRef = useCallback((node: HTMLDivElement | null): void => {
    bodyRef.current = node;
    virtualScrollElRef.current = isVirtualizableScrollElement(node) ? node : null;
  }, []);

  const rowKeys = useStableRowKeys(rows);
  const getItemKey = useCallback((index: number) => rowKeys[index] ?? index, [rowKeys]);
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
    initialOffset: () => {
      if (restoreAnchor && restoreAnchorIndex >= 0) {
        return Math.max(0, estimatedOffsetBefore(rowsRef.current, restoreAnchorIndex, estimateSizeRef.current) + restoreAnchor.offsetInRow);
      }
      if (hasResolvableFocus) {
        return Math.max(0, estimatedOffsetBefore(rowsRef.current, focusTargetIndex, estimateSizeRef.current) - Math.round(INITIAL_PANEL_RECT.height / 3));
      }
      return stickToBottom && stuckRef.current ? Number.MAX_SAFE_INTEGER : 0;
    },
    initialRect: INITIAL_PANEL_RECT,
    overscan: DEFAULT_PANEL_OVERSCAN,
    useFlushSync: false,
    useScrollendEvent: true
  });

  const virtualItems = useAnchoredVirtualItems(
    virtualizer,
    virtualScrollElRef,
    followsNow,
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
      if (followsNow()) {
        pinToBottomNow();
      }
    });
  }, [pinToBottomNow, followsNow]);

  useImperativeHandle(listRef, () => ({
    scrollToBottom: () => {
      if (!stickToBottom) return;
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
  }), [schedulePinToBottom, stickToBottom, virtualizer]);

  useEffect(() => {
    const press = virtualScrollElRef.current && watchCommentPress(virtualScrollElRef.current, () => { stuckRef.current = false; });
    return () => { press?.stop(); cancelPinFrame(); cancelFocusWork(); };
  }, [cancelFocusWork, cancelPinFrame]);

  // Keep bottom pinned if composer height changes while following.
  useEffect(() => {
    if (!stickToBottom) return undefined;
    const body = virtualScrollElRef.current;
    if (!body || typeof ResizeObserver === "undefined") return undefined;
    let lastHeight = body.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextHeight = body.clientHeight;
      if (nextHeight === lastHeight) return;
      lastHeight = nextHeight;
      if (followsNow()) {
        schedulePinToBottom();
      }
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, [schedulePinToBottom, followsNow, stickToBottom]);

  const focusVisibleKeys = hasResolvableFocus
    ? virtualItems.map((item) => item.key).join("\u0000")
    : "";

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;

    if (focus && focusedNonceRef.current !== focus.nonce) {
      const selector = `[data-message-id="${escapeMessageId(focus.messageId)}"]`;
      const existing = body.querySelector<HTMLElement>(selector);
      const targetIndex = rowsRef.current.findIndex((row) => row.id === focus.messageId);

      if (existing || targetIndex >= 0) {
        stuckRef.current = false;
        userScrollUntilRef.current = 0;
        cancelPinFrame();
        const scrollToTarget = (align: "center" | "start" = "center"): void => {
          if (
            targetIndex >= 0
            && virtualScrollElRef.current
            && (align === "start" || scrolledFocusNonceRef.current !== focus.nonce)
            && typeof window.requestAnimationFrame === "function"
          ) {
            scrolledFocusNonceRef.current = focus.nonce;
            virtualizer.scrollToIndex(targetIndex, { align });
          }
        };
        const markTarget = (target: HTMLElement): void => {
          focusedNonceRef.current = focus.nonce;
          cancelFocusWork();
          // One taller than the panel, a long task, opens at its beginning.
          const align = target.offsetHeight > body.clientHeight ? "start" : "center";
          scrollToTarget(align);
          target.scrollIntoView?.({ block: align });
          lastScrollTopRef.current = body.scrollTop;
          target.classList.add("message-focused");
          focusedElementRef.current = target;
          focusTimerRef.current = window.setTimeout(() => {
            focusTimerRef.current = undefined;
            clearFocusHighlight();
          }, FOCUS_HIGHLIGHT_MS);
        };
        if (existing) {
          markTarget(existing);
          return;
        }
        scrollToTarget();
        if (typeof window.requestAnimationFrame === "function") {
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
      // Missing target (e.g. queued/empty reply): keep normal follow/pin behavior.
    }

    if (restoreAnchor && restoredAnchorNonceRef.current !== restoreAnchor.nonce) {
      restoredAnchorNonceRef.current = restoreAnchor.nonce;
      const targetIndex = rowsRef.current.findIndex((row) => row.id === restoreAnchor.rowId);
      if (targetIndex >= 0) {
        stuckRef.current = false;
        userScrollUntilRef.current = 0;
        cancelPinFrame();
        const itemStart = virtualizer.measurementsCache[targetIndex]?.start
          ?? estimatedOffsetBefore(rowsRef.current, targetIndex, estimateSizeRef.current);
        const targetScrollTop = Math.max(0, itemStart + restoreAnchor.offsetInRow);
        if (virtualScrollElRef.current && typeof window.requestAnimationFrame === "function") {
          virtualizer.scrollToOffset(targetScrollTop, { align: "start" });
        }
        body.scrollTop = targetScrollTop;
        noteScrollWritten(body.scrollTop);
        return;
      }
    }

    if (followsNow()) {
      schedulePinToBottom();
    }
  }, [cancelFocusWork, cancelPinFrame, clearFocusHighlight, focus?.messageId, focus?.nonce, focusVisibleKeys, followKey, noteScrollWritten, restoreAnchor?.nonce, restoreAnchor?.offsetInRow, restoreAnchor?.rowId, rows.length, schedulePinToBottom, followsNow, virtualizer]);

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
        if (!stickToBottom) {
          return;
        }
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
                data-row-id={row.id}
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
