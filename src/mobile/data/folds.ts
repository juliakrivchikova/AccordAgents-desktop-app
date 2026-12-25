import { list, name } from "../protocol/read";
import type { LocalStore } from "../storage/local";
import { createStore, type ReadableStore } from "./store";

/** What she has folded away, kept until she opens it again. */
export interface Folds {
  /** The closed groups of the list of chats, by key. */
  groups: ReadableStore<readonly string[]>;
  toggleGroup(key: string): void;
}

export const createFolds = (local: LocalStore): Folds => {
  const groups = createStore<readonly string[]>(list(name)(local.read("foldedGroups")) ?? []);
  return {
    groups,
    toggleGroup: (key) => {
      const folded = groups.get();
      const next = folded.includes(key) ? folded.filter((one) => one !== key) : [...folded, key];
      groups.set(next);
      local.write("foldedGroups", next);
    }
  };
};
