import type { ChatSlotPanel } from "./chat-right-panel-store";

/**
 * What each chat's side panel showed before, for its Back: the panel another
 * one took the place of comes back where it was scrolled. Kept for this window
 * only; closing the panel forgets it (chat-right-panel-store.ts).
 */

/** Where a panel's body was scrolled. */
export interface PanelScroll {
  top: number;
  /** The row at the top of a virtualized body, whose heights differ once drawn again.
   *  None for a session left at its end: opened again, it follows new messages. */
  anchor?: { rowId: string; offsetInRow: number };
}

interface PanelVisit {
  panel: ChatSlotPanel;
  scroll?: PanelScroll;
}

/** The scroll a panel Back brought back is put at, a new `nonce` for each Back. */
export interface PanelReturn {
  nonce: number;
  scroll?: PanelScroll;
}

const VISITS_MAX = 50;

const visitsByChat = new Map<string, PanelVisit[]>();
const returnByChat = new Map<string, PanelReturn>();
let returns = 0;
let shown: { conversationId: string; read: () => PanelScroll | undefined } | undefined;

/** The chat on screen says where its open panel is scrolled, read as another panel takes its place. */
export function readPanelScrollWith(conversationId: string, read: () => PanelScroll | undefined): () => void {
  const reader = { conversationId, read };
  shown = reader;
  return () => {
    if (shown === reader) shown = undefined;
  };
}

export function rememberPanelVisit(conversationId: string, panel: ChatSlotPanel): void {
  const scroll = shown?.conversationId === conversationId ? shown.read() : undefined;
  const visits = [...visitsByChat.get(conversationId) ?? [], { panel, ...(scroll ? { scroll } : {}) }];
  visitsByChat.set(conversationId, visits.slice(-VISITS_MAX));
  returnByChat.delete(conversationId);
}

export function hasPanelVisit(conversationId: string, accepts: (panel: ChatSlotPanel) => boolean): boolean {
  return visitsByChat.get(conversationId)?.some((visit) => accepts(visit.panel)) ?? false;
}

/** The last panel shown before that the chat's view can show, taken off; those over it go too. */
export function takePanelVisit(conversationId: string, accepts: (panel: ChatSlotPanel) => boolean): ChatSlotPanel | undefined {
  const visits = [...visitsByChat.get(conversationId) ?? []];
  let visit = visits.pop();
  while (visit && !accepts(visit.panel)) visit = visits.pop();
  visitsByChat.set(conversationId, visits);
  if (!visit) return undefined;
  returnByChat.set(conversationId, { nonce: ++returns, ...(visit.scroll ? { scroll: visit.scroll } : {}) });
  return visit.panel;
}

export function panelReturnOf(conversationId: string | undefined): PanelReturn | undefined {
  return conversationId ? returnByChat.get(conversationId) : undefined;
}

/** The window's Back brings the chat itself: its panel stands where it was scrolled (chat-reading-place.ts). */
export function returnPanelTo(conversationId: string, scroll: PanelScroll): void {
  returnByChat.set(conversationId, { nonce: ++returns, scroll });
}

/** The place Back came to is used once: the chat opened again later shows its panel as any chat does. */
export function forgetPanelReturn(conversationId: string): void {
  returnByChat.delete(conversationId);
}

export function forgetPanelVisits(conversationId: string): void {
  visitsByChat.delete(conversationId);
  returnByChat.delete(conversationId);
}

/** Tests: a restarted app remembers no visits. */
export function resetPanelVisitsForTests(): void {
  visitsByChat.clear();
  returnByChat.clear();
}
