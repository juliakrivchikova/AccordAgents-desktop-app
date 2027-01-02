import { useSyncExternalStore } from "react";

/** Something the window keeps on this computer, the same for everything that shows it, in another window of the app too. */
export interface StoredValue<Value> {
  read: () => Value;
  write: (next: Value) => void;
  use: () => Value;
}

/** What another window wrote is read anew, by its key. */
const written = new Map<string, () => void>();
globalThis.window?.addEventListener?.("storage", ({ key }) => {
  if (key === null) written.forEach((forget) => forget());
  else written.get(key)?.();
});

/** `parse` makes the value of what was kept, or of nothing (`null`). */
export function storedValue<Value>(key: string, parse: (kept: unknown) => Value): StoredValue<Value> {
  const listeners = new Set<() => void>();
  let current: { value: Value } | undefined;
  const kept = (): unknown => {
    try {
      return JSON.parse(globalThis.localStorage?.getItem(key) ?? "null");
    } catch {
      return null;
    }
  };
  const read = (): Value => (current ??= { value: parse(kept()) }).value;
  const tell = (): void => { for (const listener of listeners) listener(); };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  written.set(key, () => {
    current = undefined;
    tell();
  });
  return {
    read,
    write: (value) => {
      current = { value };
      try {
        globalThis.localStorage?.setItem(key, JSON.stringify(value));
      } catch {
        // A full or blocked storage only forgets it after a restart.
      }
      tell();
    },
    use: () => useSyncExternalStore(subscribe, read)
  };
}
