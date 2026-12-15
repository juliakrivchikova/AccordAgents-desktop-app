/** One unsent composer draft as the window keeps it (renderer/app/composer-draft-store.ts). */
export interface ComposerDraftEntry {
  key: string;
  value: unknown;
}

/** A change to one draft: its new value, or `remove` for an emptied draft.
 *  `browser`, from an Electron 31 window: IndexedDB took this change too
 *  (`committed`), or holds a value of this draft the profile has not heard
 *  of (`unknown`: a write there whose profile write failed or never went).
 *  `unseen`: made before the window showed the saved drafts, so it may
 *  replace one the User never saw; that one is kept aside. */
export type ComposerDraftWrite = (ComposerDraftEntry | { key: string; remove: true }) & { browser?: DraftBrowserState; unseen?: true };

export type DraftBrowserState = "committed" | "unknown";

/** What an Electron 31 window read from its IndexedDB before the profile's
 *  drafts are loaded: every row (the generation mark too), or that it could
 *  not be read. */
export type BrowserDraftSnapshot = { entries: ComposerDraftEntry[] } | { unreadable: true };

export interface LoadedComposerDrafts {
  /** The drafts to show, both copies settled (main/services/composerDraftMerge.ts). */
  drafts: ComposerDraftEntry[];
  /** For an Electron 31 window: the changes that make its IndexedDB match. */
  browserWrites: ComposerDraftWrite[];
  /** Drafts whose IndexedDB value is in no other copy yet: the window leaves
   *  it as it is (its changes of them go to the profile only). */
  browserHeld: string[];
}
