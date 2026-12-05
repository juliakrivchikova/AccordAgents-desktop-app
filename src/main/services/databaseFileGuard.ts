import { statSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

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

  /** `folder`: the app's data folder itself went (noteDataFolder). */
  constructor(readonly dbPath: string, readonly how: "missing" | "replaced", options?: { cause?: unknown; folder?: boolean }) {
    super(options?.folder
      ? how === "missing"
        ? "The app's data folder was deleted while the app was running."
        : "The app's data folder was deleted and made again while the app was running."
      : how === "missing"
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

/** Told once per database file that goes away while this process runs, and
 *  once more each time one that came back (stillVanished) goes again. */
export function onDatabaseVanished(listener: VanishedListener): () => void {
  vanishedListeners.add(listener);
  return () => { vanishedListeners.delete(listener); };
}

/** Whether a database file of this process is gone right now (told, and not
 *  seen back): what fails meanwhile is not the app's fault. */
export function anyDatabaseVanished(): boolean {
  for (const state of paths.values()) {
    if (state.told) return true;
  }
  return false;
}

/**
 * Whether a file told as gone is still gone, by a check begun now: missing,
 * another file in its place, or no answer from the disk. One back as the same
 * file (a network volume that was away a moment) is used again, and a later
 * vanish is told again.
 */
export async function stillVanished(dbPath: string): Promise<boolean> {
  const state = stateOf(dbPath);
  if (!state.seen) return false;
  const current = (await look(dbPath, state, performance.now())).identity;
  if (current && sameFile(current, state.seen)) {
    state.told = false;
    return false;
  }
  return true;
}

/** What tells one file from another that took its path: its inode number.
 *  APFS and HFS+ never give a freed number to a new file, nor does NTFS (its
 *  file id carries a sequence number), so there the number alone is enough,
 *  and the device number, which changes when a network home or an external
 *  drive is mounted again, is left out. ext4 and xfs give a freed number to
 *  the next file at once: on Linux (a machine, the User's server, whose
 *  volumes stay mounted while the process runs) the device is compared too,
 *  and a new file made there by another program may still pass as the old
 *  one. Not the creation time: on Linux without statx it is the change time,
 *  which every write moves. */
interface FileIdentity {
  dev: bigint;
  ino: bigint;
}

function sameFile(a: FileIdentity, b: FileIdentity): boolean {
  return a.ino === b.ino && (process.platform !== "linux" || a.dev === b.dev);
}

/** How long an operation waits for a check, counted from the check's start,
 *  before it counts as "cannot tell" and the operation goes on (bounded by
 *  its own time limit, as before the checks). A stat takes about 0.01 ms; it
 *  waits longer only for a stalled disk or a full thread pool (slow DNS
 *  lookups use the same 4 threads), and then each operation must not. */
const LOOK_AT_MOST_MS = 250;

interface Look {
  startedAt: number;
  result: Promise<FileIdentity | undefined | null>;
}

/** One per database path in this process, whichever store or connection
 *  uses it: a file seen by any of them counts as seen by all, so a store that
 *  starts late (the documents store opens on its first use) never makes the
 *  file again; the listeners hear of a path once. */
interface PathState {
  seen?: FileIdentity;
  /** When the check that saw it began: a check begun earlier, which found no
   *  file, says nothing about this one (the file may have been made since). */
  seenAt?: number;
  told: boolean;
  /** How it went, while told. */
  how?: "missing" | "replaced";
  /** The check under way: one at a time per path, so a stalled disk holds
   *  one thread of the pool, not one per operation waiting on it. */
  looking?: Look;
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
 * the main thread, waited for at most LOOK_AT_MOST_MS: a stalled disk never
 * holds the app's window, nor each operation for long.
 */
export class DatabaseFileGuard {
  private readonly state: PathState;

  constructor(private readonly dbPath: string) {
    // An in-memory or URI database has no file to keep: nothing is shared.
    this.state = guarded(dbPath) ? stateOf(dbPath) : { told: false };
  }

  /** Runs one operation between the checks: before it, and after it when it
   *  failed (the file went while it ran: the vanish is the failure, with the
   *  operation's own as its cause). */
  async run<T>(operation: () => Promise<T>): Promise<T> {
    await this.check();
    let result: T;
    try {
      result = await operation();
    } catch (error) {
      // A check begun after the failure: one begun before it may not see
      // what made it fail.
      await this.check(performance.now(), error);
      throw error;
    }
    // The file the first operation of a new profile made: recorded only. An
    // operation that succeeded is never failed afterwards (a member's process
    // it started would be left without its handle); the next one is.
    if (!this.state.seen && guarded(this.dbPath)) {
      const made = await look(this.dbPath, this.state);
      if (made.identity && !this.state.seen) see(this.state, made.identity, made.startedAt);
    }
    return result;
  }

  private async check(notBefore = 0, cause?: unknown): Promise<void> {
    if (!guarded(this.dbPath)) return;
    const vanished = judge(this.dbPath, this.state, await look(this.dbPath, this.state, notBefore), cause);
    if (vanished) throw vanished;
  }
}

/** What a check found means for the path: its identity recorded the first
 *  time, or the vanish (told to the listeners once) when another file or none
 *  is there. Cannot tell (null) is nothing. */
function judge(dbPath: string, state: PathState, found: Found, cause?: unknown): DatabaseVanishedError | undefined {
  const current = found.identity;
  if (current === null) return undefined;
  if (!state.seen) {
    if (current) see(state, current, found.startedAt);
    return undefined;
  }
  if (current && sameFile(current, state.seen)) {
    // Back as the same file: a later vanish is told again.
    state.told = false;
    return undefined;
  }
  // Begun before the file was seen (another operation made it meanwhile, on
  // a new profile): it cannot tell that file went.
  if (found.startedAt < (state.seenAt ?? 0)) return undefined;
  const error = new DatabaseVanishedError(dbPath, current ? "replaced" : "missing",
    { ...(cause === undefined ? {} : { cause }), folder: dbPath === dataFolder });
  state.how = error.how;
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
  return error;
}

/** The noted data folder (noteDataFolder), resolved: the desktop's profile.
 *  Not set in a process that keeps no profile (a machine, a guardian, tests),
 *  where the write checks below do nothing. */
let dataFolder: string | undefined;

function see(state: PathState, identity: FileIdentity, at: number): void {
  state.seen = identity;
  state.seenAt = at;
}

/**
 * The folder the app keeps its data in (the desktop's profile). Files written
 * there outside the databases (settings.json, the usage file, scheduled
 * tasks' files, chats' history files, pictures) ask refuseWhenDataGone()
 * first, because the app's own timers write them while it waits to quit
 * (settings.json came back a minute after its profile was deleted,
 * 2026-12-05): a folder deleted while the app runs is not made again by a
 * write, nor written into once something else made it again, nor while a
 * database in it is gone (its contents deleted, the folder kept) — the next
 * launch starts fresh. The folder's identity is kept like a database file's,
 * and its vanish is told the same way. Debug logs (off in releases) still
 * record the quit there.
 */
export function noteDataFolder(folder: string): void {
  dataFolder = path.resolve(folder);
  // Seen now when it is there; a new profile's is seen by the first check
  // after something made it.
  void new DatabaseFileGuard(dataFolder).run(async () => undefined).catch(() => undefined);
}

/** Refuses (DatabaseVanishedError) a write of `file` into the data folder
 *  while the folder or a database in it is gone, by checks begun now (one
 *  stat each, side by side; one already under way is waited out first, each
 *  within LOOK_AT_MOST_MS). A folder not made yet (a new profile) may be
 *  made; a file elsewhere is not checked. `folderOnly`: only the folder
 *  itself counts (a write that makes nothing again while the folder is
 *  there, and must not be lost for a database that may come back). */
export async function refuseWhenDataGone(file: string, options: { folderOnly?: boolean } = {}): Promise<void> {
  if (!dataFolder || !inDataFolder(file)) return;
  const watched = options.folderOnly ? [dataFolder] : watchedInDataFolder();
  const now = performance.now();
  const found = await Promise.all(watched.map((watchedFile) => look(watchedFile, stateOf(watchedFile), now)));
  refuseFor(watched, found, options.folderOnly ? [dataFolder] : watchedInDataFolder());
}

/** The same for a writer that writes synchronously: one stat of the folder,
 *  on the thread its write would hold anyway; its databases as they were
 *  last told. */
export function refuseWhenDataGoneSync(file: string): void {
  if (!dataFolder || !inDataFolder(file)) return;
  const startedAt = performance.now();
  refuseFor([dataFolder], [{ identity: identityOfSync(dataFolder), startedAt }], watchedInDataFolder());
}

/** The folder first, then each database of this process in it. */
function watchedInDataFolder(): string[] {
  if (!dataFolder) return [];
  return [dataFolder, ...[...paths.keys()].filter((file) => file !== dataFolder && inDataFolder(file))];
}

function refuseFor(looked: string[], found: Found[], told: string[]): void {
  for (const [index, file] of looked.entries()) {
    const vanished = judge(file, stateOf(file), found[index]);
    if (vanished) throw vanished;
  }
  // One not looked at now, or that could not be, counts as it was last told.
  for (const file of told) {
    const state = stateOf(file);
    if (state.told) throw new DatabaseVanishedError(file, state.how ?? "missing", { folder: file === dataFolder });
  }
}

function inDataFolder(file: string): boolean {
  if (!dataFolder) return false;
  const resolved = path.resolve(file);
  return resolved === dataFolder || resolved.startsWith(dataFolder + path.sep);
}

function guarded(dbPath: string): boolean {
  return dbPath !== "" && dbPath !== ":memory:" && !dbPath.startsWith("file:");
}

/** The file's identity as a check begun at `notBefore` or later saw it. A
 *  check under way that began earlier is waited out first (within its time),
 *  then one begins. */
/** What a check found (null: it could not tell), and when it began. */
interface Found {
  identity: FileIdentity | undefined | null;
  startedAt: number;
}

async function look(dbPath: string, state: PathState, notBefore = 0): Promise<Found> {
  let current = state.looking;
  if (current && current.startedAt < notBefore) {
    if (!(await settled(current))) return { identity: null, startedAt: current.startedAt };
    current = state.looking;
  }
  const used = current ?? begin(dbPath, state);
  const seen = await settled(used);
  return { identity: seen ? seen.identity : null, startedAt: used.startedAt };
}

function begin(dbPath: string, state: PathState): Look {
  const look: Look = { startedAt: performance.now(), result: identityOf(dbPath) };
  // Registered first, so a waiter resumes with the path free for a new check.
  void look.result.finally(() => {
    if (state.looking === look) state.looking = undefined;
  });
  state.looking = look;
  return look;
}

/** What the check found, or undefined when it did not answer within
 *  LOOK_AT_MOST_MS of its start. */
async function settled(look: Look): Promise<{ identity: FileIdentity | undefined | null } | undefined> {
  const remaining = Math.max(0, look.startedAt + LOOK_AT_MOST_MS - performance.now());
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), remaining);
    timer.unref?.();
  });
  try {
    return await Promise.race([look.result.then((identity) => ({ identity })), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The file's identity; undefined when there is no file at the path, null
 *  when it cannot be told (the operation then goes on as before). */
async function identityOf(dbPath: string): Promise<FileIdentity | undefined | null> {
  try {
    const info = await stat(dbPath, { bigint: true });
    return { dev: info.dev, ino: info.ino };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? undefined : null;
  }
}

function identityOfSync(file: string): FileIdentity | undefined | null {
  try {
    const info = statSync(file, { bigint: true });
    return { dev: info.dev, ino: info.ino };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? undefined : null;
  }
}
