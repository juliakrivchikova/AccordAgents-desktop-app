import { watch as fsWatch } from "node:fs";
import path from "node:path";

import { diffProjectTreeEntries } from "../../../shared/projectTree";
import type { ProjectTreeEntry } from "../../../shared/types";

/** Events of one folder are taken together; the folder is read once after the last. */
export const FOLDER_WATCH_DEBOUNCE_MS = 150;
/** Most folders watched by the system at once; past it, folders are re-read on refresh only. */
export const FOLDER_WATCH_LIMIT = 256;

export interface FolderTarget {
  /** The project folder's real path. */
  root: string;
  /** Relative to the project, "/" between parts. */
  dir: string;
  absoluteDir: string;
}

export interface FolderChange extends FolderTarget {
  added: ProjectTreeEntry[];
  removed: string[];
  total: number;
  gone?: boolean;
}

export type WatchFolder = (absoluteDir: string, onEvent: () => void) => { close(): void };

export interface FolderWatchersOptions {
  read: (target: FolderTarget) => Promise<ProjectTreeEntry[]>;
  emit: (change: FolderChange) => void;
  /** Something moved in a folder of this project (a file written counts too). */
  onActivity?: (root: string) => void;
  watch?: WatchFolder;
  debounceMs?: number;
  limit?: number;
}

interface WatchedFolder {
  target: FolderTarget;
  refs: number;
  watcher?: { close(): void };
  /** The folder as the window last got it: every change is measured from here. */
  entries?: ProjectTreeEntry[];
  timer?: NodeJS.Timeout;
  checking?: Promise<void>;
  checkAgain?: boolean;
  gone?: boolean;
}

/**
 * A folder that is removed ends its watch, reported once. Node 20 reports it as
 * an error and closes the watch; newer Node on Windows names the folder itself
 * by its absolute path about 100,000 times a second, without end, so the watch
 * is closed at the first such name.
 */
export const watchFolderWithNode: WatchFolder = (absoluteDir, onEvent) => {
  const watcher = fsWatch(absoluteDir, { persistent: false }, (_event, name) => {
    if (name && path.isAbsolute(name)) watcher.close();
    onEvent();
  });
  watcher.on("error", () => onEvent());
  return watcher;
};

/**
 * The folders the project tree has open, each watched on its own (never the
 * whole project recursively: a build or an install under `node_modules`
 * would flood it). Opened folders are counted, so the same folder opened
 * twice is watched once and closed with its last close.
 */
export class FolderWatchers {
  private readonly folders = new Map<string, WatchedFolder>();
  private readonly watchFolder: WatchFolder;
  private readonly debounceMs: number;
  private readonly limit: number;
  private systemWatches = 0;

  constructor(private readonly options: FolderWatchersOptions) {
    this.watchFolder = options.watch ?? watchFolderWithNode;
    this.debounceMs = options.debounceMs ?? FOLDER_WATCH_DEBOUNCE_MS;
    this.limit = options.limit ?? FOLDER_WATCH_LIMIT;
  }

  /** Folders open now (with or without a system watch). */
  get size(): number {
    return this.folders.size;
  }

  /** System watches open now. */
  get watching(): number {
    return this.systemWatches;
  }

  /**
   * A folder's entries. With `open`, the folder is counted as open and watched
   * from now on, and what this returns is what later changes are measured from.
   */
  async list(target: FolderTarget, open: boolean): Promise<ProjectTreeEntry[]> {
    let folder = this.folders.get(target.absoluteDir);
    if (open) {
      if (!folder) {
        folder = { target, refs: 0 };
        this.folders.set(target.absoluteDir, folder);
      }
      folder.refs += 1;
      // Watched before it is read, so nothing changed during the read is missed.
      this.startWatch(folder);
    }
    if (!folder) return this.options.read(target);
    if (folder.checking) await folder.checking;
    if (folder.entries && !folder.gone) return folder.entries;
    const before = folder.entries;
    try {
      const entries = await this.options.read(target);
      if (this.folders.get(target.absoluteDir) !== folder) return entries;
      // A change read the folder while this read went on: that reading is the newer one.
      if (folder.entries === before) {
        folder.entries = entries;
        folder.gone = false;
      }
      return folder.entries ?? entries;
    } catch (error) {
      if (open) this.close(target.absoluteDir);
      throw error;
    }
  }

  close(absoluteDir: string): void {
    const folder = this.folders.get(absoluteDir);
    if (!folder) return;
    folder.refs -= 1;
    if (folder.refs > 0) return;
    this.drop(absoluteDir, folder);
  }

  /** Reads every open folder of a project again (the window came back: events may have been lost). */
  refresh(root: string): void {
    for (const folder of this.folders.values()) {
      if (folder.target.root === root) this.schedule(folder, 0);
    }
  }

  /** Closes every folder of one project, or of all of them. */
  closeAll(root?: string): void {
    for (const [absoluteDir, folder] of this.folders) {
      if (root === undefined || folder.target.root === root) this.drop(absoluteDir, folder);
    }
  }

  /** Whether any folder of this project is open. */
  hasRoot(root: string): boolean {
    for (const folder of this.folders.values()) {
      if (folder.target.root === root) return true;
    }
    return false;
  }

  private startWatch(folder: WatchedFolder): void {
    if (folder.watcher || this.systemWatches >= this.limit) return;
    try {
      folder.watcher = this.watchFolder(folder.target.absoluteDir, () => {
        this.options.onActivity?.(folder.target.root);
        this.schedule(folder, this.debounceMs);
      });
      this.systemWatches += 1;
    } catch {
      // Not watchable (gone, no permission): it is read again on refresh.
    }
  }

  private drop(absoluteDir: string, folder: WatchedFolder): void {
    if (folder.timer) clearTimeout(folder.timer);
    this.folders.delete(absoluteDir);
    this.stopWatch(folder);
  }

  private stopWatch(folder: WatchedFolder): void {
    if (!folder.watcher) return;
    folder.watcher.close();
    folder.watcher = undefined;
    this.systemWatches -= 1;
    // A watch freed goes to an open folder that had to do without one.
    for (const other of this.folders.values()) {
      if (this.systemWatches >= this.limit) break;
      if (!other.watcher && !other.gone) this.startWatch(other);
    }
  }

  private schedule(folder: WatchedFolder, delay: number): void {
    if (folder.timer) clearTimeout(folder.timer);
    folder.timer = setTimeout(() => {
      folder.timer = undefined;
      void this.check(folder);
    }, delay);
  }

  private async check(folder: WatchedFolder): Promise<void> {
    if (folder.checking) {
      folder.checkAgain = true;
      return;
    }
    folder.checking = this.compare(folder).finally(() => {
      folder.checking = undefined;
      if (folder.checkAgain && this.folders.get(folder.target.absoluteDir) === folder) {
        folder.checkAgain = false;
        void this.check(folder);
      }
    });
    await folder.checking;
  }

  private async compare(folder: WatchedFolder): Promise<void> {
    let after: ProjectTreeEntry[];
    try {
      after = await this.options.read(folder.target);
    } catch {
      if (this.folders.get(folder.target.absoluteDir) !== folder || folder.gone) return;
      const removed = (folder.entries ?? []).map((entry) => entry.name);
      folder.gone = true;
      folder.entries = [];
      // Its watch is on what was removed: opened again, the folder is read and watched afresh.
      // It stays counted: each window that has it open lets it go (two windows never drop each other's).
      this.stopWatch(folder);
      this.options.emit({ ...folder.target, added: [], removed, total: 0, gone: true });
      return;
    }
    if (this.folders.get(folder.target.absoluteDir) !== folder) return;
    // Measured from what the window has now: a first read that ended during this one may have set it.
    const before = folder.entries;
    folder.entries = after;
    const wasGone = folder.gone;
    folder.gone = false;
    if (!before) return;
    const { added, removed } = diffProjectTreeEntries(before, after);
    if (!added.length && !removed.length && !wasGone) return;
    this.options.emit({ ...folder.target, added, removed, total: after.length });
  }
}
