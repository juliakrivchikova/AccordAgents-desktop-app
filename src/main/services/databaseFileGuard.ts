import { stat } from "node:fs/promises";
import path from "node:path";

/**
 * The database file this process was using is gone: deleted (with the
 * profile folder, by an uninstaller, by hand) or replaced by another file
 * while the app ran. The sqlite3 shell would otherwise open an empty
 * database in its place (or an in-memory one when the folder is gone too),
 * and every read after that fails with "no such table" — on 2026-12-04 an
 * outside user's app did that for good after its profile folder went
 * (Sentry ACCORDAGENTS-DESKTOP-M). Nothing is run against the path once
 * this is known.
 */
export class DatabaseVanishedError extends Error {
  override readonly name = "DatabaseVanishedError";

  constructor(readonly dbPath: string, readonly how: "missing" | "replaced", options?: { cause?: unknown }) {
    super(how === "missing"
      ? "The app's database file was deleted while the app was running."
      : "The app's database file was replaced by another file while the app was running.", options);
  }
}

/** Whether a failure is a database that went away (looking through causes). */
export function isDatabaseVanished(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth += 1) {
    if ((current as { name?: unknown }).name === "DatabaseVanishedError") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

type VanishedListener = (error: DatabaseVanishedError) => void;
const vanishedListeners = new Set<VanishedListener>();

/** Told once per database file that goes away while this process runs. */
export function onDatabaseVanished(listener: VanishedListener): () => void {
  vanishedListeners.add(listener);
  return () => { vanishedListeners.delete(listener); };
}

/** What tells one file from another that took its path. Not the device
 *  number: a network home or an external drive mounted again (after sleep, a
 *  reconnect) gives the same file a new one. The creation time, when the file
 *  system keeps one (APFS, ext4 through statx; 0 when it does not), tells a
 *  new file from one whose freed inode number it was given (ext4 re-uses them
 *  at once). */
interface FileIdentity {
  ino: bigint;
  birth: bigint;
}

function sameFile(a: FileIdentity, b: FileIdentity): boolean {
  return a.ino === b.ino && (a.birth === 0n || b.birth === 0n || a.birth === b.birth);
}

/** How long a check waits for the file system before it counts as "cannot
 *  tell" and the operation goes on (bounded by its own time limit, as before
 *  the checks). */
const LOOK_AT_MOST_MS = 2_000;

/** One per database path in this process, whichever store or connection
 *  uses it: a file seen by any of them counts as seen by all, so a store that
 *  starts late (the documents store opens on its first use) never makes the
 *  file again; the listeners hear of a path once. */
interface PathState {
  seen?: FileIdentity;
  told: boolean;
  /** The check under way: one at a time per path, so a stalled disk holds
   *  one thread of the pool, not one per operation waiting on it. */
  looking?: Promise<FileIdentity | undefined | null>;
}

const paths = new Map<string, PathState>();

function stateOf(dbPath: string): PathState {
  const key = path.resolve(dbPath);
  let state = paths.get(key);
  if (!state) {
    state = { told: false };
    paths.set(key, state);
  }
  return state;
}

/**
 * Keeps a database file's identity once it has been seen, so an operation
 * never runs against a file that took its place. A file that was never there
 * may still be created (a new profile); once it existed, its absence or
 * another file at its path is a DatabaseVanishedError before the operation
 * (nothing is opened, so nothing new is created; an operation that makes the
 * file's folder goes through the guard too), and after a failed one (the
 * file went while it ran; one that succeeded used the file it opened, and the
 * next operation finds it gone). The few milliseconds between the check and
 * the shell opening the file stay open: a deletion exactly then leaves one
 * empty file, and the operations after it are still refused. What is known
 * about a path is shared by every guard of this process (PathState); another
 * process (a guardian, a machine) keeps its own. The check is one stat, off
 * the main thread (about 0.01 ms against 0.3 ms for the cheapest sqlite
 * operation, measured 2026-12-05), and waits at most LOOK_AT_MOST_MS: a
 * stalled disk holds the operation for that long, never the app's window.
 */
export class DatabaseFileGuard {
  private readonly state: PathState;

  constructor(private readonly dbPath: string) {
    this.state = stateOf(dbPath);
  }

  /** Runs one operation between the checks: before it, and after it when it
   *  failed (the file went while it ran: the vanish is the failure, with the
   *  operation's own as its cause). */
  async run<T>(operation: () => Promise<T>): Promise<T> {
    await this.compare();
    let result: T;
    try {
      result = await operation();
    } catch (error) {
      await this.compare(error);
      throw error;
    }
    // The file the first operation of a new profile made.
    if (!this.state.seen) await this.compare();
    return result;
  }

  private async compare(cause?: unknown): Promise<void> {
    if (!guarded(this.dbPath)) return;
    const state = this.state;
    const current = await look(this.dbPath, state);
    if (current === null) return;
    if (!state.seen) {
      if (current) state.seen = current;
      return;
    }
    if (current && sameFile(current, state.seen)) return;
    const error = new DatabaseVanishedError(this.dbPath, current ? "replaced" : "missing", cause === undefined ? undefined : { cause });
    if (!state.told) {
      state.told = true;
      for (const listener of vanishedListeners) {
        try {
          listener(error);
        } catch {
          // A listener never changes what the operation is told.
        }
      }
    }
    throw error;
  }
}

function guarded(dbPath: string): boolean {
  return dbPath !== "" && dbPath !== ":memory:" && !dbPath.startsWith("file:");
}

async function look(dbPath: string, state: PathState): Promise<FileIdentity | undefined | null> {
  const looking = state.looking ?? (state.looking = identityOf(dbPath).finally(() => { state.looking = undefined; }));
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), LOOK_AT_MOST_MS);
    timer.unref?.();
  });
  try {
    return await Promise.race([looking, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The file's identity; undefined when there is no file at the path, null
 *  when it cannot be told (the operation then goes on as before). */
async function identityOf(dbPath: string): Promise<FileIdentity | undefined | null> {
  try {
    const info = await stat(dbPath, { bigint: true });
    return { ino: info.ino, birth: info.birthtimeNs };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? undefined : null;
  }
}
