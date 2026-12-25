import type { Database, StoreName, Transaction } from "./database";
import type { LocalStore } from "./local";

const KEYS: Partial<Record<StoreName, string>> = { outbox: "eventId", pages: "conversationId", sendFailures: "at" };

/** The phone's database in memory, for tests without a browser. `rows` is what is on the disk. */
export const memoryDatabase = (): Database & { rows(store: StoreName): Map<IDBValidKey, unknown> } => {
  const stores = new Map<StoreName, Map<IDBValidKey, unknown>>();
  const rows = (store: StoreName) => {
    const found = stores.get(store) ?? new Map<IDBValidKey, unknown>();
    stores.set(store, found);
    return found;
  };
  const transaction = {
    get: async (store, key) => structuredClone(rows(store).get(key)),
    all: async (store) => structuredClone([...rows(store).values()]),
    keys: async (store) => [...rows(store).keys()],
    put: (store, record) => void rows(store).set((record as unknown as Record<string, string>)[KEYS[store] ?? "key"] ?? "", structuredClone(record)),
    remove: (store, key) => void rows(store).delete(key),
    clear: (store) => rows(store as StoreName).clear()
  } as Transaction;
  return { rows, read: async (_stores, work) => work(transaction), write: async (_stores, work) => work(transaction) };
};

export const memoryLocal = (kept: Partial<Record<Parameters<LocalStore["read"]>[0], unknown>> = {}): LocalStore & { kept: typeof kept } => ({
  kept,
  read: (name) => kept[name],
  write: (name, value) => {
    kept[name] = value;
    return true;
  },
  remove: (name) => void delete kept[name],
  clear: () => (Object.keys(kept) as Array<keyof typeof kept>).filter((name) => name !== "pairing").forEach((name) => delete kept[name])
});

/** Waits until all that is ready to go on has gone on. */
export const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
