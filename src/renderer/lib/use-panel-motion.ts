import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type PanelMotion = "opening" | "closing";

/** The slides' lengths: --ui-duration-slow and --ui-duration-base (app-theme.css). */
const PANEL_MOTION_MS: Record<PanelMotion, number> = { opening: 200, closing: 160 };

const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * How a panel at the side of the content moves (styled where the panel is):
 * the layout changes once, at once, and the panel slides over it. While
 * "closing" its owner keeps it on screen. It moves only when it is opened or
 * closed where it is: with another `scope` (the project it belongs to), or
 * with none yet (still being restored), it stands or goes at once.
 */
export function usePanelMotion(shown: boolean, scope: string | undefined): PanelMotion | undefined {
  const [state, setState] = useState<{ shown: boolean; scope: string | undefined; motion?: PanelMotion }>({ shown, scope });
  if (state.shown !== shown || state.scope !== scope) {
    const moves = scope !== undefined && state.scope === scope && !prefersReducedMotion();
    setState({ shown, scope, motion: moves ? (shown ? "opening" : "closing") : undefined });
  }
  useEffect(() => {
    if (!state.motion) return undefined;
    const timer = window.setTimeout(() => setState({ shown: state.shown, scope: state.scope }), PANEL_MOTION_MS[state.motion]);
    return () => window.clearTimeout(timer);
  }, [state]);
  return state.motion;
}

/**
 * The right side of a view moves as the left sidebar does (the User,
 * 2026-11-26): opened, it slides in and fades in; closed, what it showed
 * stays while it slides out over the content, then goes. Switching from one
 * panel to another while the side is open does not move it.
 */
export function useSidePanelMotion(content: ReactNode | null, scope: string | undefined): { content: ReactNode | null; motion?: PanelMotion } {
  const shown = content !== null;
  const lastShown = useRef<ReactNode | null>(content);
  const motion = usePanelMotion(shown, scope);
  useLayoutEffect(() => {
    // Kept only while it slides out: once gone, nothing of it is held.
    lastShown.current = shown ? content : motion === "closing" ? lastShown.current : null;
  });
  return { content: shown ? content : motion === "closing" ? lastShown.current : null, motion };
}
