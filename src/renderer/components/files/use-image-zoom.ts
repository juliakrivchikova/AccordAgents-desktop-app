import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP } from "./zoom";

/** Arrow keys move a zoomed image by this many pixels. */
const PAN_STEP = 40;

export interface ImageSize {
  width: number;
  height: number;
}

interface View {
  scale: number;
  x: number;
  y: number;
  /** Fitted to the frame; follows its size until the User zooms. */
  fit: boolean;
}

const FITTED: View = { scale: 1, x: 0, y: 0, fit: true };

function clampScale(scale: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));
}

function centered(frame: DOMRect, natural: ImageSize, scale: number, fit: boolean): View {
  return { scale, x: (frame.width - natural.width * scale) / 2, y: (frame.height - natural.height * scale) / 2, fit };
}

export interface ImageZoom {
  frameRef: RefObject<HTMLDivElement>;
  scale: number;
  percent: number;
  fitted: boolean;
  zoomIn: () => void;
  zoomOut: () => void;
  showFitted: () => void;
  showActualSize: () => void;
  /** Whether part of the image is outside the frame. */
  overflows: () => boolean;
  onKeyDown: (event: KeyboardEvent) => void;
  onDoubleClick: () => void;
  dragHandlers: {
    onPointerDown: (event: PointerEvent) => void;
    onPointerMove: (event: PointerEvent) => void;
    onPointerUp: (event: PointerEvent) => void;
    onPointerCancel: () => void;
  };
  imageStyle: CSSProperties;
}

/**
 * An image's place and size in its frame. It starts fitted. The wheel and a
 * trackpad pinch zoom around the pointer; dragging moves the image; a double
 * click switches between fitted and 100%. From the keyboard: + and - zoom, 0
 * fits, the arrow keys move the image.
 */
export function useImageZoom({ src, natural, sideInset = 0 }: {
  src: string | undefined;
  /** The image's own size, once it is known. */
  natural: ImageSize | undefined;
  /** Kept free on the left and right of a fitted image. */
  sideInset?: number;
}): ImageZoom {
  const frameRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(FITTED);
  const drag = useRef<{ pointerId: number; startX: number; startY: number; x: number; y: number } | undefined>();

  const fitView = useCallback((): View | undefined => {
    const bounds = frameRef.current?.getBoundingClientRect();
    if (!bounds || !natural) return undefined;
    const scale = clampScale(Math.min(1, (bounds.width - 2 * sideInset) / natural.width, bounds.height / natural.height));
    return centered(bounds, natural, scale, true);
  }, [natural, sideInset]);

  const actualSize = useCallback((): View | undefined => {
    const bounds = frameRef.current?.getBoundingClientRect();
    return bounds && natural ? centered(bounds, natural, 1, false) : undefined;
  }, [natural]);

  // Another image starts fitted, before it is painted.
  useLayoutEffect(() => {
    setView(fitView() ?? FITTED);
  }, [fitView, src]);

  // Follow the frame's size while fitted.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const observer = new ResizeObserver(() => {
      setView((current) => (current.fit ? fitView() ?? current : current));
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [fitView]);

  const zoomAt = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const bounds = frameRef.current?.getBoundingClientRect();
    if (!bounds || !natural) return;
    const px = clientX === undefined ? bounds.width / 2 : clientX - bounds.left;
    const py = clientY === undefined ? bounds.height / 2 : clientY - bounds.top;
    setView((current) => {
      const scale = clampScale(current.scale * factor);
      const ratio = scale / current.scale;
      return { scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio, fit: false };
    });
  }, [natural]);

  // A non-passive listener, so the wheel zooms the image instead of scrolling the page.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      // A pinch arrives as a wheel with ctrlKey and small deltas; scale it up to feel the same.
      const delta = event.ctrlKey ? event.deltaY * 3 : event.deltaY;
      zoomAt(Math.exp(-delta / 300), event.clientX, event.clientY);
    };
    frame.addEventListener("wheel", onWheel, { passive: false });
    return () => frame.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  const show = (next: View | undefined): void => {
    if (next) setView(next);
  };

  return {
    frameRef,
    scale: view.scale,
    percent: Math.round(view.scale * 100),
    fitted: view.fit,
    zoomIn: () => zoomAt(ZOOM_STEP),
    zoomOut: () => zoomAt(1 / ZOOM_STEP),
    showFitted: () => show(fitView()),
    showActualSize: () => show(actualSize()),
    overflows: () => {
      const bounds = frameRef.current?.getBoundingClientRect();
      return Boolean(bounds && natural && !view.fit && (natural.width * view.scale > bounds.width || natural.height * view.scale > bounds.height));
    },
    onKeyDown: (event) => {
      const pan: Record<string, [number, number]> = {
        ArrowLeft: [PAN_STEP, 0], ArrowRight: [-PAN_STEP, 0], ArrowUp: [0, PAN_STEP], ArrowDown: [0, -PAN_STEP]
      };
      if (event.key === "+" || event.key === "=") zoomAt(ZOOM_STEP);
      else if (event.key === "-") zoomAt(1 / ZOOM_STEP);
      else if (event.key === "0") show(fitView());
      else if (pan[event.key]) {
        const [dx, dy] = pan[event.key];
        setView((value) => ({ ...value, x: value.x + dx, y: value.y + dy, fit: false }));
      } else return;
      event.preventDefault();
    },
    onDoubleClick: () => show(view.fit ? actualSize() : fitView()),
    dragHandlers: {
      onPointerDown: (event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: view.x, y: view.y };
      },
      onPointerMove: (event) => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        setView((value) => ({ ...value, x: current.x + event.clientX - current.startX, y: current.y + event.clientY - current.startY, fit: false }));
      },
      onPointerUp: (event) => {
        if (drag.current?.pointerId === event.pointerId) drag.current = undefined;
      },
      onPointerCancel: () => { drag.current = undefined; }
    },
    imageStyle: {
      width: natural ? natural.width * view.scale : undefined,
      height: natural ? natural.height * view.scale : undefined,
      transform: `translate(${view.x}px, ${view.y}px)`,
      visibility: natural ? "visible" : "hidden"
    }
  };
}
