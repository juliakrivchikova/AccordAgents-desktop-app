/** One unsent composer draft as the window keeps it (renderer/app/composer-draft-store.ts). */
export interface ComposerDraftEntry {
  key: string;
  value: unknown;
}

/** A change to one draft: its new value, or `remove` for an emptied draft. */
export type ComposerDraftWrite = ComposerDraftEntry | { key: string; remove: true };

/** What an Electron 31 window read from its IndexedDB before the profile's
 *  drafts are loaded: every row (the generation mark too), or that it could
 *  not be read. */
export type BrowserDraftSnapshot = { entries: ComposerDraftEntry[] } | { unreadable: true };

export interface LoadedComposerDrafts {
  /** The drafts to show, both copies settled (main/services/composerDraftMerge.ts). */
  drafts: ComposerDraftEntry[];
  /** For an Electron 31 window: the changes that make its IndexedDB match. */
  browserWrites: ComposerDraftWrite[];
}
