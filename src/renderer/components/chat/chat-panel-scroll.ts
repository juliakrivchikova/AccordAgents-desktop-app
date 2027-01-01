import { holdPlace } from "../../lib/hold-place";
import type { PanelScroll } from "./chat-panel-back";
import { capturePanelScrollAnchor, panelAnchorDrift } from "./chat-virtual-panel-helpers";

/** What scrolls in each of the side panel's views: a session, a list, an artifact, a file, a review, the project tree. */
const PANEL_BODIES = [
  ".chat-thread-body", ".artifact-content-markdown", ".artifact-detail", ".artifacts-panel-body", ".file-code-editor .cm-scroller", ".file-markdown-preview",
  ".file-csv-scroll", ".file-pdf-container", ".file-review-files", ".file-recorded-change", ".pt-tree"
].join(",");
const AT_END_PX = 8;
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

/** The rows a virtualized session has drawn: its messages on screen and a few around them. */
export function drawnPanelRows(chat: HTMLElement | null): string[] {
  return Array.from(panelBody(chat)?.querySelectorAll<HTMLElement>("[data-row-id]") ?? [], (row) => row.dataset.rowId!);
}

/** Puts the panel Back brought at the place it was left at, once its content
 *  reaches that far; the User's own scroll ends it. A virtualized session
 *  opens near its anchor row by itself; the row is then held in its place
 *  while those around it are measured and their pictures come. */
export function putPanelScroll(chat: () => HTMLElement | null, { top, anchor }: PanelScroll): () => void {
  return holdPlace((late) => {
    const body = panelBody(chat());
    if (body?.classList.contains("virtual-timeline")) {
      if (!anchor) return "over";
      const drift = panelAnchorDrift(body, anchor);
      if (Math.abs(drift) >= 1) body.scrollTop += drift;
      return "moved";
    }
    if (!body || (!late && body.scrollHeight - body.clientHeight < top - 1)) return "moved";
    if (Math.abs(body.scrollTop - top) <= 1) return "held";
    body.scrollTop = top;
    return "moved";
  });
}
