import * as React from "react";
import { TERMINAL_PANEL_MIN_HEIGHT } from "./use-terminal-panel";

/** The share of the workspace the panel may take when dragged up. */
const MAX_HEIGHT_SHARE = 0.75;

/**
 * Pointer-drag vertical resize for the terminal panel: tracks drag height
 * locally until pointerup, cancels cleanly on pointercancel, and always
 * detaches window listeners on unmount so no pointermove listener leaks.
 */
export function useTerminalPanelResize(
  panelRef: React.RefObject<HTMLElement>,
  setHeight: (height: number) => void
): {
  resizing: boolean;
  dragHeight: number | undefined;
  startResize: (event: React.PointerEvent<HTMLDivElement>) => void;
} {
  const detachResizeRef = React.useRef<(() => void) | undefined>();
  const [resizing, setResizing] = React.useState(false);
  const [dragHeight, setDragHeight] = React.useState<number>();

  React.useEffect(() => () => {
    detachResizeRef.current?.();
  }, []);

  const startResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    const panel = panelRef.current;
    const workspace = panel?.parentElement;
    if (!panel || !workspace) return;
    detachResizeRef.current?.();
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setResizing(true);
    const bottom = panel.getBoundingClientRect().bottom;
    const maxHeight = Math.max(TERMINAL_PANEL_MIN_HEIGHT, workspace.getBoundingClientRect().height * MAX_HEIGHT_SHARE);
    let latest: number | undefined;
    const move = (moveEvent: PointerEvent): void => {
      latest = Math.max(TERMINAL_PANEL_MIN_HEIGHT, Math.min(maxHeight, bottom - moveEvent.clientY));
      setDragHeight(latest);
    };
    const detach = (): void => {
      detachResizeRef.current = undefined;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
    };
    const handlePointerUp = (): void => {
      detach();
      setResizing(false);
      setDragHeight(undefined);
      if (latest !== undefined) setHeight(latest);
    };
    const handlePointerCancel = (): void => {
      detach();
      setResizing(false);
      setDragHeight(undefined);
    };
    detachResizeRef.current = detach;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", handlePointerUp, { once: true });
    window.addEventListener("pointercancel", handlePointerCancel, { once: true });
  };

  return { resizing, dragHeight, startResize };
}
