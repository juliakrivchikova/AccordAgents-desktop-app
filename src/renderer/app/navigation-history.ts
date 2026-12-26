import type { SettingsSection } from "../components/settings/settings-view";

/** A screen of the app's window. A chat's side panel is not one: it has its
 *  own Back (chat-panel-back.ts; the User, 2026-12-26). */
export type AppPlace =
  | { kind: "chat"; conversationId: string }
  | { kind: "new-chat" }
  | { kind: "settings"; section: SettingsSection };

/** The screens shown since the app started, and which of them is shown now. */
export interface NavigationHistory {
  places: readonly AppPlace[];
  index: number;
}

export type NavigationStep = -1 | 1;

export const EMPTY_HISTORY: NavigationHistory = { places: [], index: -1 };
const PLACES_MAX = 100;

export function placeKey(place: AppPlace): string {
  if (place.kind === "chat") return `chat:${place.conversationId}`;
  return place.kind === "settings" ? `settings:${place.section}` : place.kind;
}

function samePlace(left: AppPlace | undefined, right: AppPlace | undefined): boolean {
  return left !== undefined && right !== undefined && placeKey(left) === placeKey(right);
}

/** A screen opened now: what was ahead is dropped, as in a browser. */
export function visitPlace(history: NavigationHistory, place: AppPlace): NavigationHistory {
  if (samePlace(history.places[history.index], place)) return history;
  const places = [...history.places.slice(0, history.index + 1), place].slice(-PLACES_MAX);
  return { places, index: places.length - 1 };
}

/** The nearest other screen that can still be opened (a deleted chat cannot), going from `from`. */
export function stepFrom(
  history: NavigationHistory,
  from: number,
  step: NavigationStep,
  reachable: (place: AppPlace) => boolean
): number | undefined {
  for (let index = from + step; index >= 0 && index < history.places.length; index += step) {
    const place = history.places[index]!;
    if (reachable(place) && !samePlace(place, history.places[from])) return index;
  }
  return undefined;
}

/**
 * The history once Back or Forward to `target` is over and `shown` is on
 * screen. A chat that did not open is dropped, so the next press goes past
 * it; another screen opened meanwhile is a new one.
 */
export function arriveAt(history: NavigationHistory, target: number, shown: AppPlace): NavigationHistory {
  const wanted = history.places[target];
  if (samePlace(wanted, shown)) return { ...history, index: target };
  if (!samePlace(history.places[history.index], shown)) return visitPlace(history, shown);
  if (wanted?.kind !== "chat") return history;
  return {
    places: history.places.filter((_, index) => index !== target),
    index: target < history.index ? history.index - 1 : history.index
  };
}
