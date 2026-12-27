import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";

import {
  CHAT_SIDE_PANEL_MIN_WIDTH,
  CHAT_THREAD_DEFAULT_WIDTH,
  chatMainMinWidth,
  chatSidePanelWidthLimits,
  clampChatSidePanelWidth,
  readStoredSidePanelWidth,
  writeStoredSidePanelWidth
} from "../../lib/chat-split-sizing";

export interface SharedSidePanelResize {
  width: number;
  isResizing: boolean;
  limits: { min: number; max: number };
  startResize: (event: ReactPointerEvent<HTMLDivElement>) => void;
  resizeWithKeyboard: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  resetWidth: () => void;
}

/** The width of the app's right side panel (the chat's thread, member,
 *  Accord and task panels; the task board's drawer): dragged by the User on
 *  its SidePanelResizer, clamped to the room its view (root) has while the
 *  panel is shown, and kept by the view while the panel is closed. */
export function useSidePanelWidth(
  root: () => HTMLElement | null,
  shown: boolean,
  defaultWidth = CHAT_THREAD_DEFAULT_WIDTH,
  storageKey?: string,
  minWidth = CHAT_SIDE_PANEL_MIN_WIDTH
): SharedSidePanelResize {
  const [width, setWidth] = useState(() => readStoredSidePanelWidth(storageKey, defaultWidth));
  // The width the User dragged to; shown clamped, so it returns with the room.
  const requestedWidthRef = useRef(width);
  const cleanupResizeRef = useRef<(() => void) | null>(null);
  const [limits, setLimits] = useState(() => chatSidePanelWidthLimits(window.innerWidth));
  const [isResizing, setIsResizing] = useState(false);

  useEffect(() => () => cleanupResizeRef.current?.(), []);

  function currentLimits(): { min: number; max: number } {
    const view = root();
    const containerWidth = view?.getBoundingClientRect().width ?? window.innerWidth;
    return chatSidePanelWidthLimits(containerWidth, {
      reserveWidth: 1,
      minWidth,
      mainMinWidth: chatMainMinWidth(view)
    });
  }

  function applyWidth(nextWidth: number, persist: boolean): void {
    const nextLimits = currentLimits();
    setLimits((current) => (current.min === nextLimits.min && current.max === nextLimits.max ? current : nextLimits));
    requestedWidthRef.current = clampChatSidePanelWidth(nextWidth, nextLimits);
    setWidth(requestedWidthRef.current);
    if (persist) {
      writeStoredSidePanelWidth(storageKey, requestedWidthRef.current);
    }
  }

  function startResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const view = root();
    if (!view || cleanupResizeRef.current) {
      return;
    }
    const activePointerId = event.pointerId;
    event.preventDefault();
    event.currentTarget.setPointerCapture(activePointerId);
    setIsResizing(true);
    const rect = view.getBoundingClientRect();
    const nextLimits = currentLimits();
    setLimits(nextLimits);
    const move = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== activePointerId) return;
      requestedWidthRef.current = clampChatSidePanelWidth(Math.round(rect.right - moveEvent.clientX), nextLimits);
      setWidth(requestedWidthRef.current);
    };
    const stop = (): void => {
      setIsResizing(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      cleanupResizeRef.current = null;
      writeStoredSidePanelWidth(storageKey, requestedWidthRef.current);
    };
    const onPointerEnd = (endEvent: PointerEvent): void => {
      if (endEvent.pointerId !== activePointerId) return;
      stop();
    };
    cleanupResizeRef.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
  }

  function resizeWithKeyboard(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      applyWidth(width + 16, true);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      applyWidth(width - 16, true);
    } else if (event.key === "Home") {
      event.preventDefault();
      applyWidth(currentLimits().min, true);
    } else if (event.key === "End") {
      event.preventDefault();
      applyWidth(currentLimits().max, true);
    }
  }

  function resetWidth(): void {
    const nextLimits = currentLimits();
    setLimits((current) => (current.min === nextLimits.min && current.max === nextLimits.max ? current : nextLimits));
    requestedWidthRef.current = defaultWidth;
    setWidth(clampChatSidePanelWidth(defaultWidth, nextLimits));
    writeStoredSidePanelWidth(storageKey, defaultWidth);
  }

  useLayoutEffect(() => {
    const view = root();
    if (!view || !shown) {
      return undefined;
    }
    const clampCurrentWidth = (): void => {
      const nextLimits = chatSidePanelWidthLimits(view.getBoundingClientRect().width, {
        reserveWidth: 1,
        minWidth,
        mainMinWidth: chatMainMinWidth(view)
      });
      setLimits((current) => (current.min === nextLimits.min && current.max === nextLimits.max ? current : nextLimits));
      setWidth(clampChatSidePanelWidth(requestedWidthRef.current, nextLimits));
    };
    clampCurrentWidth();
    const resizeObserver = new ResizeObserver(clampCurrentWidth);
    resizeObserver.observe(view);
    window.addEventListener("resize", clampCurrentWidth);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", clampCurrentWidth);
    };
  }, [root, shown, minWidth]);

  return { width, isResizing, limits, startResize, resizeWithKeyboard, resetWidth };
}

interface SidePanelResizerProps {
  onStartResize: (event: ReactPointerEvent<HTMLDivElement>) => void;
  /** Says what it resizes and lets the focus on it: the arrow keys, Home and
   *  End move it, a double click puts the first width back. */
  controls?: { label: string; resize: Omit<SharedSidePanelResize, "startResize" | "isResizing"> };
}

/** The right side panel's edge the User drags to resize it (useSidePanelWidth):
 *  placed before the panel in its view, styled in chat-conversation/layout.css. */
export const SidePanelResizer = ({ onStartResize, controls }: SidePanelResizerProps): JSX.Element => (
  <div className="thread-resizer" role="separator" aria-orientation="vertical" onPointerDown={onStartResize}
    {...(controls ? {
      tabIndex: 0, "aria-label": controls.label,
      "aria-valuenow": controls.resize.width, "aria-valuemin": controls.resize.limits.min, "aria-valuemax": controls.resize.limits.max,
      onKeyDown: controls.resize.resizeWithKeyboard, onDoubleClick: controls.resize.resetWidth
    } : {})} />
);
