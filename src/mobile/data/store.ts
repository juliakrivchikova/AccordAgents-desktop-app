import { useRef, useSyncExternalStore } from "react";

/** A value the whole app shares, which screens read with `useStore`. */
export interface ReadableStore<T> {
  get(): T;
  /** Calls back after every change; returns how to stop. */
  subscribe(listener: () => void): () => void;
}

export interface Store<T> extends ReadableStore<T> {
  set(next: T): void;
}

export const createStore = <T>(initial: T): Store<T> => {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
};

/** A value worked out of other stores, anew only after one of them changed, and with its unchanged parts being the same objects. */
export const derive = <T>(sources: ReadonlyArray<ReadableStore<unknown>>, compute: () => T): ReadableStore<T> => {
  let last: { from: unknown[]; value: T } | undefined;
  const get = (): T => {
    const from = sources.map((source) => source.get());
    if (!last || from.some((value, index) => !Object.is(value, last?.from[index]))) last = { from, value: keepSame(last?.value, compute()) };
    return last.value;
  };
  return {
    get,
    subscribe: (listener) => {
      let known = get();
      const stops = sources.map((source) => source.subscribe(() => {
        const now = get();
        if (Object.is(now, known)) return;
        known = now;
        listener();
      }));
      return () => stops.forEach((stop) => stop());
    }
  };
};

/**
 * The part of a store a component draws. It draws again only when that part
 * changed: `select` may build a new object each time, one equal to the last
 * is given back as the last.
 */
export function useStore<T>(store: ReadableStore<T>): T;
export function useStore<T, S>(store: ReadableStore<T>, select: (value: T) => S): S;
export function useStore<T, S>(store: ReadableStore<T>, select?: (value: T) => S): T | S {
  const last = useRef<{ from: T; select: typeof select; value: T | S }>();
  return useSyncExternalStore(store.subscribe, () => {
    const from = store.get();
    // React asks several times for one drawing, and must be given the same.
    if (!last.current || !Object.is(last.current.from, from) || last.current.select !== select) {
      last.current = { from, select, value: select ? keepSame(last.current?.value, select(from)) : from };
    }
    return last.current.value;
  });
}

/** What was last there. The stores of the open chat say nothing of the one it was opened over, whose screen still stands. */
export const useLast = <T>(value: T | undefined): T | undefined => {
  const last = useRef(value);
  if (value !== undefined) last.current = value;
  return last.current;
};

/**
 * `next`, with everything in it that equals its counterpart in `last` being
 * that very object: a row that did not change stays the same row, and is not
 * drawn again. Items of a list that carry an id are matched by it.
 */
export const keepSame = <T>(last: unknown, next: T): T => {
  if (Object.is(last, next)) return next;
  if (Array.isArray(last) && Array.isArray(next)) {
    const byId = new Map(last.map((item: unknown) => [idOf(item), item]));
    const kept = next.map((item: unknown, index) => keepSame(idOf(item) === undefined ? last[index] : byId.get(idOf(item)), item));
    return kept.length === last.length && kept.every((item, index) => Object.is(item, last[index])) ? last as T : kept as T;
  }
  if (isPlain(last) && isPlain(next)) {
    const keys = Object.keys(next);
    const kept = Object.fromEntries(keys.map((key) => [key, keepSame(last[key], next[key])]));
    return keys.length === Object.keys(last).length && keys.every((key) => key in last && Object.is(kept[key], last[key])) ? last as T : kept as T;
  }
  return next;
};

const idOf = (item: unknown): unknown => isPlain(item) ? item.id : undefined;

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
