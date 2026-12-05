import { statSync } from "node:fs";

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

interface FileIdentity {
  dev: bigint;
  ino: bigint;
}

/**
 * Keeps one database file's identity once it has been seen, so an operation
 * never runs against a file that took its place. A file that was never there
 * may still be created (a new profile); once it existed, its absence or
 * another file at its path is a DatabaseVanishedError before the operation
 * (nothing is opened, so nothing new is created), and after a failed one
 * (the file went while it ran; one that succeeded used the file it opened,
 * and the next operation finds it gone). The few milliseconds between the
 * check and the shell opening the file stay open: a deletion exactly then
 * leaves one empty file, and the operations after it are still refused. One
 * guard per connection owner: another store opening the same path keeps its
 * own, and one made after the file went has nothing to compare with. The
 * check is one stat of a local file, done in place: every storage operation
 * passes here (within 0.03 ms of an unguarded one, measured 2026-12-05), and
 * nothing queues behind the thread pool for it.
 */
export class DatabaseFileGuard {
  private seen?: FileIdentity;
  private told = false;

  constructor(private readonly dbPath: string) {}

  /** Before an operation: throws when the file seen before is gone. */
  before(): void {
    this.compare();
  }

  /** After an operation that failed: throws when the file went while it
   *  ran, with the operation's own failure as the cause. */
  after(cause?: unknown): void {
    this.compare(cause);
  }

  /** Runs one operation between the checks. */
  async run<T>(operation: () => Promise<T>): Promise<T> {
    this.before();
    let result: T;
    try {
      result = await operation();
    } catch (error) {
      this.after(error);
      throw error;
    }
    // The file the first operation of a new profile made.
    if (!this.seen) this.compare();
    return result;
  }

  private compare(cause?: unknown): void {
    if (!guarded(this.dbPath)) return;
    const current = identityOf(this.dbPath);
    if (current === null) return;
    if (!this.seen) {
      if (current) this.seen = current;
      return;
    }
    if (current && current.dev === this.seen.dev && current.ino === this.seen.ino) return;
    const error = new DatabaseVanishedError(this.dbPath, current ? "replaced" : "missing", cause === undefined ? undefined : { cause });
    if (!this.told) {
      this.told = true;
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

/** The file's identity; undefined when there is no file at the path, null
 *  when it cannot be told (the operation then goes on as before). */
function identityOf(dbPath: string): FileIdentity | undefined | null {
  try {
    const info = statSync(dbPath, { bigint: true, throwIfNoEntry: false });
    return info ? { dev: info.dev, ino: info.ino } : undefined;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? undefined : null;
  }
}
