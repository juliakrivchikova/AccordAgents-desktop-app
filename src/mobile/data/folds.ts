import type { PieceViews } from "../../shared/foldedPieces";
import { isRecord, list, name } from "../protocol/read";
import type { LocalStore } from "../storage/local";
import { createStore, type ReadableStore } from "./store";

/** What she folded and unfolded. */
export interface Folds {
  /** What stands open in the chats by its id, since the app started: a row that is drawn anew finds itself as she left it. */
  opened: ReadableStore<Readonly<Record<string, boolean>>>;
  toggle(id: string): void;
  /** By chat, the Accord above its composer that she folded to its first line. A newer one of the chat stands open again. */
  foldedAccords: ReadableStore<Readonly<Record<string, unknown>>>;
  foldAccord(conversationId: string, launchId: string, folded: boolean): void;
  /** The closed groups of the list of chats, by key, kept until she opens them again. */
  groups: ReadableStore<readonly string[]>;
  toggleGroup(key: string): void;
  /** How she left the approved text of her papers, kept too. */
  pieces: ReadableStore<PieceViews>;
  keepPieces(change: (views: PieceViews) => PieceViews): void;
}

export const createFolds = (local: LocalStore): Folds => {
  const kept = local.read("accordDock");
  const dock = isRecord(kept) ? kept : {};
  const opened = createStore<Readonly<Record<string, boolean>>>({});
  const foldedAccords = createStore<Readonly<Record<string, unknown>>>(isRecord(dock.folded) ? dock.folded : {});
  const views = local.read("lockedPieces");
  const pieces = createStore<PieceViews>(isRecord(views) ? views as PieceViews : {});
  const groups = createStore<readonly string[]>(list(name)(local.read("foldedGroups")) ?? []);
  return {
    opened,
    toggle: (id) => opened.set({ ...opened.get(), [id]: !opened.get()[id] }),
    foldedAccords,
    foldAccord: (conversationId, launchId, folded) => {
      foldedAccords.set({ ...foldedAccords.get(), [conversationId]: folded ? launchId : undefined });
      local.write("accordDock", { ...dock, folded: foldedAccords.get() });
    },
    groups,
    toggleGroup: (key) => {
      const folded = groups.get();
      const next = folded.includes(key) ? folded.filter((one) => one !== key) : [...folded, key];
      groups.set(next);
      local.write("foldedGroups", next);
    },
    pieces,
    keepPieces: (change) => {
      pieces.set(change(pieces.get()));
      local.write("lockedPieces", pieces.get());
    }
  };
};
