import { useCallback, useMemo, useSyncExternalStore } from "react";

import { openAwaitingIds, withFoldPressed, type CardFoldChoice, type ChatAwaitingItem } from "../../../shared/awaitingItems";
import type { ChatMessage } from "../../../shared/types";

// What the User folded or opened by hand of the cards waiting above a
// composer, kept on this device (the User, 2026-12-26); the same card folds
// in its member's session and on the main timeline at once.
const FOLDS_KEY = "accordagents.chat.cardFolds.v1";
/** Cards kept; the oldest go first. */
const KEPT_MAX = 200;

let folds: ReadonlyMap<string, CardFoldChoice> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function read(): ReadonlyMap<string, CardFoldChoice> {
  if (!folds) {
    try {
      const kept = JSON.parse(globalThis.localStorage?.getItem(FOLDS_KEY) ?? "[]") as unknown;
      folds = new Map(Array.isArray(kept) ? kept as Array<[string, CardFoldChoice]> : []);
    } catch {
      folds = new Map();
    }
  }
  return folds;
}

function write(next: ReadonlyMap<string, CardFoldChoice>): void {
  folds = new Map([...next].slice(-KEPT_MAX));
  try {
    globalThis.localStorage?.setItem(FOLDS_KEY, JSON.stringify([...folds]));
  } catch {
    // A full or blocked storage only forgets the choice after a restart.
  }
  for (const listener of listeners) listener();
}

/** Which of these cards stand open here, and her press on one's caret or line. */
export function useAwaitingFolds(items: readonly ChatAwaitingItem[], messages: readonly ChatMessage[]): { open: ReadonlySet<string>; toggle: (id: string) => void } {
  const choices = useSyncExternalStore(subscribe, read);
  const open = useMemo(() => openAwaitingIds(items, messages, choices), [items, messages, choices]);
  const toggle = useCallback((id: string) => write(withFoldPressed(id, items, messages, read())), [items, messages]);
  return { open, toggle };
}

/** Opens a card the board's Open in chat leads to. */
export function openCardFold(id: string, messages: readonly ChatMessage[]): void {
  const after = messages.at(-1)?.id;
  write(new Map(read()).set(id, { open: true, ...(after ? { after } : {}) }));
}
