/** One unsent composer draft as the window keeps it (renderer/app/composer-draft-store.ts). */
export interface ComposerDraftEntry {
  key: string;
  value: unknown;
}

/** What one window tells the others of a draft. */
export type SharedDraft = ComposerDraftEntry | { key: string; remove: true };

/** A change to one draft: its new value, or `remove` for an emptied draft.
 *  `browser`, from an Electron 31 window: IndexedDB took this change too
 *  (`committed`), or holds a value of this draft the profile has not heard
 *  of (`unknown`: a write there whose profile write failed or never went).
 *  `unseen`: made before the window showed the saved drafts, so it may
 *  replace one the User never saw; the composer's saved version is kept
 *  aside whole, once per page (its id). */
export type ComposerDraftWrite = SharedDraft & { browser?: DraftBrowserState; unseen?: string };

export type DraftBrowserState = "committed" | "unknown";

/** What an Electron 31 window read from its IndexedDB before the profile's
 *  drafts are loaded: every row (the generation mark and values kept aside
 *  too), or that it could not be read. */
export type BrowserDraftSnapshot = { entries: ComposerDraftEntry[] } | { unreadable: true };

export interface LoadedComposerDrafts {
  /** The drafts to show, both copies settled (main/services/composerDraftMerge.ts). */
  drafts: ComposerDraftEntry[];
  /** For an Electron 31 window: the changes that make its IndexedDB match. */
  browserWrites: ComposerDraftWrite[];
  /** Drafts whose IndexedDB value is in no other place and not shown: the
   *  window moves it to a row of its own before it replaces it. */
  browserHeld: string[];
  /** Drafts whose IndexedDB value is in no other place but shown: the window
   *  may replace it knowingly, but for a composer changed before it showed
   *  the saved drafts (moved aside first, as `browserHeld`). */
  browserUnsaved: string[];
  /** For an Electron 31 window: whether the main process took its IndexedDB
   *  snapshot as read; one it did not, the window must not change. */
  browserRead: boolean;
}
