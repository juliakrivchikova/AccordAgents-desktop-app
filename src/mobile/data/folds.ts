import { createStore, type ReadableStore } from "./store";

/** What she folded and unfolded. */
export interface Folds {
  /** What stands open in the chats by its id, since the app started: a row that is drawn anew finds itself as she left it. */
  opened: ReadableStore<Readonly<Record<string, boolean>>>;
  toggle(id: string): void;
}

export const createFolds = (): Folds => {
  const opened = createStore<Readonly<Record<string, boolean>>>({});
  return { opened, toggle: (id) => opened.set({ ...opened.get(), [id]: !opened.get()[id] }) };
};
