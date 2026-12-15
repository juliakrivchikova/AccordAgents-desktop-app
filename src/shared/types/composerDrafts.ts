/** One unsent composer draft as the window keeps it (renderer/app/composer-draft-store.ts). */
export interface ComposerDraftEntry {
  key: string;
  value: unknown;
}

/** A change to one draft: its new value, or `remove` for an emptied draft. */
export type ComposerDraftWrite = ComposerDraftEntry | { key: string; remove: true };

/**
 * Which copy of the drafts is current, as the build that ran last left it:
 * `indexeddb` (an Electron 31 build: its IndexedDB, the profile's files copy
 * it), `files` (a newer Electron: the files; IndexedDB is stale or gone), or
 * `files-importing` (a newer Electron began copying IndexedDB and may have
 * changed its format: the files count, and the copy is done again).
 */
export type ComposerDraftOwner = "indexeddb" | "files" | "files-importing";

export interface StoredComposerDrafts {
  drafts: ComposerDraftEntry[];
  owner?: ComposerDraftOwner;
  /** This build's IndexedDB is the one older stables read (Electron 31):
   *  every draft is written there too. */
  browserStorePrimary: boolean;
}
