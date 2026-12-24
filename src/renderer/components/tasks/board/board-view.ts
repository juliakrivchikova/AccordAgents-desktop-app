import { useCallback, useState } from "react";

/** How the User looks at the board on this computer: the order of the cards
 *  in a column, how close they stand, and what a card shows. Never the
 *  board's own settings, which everyone sees. */
export const BOARD_ORDERS = { priority: "Priority", activity: "Agent activity", updated: "Last updated" } as const;
export type BoardOrder = keyof typeof BOARD_ORDERS;

export const CARD_PROPERTIES = { project: "Project", priority: "Priority", type: "Type", chat: "Chat", plan: "Plan", checklist: "Checklist" } as const;
export type CardProperty = keyof typeof CARD_PROPERTIES;
export const CARD_PROPERTY_IDS = Object.keys(CARD_PROPERTIES) as CardProperty[];

export interface BoardView {
  order: BoardOrder;
  compact: boolean;
  showEmpty: boolean;
  show: Record<CardProperty, boolean>;
  /** Fields of the board left off the cards (nameKey). */
  hiddenFields: string[];
}

/** The cards go by priority (the User, 2026-12-24). A chat's name stays off
 *  them: it is in the task. */
export const DEFAULT_VIEW: BoardView = {
  order: "priority", compact: false, showEmpty: true,
  show: { project: true, priority: true, type: true, chat: false, plan: true, checklist: true },
  hiddenFields: []
};

const KEY = "accordagents.tasks.boardView.v1";

export function isDefaultView(view: BoardView): boolean {
  return view.order === DEFAULT_VIEW.order && view.compact === DEFAULT_VIEW.compact && view.showEmpty === DEFAULT_VIEW.showEmpty
    && view.hiddenFields.length === 0 && CARD_PROPERTY_IDS.every((id) => view.show[id] === DEFAULT_VIEW.show[id]);
}

/** A view as kept, whatever was stored. */
export function keptView(raw: unknown): BoardView {
  if (!raw || typeof raw !== "object") return DEFAULT_VIEW;
  const kept = raw as Partial<Record<keyof BoardView, unknown>>;
  const shown = (kept.show && typeof kept.show === "object" ? kept.show : {}) as Partial<Record<CardProperty, unknown>>;
  const show = { ...DEFAULT_VIEW.show };
  for (const id of CARD_PROPERTY_IDS) {
    const value = shown[id];
    if (typeof value === "boolean") show[id] = value;
  }
  return {
    order: typeof kept.order === "string" && Object.keys(BOARD_ORDERS).includes(kept.order) ? kept.order as BoardOrder : DEFAULT_VIEW.order,
    compact: kept.compact === true,
    showEmpty: kept.showEmpty !== false,
    show,
    hiddenFields: Array.isArray(kept.hiddenFields) ? kept.hiddenFields.filter((name): name is string => typeof name === "string") : []
  };
}

function readView(): BoardView {
  try {
    return keptView(JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "null"));
  } catch {
    return DEFAULT_VIEW;
  }
}

export interface BoardViewState {
  view: BoardView;
  changeView: (patch: Partial<BoardView>) => void;
}

/** The view, remembered on this computer once it differs from the usual one. */
export function useBoardView(): BoardViewState {
  const [view, setView] = useState(readView);
  const changeView = useCallback((patch: Partial<BoardView>) => {
    const next = { ...view, ...patch };
    setView(next);
    try {
      if (isDefaultView(next)) globalThis.localStorage?.removeItem(KEY);
      else globalThis.localStorage?.setItem(KEY, JSON.stringify(next));
    } catch {
      // Not kept: it holds until the window closes.
    }
  }, [view]);
  return { view, changeView };
}
