import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

export type PanelMotion = "opening" | "closing";

/** The slides' lengths: --ui-duration-slow and --ui-duration-base (app-theme.css).
 *  Kept here as well: a built app's CSS says them in seconds (".2s"). */
export const PANEL_MOTION_MS: Record<PanelMotion, number> = { opening: 200, closing: 160 };

export const prefersReducedMotion = (): boolean =>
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

/** What slides out, among the view's own children (layout.css, board.css). */
const SIDE_PANELS = ":scope > :is(.chat-thread-panel, .artifacts-panel, .tasks-board-drawer)";

interface SidePanel {
  /** The element whose child the panel is. */
  view: RefObject<HTMLElement>;
  content: ReactNode | null;
  scope: string | undefined;
  /** False for a panel that cannot fade (the browser's page is a native view
   *  over the window): closed, it goes at once. */
  slidesOut?: boolean;
}

/**
 * The right side of a view moves as the left sidebar does (the User,
 * 2026-11-26): opened, it slides in and fades in; closed, what it showed
 * stays while it slides out over the content, then goes. Switching from one
 * panel to another while the side is open does not move it.
 */
export function useSidePanelMotion({ view, content, scope, slidesOut = true }: SidePanel): { content: ReactNode | null; motion?: PanelMotion } {
  const shown = content !== null;
  const lastShown = useRef({ content, slidesOut });
  const moving = usePanelMotion(shown, scope);
  const motion = moving === "closing" && !lastShown.current.slidesOut ? undefined : moving;
  const leaving = motion === "closing";
  useLayoutEffect(() => {
    if (shown) lastShown.current = { content, slidesOut };
    // Kept only while it slides out: once gone, nothing of it is held.
    else if (!leaving) lastShown.current = { content: null, slidesOut: false };
  });
  // Leaving, it takes no clicks, keys or focus: what is typed next is not
  // its composer's. Set here, once for every panel the side shows.
  useLayoutEffect(() => {
    if (!leaving) return undefined;
    const panels = [...view.current?.querySelectorAll(SIDE_PANELS) ?? []];
    for (const panel of panels) panel.setAttribute("inert", "");
    return () => { for (const panel of panels) panel.removeAttribute("inert"); };
  }, [leaving, view]);
  return { content: shown ? content : leaving ? lastShown.current.content : null, motion };
}
