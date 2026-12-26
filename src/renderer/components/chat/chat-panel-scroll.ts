import type { PanelScroll } from "./chat-panel-back";
import { capturePanelScrollAnchor, panelAnchorDrift } from "./chat-virtual-panel-helpers";

/** What scrolls in each of the side panel's views: a session, a list, an artifact, a file, a review, the project tree. */
const PANEL_BODIES = [
  ".chat-thread-body", ".artifact-content-markdown", ".artifact-detail", ".artifacts-panel-body", ".file-code-editor .cm-scroller", ".file-markdown-preview",
  ".file-csv-scroll", ".file-pdf-container", ".file-review-files", ".file-recorded-change", ".pt-tree"
].join(",");
const AT_END_PX = 8;
/** How long a view that is still being read may take to grow to the place it was left at. */
const RETURN_MS = 1500;
/** Frames the place must hold: a view that lands at a line of its own does so once drawn. */
const HELD_FRAMES = 4;
const USER_MOVES = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

function panelBody(chat: HTMLElement | null): HTMLElement | undefined {
  // An artifact still being read leaves the one before it on show: that scroll is not its own.
  const panel = chat?.querySelector<HTMLElement>(":is(.chat-thread-panel, .artifacts-panel:not([data-loading]))");
  const bodies = panel ? Array.from(panel.querySelectorAll<HTMLElement>(PANEL_BODIES)) : [];
  return bodies.find((body) => body.scrollHeight > body.clientHeight + 1) ?? bodies[0];
}

/** Where the open panel is scrolled now. */
export function readPanelScroll(chat: HTMLElement | null): PanelScroll | undefined {
  const body = panelBody(chat);
  if (!body) return undefined;
  const follows = body.classList.contains("chat-member-session-body")
    && body.scrollHeight - body.scrollTop - body.clientHeight < AT_END_PX;
  const anchor = body.classList.contains("virtual-timeline") && !follows ? capturePanelScrollAnchor(body) : undefined;
  return { top: body.scrollTop, ...(anchor ? { anchor } : {}) };
}

/** Puts the panel Back brought at the place it was left at, once its content
 *  reaches that far; the User's own scroll ends it. A virtualized session
 *  opens near its anchor row by itself; the row is then held in its place
 *  while those around it are measured and their pictures come. */
export function putPanelScroll(chat: () => HTMLElement | null, { top, anchor }: PanelScroll): () => void {
  const until = performance.now() + RETURN_MS;
  let frame = 0;
  let held = 0;
  const stop = (): void => {
    window.cancelAnimationFrame(frame);
    for (const move of USER_MOVES) window.removeEventListener(move, stop, true);
  };
  const put = (): void => {
    const body = panelBody(chat());
    const late = performance.now() > until;
    if (body?.classList.contains("virtual-timeline")) {
      if (!anchor) return stop();
      const drift = panelAnchorDrift(body, anchor);
      if (Math.abs(drift) >= 1) body.scrollTop += drift;
    } else if (body && (late || body.scrollHeight - body.clientHeight >= top - 1)) {
      held = Math.abs(body.scrollTop - top) <= 1 ? held + 1 : 0;
      if (held === 0) body.scrollTop = top;
    }
    if (late || held >= HELD_FRAMES) return stop();
    frame = window.requestAnimationFrame(put);
  };
  for (const move of USER_MOVES) window.addEventListener(move, stop, { capture: true, passive: true });
  put();
  return stop;
}
