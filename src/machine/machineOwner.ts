import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Whose machine this is: `<user-data>/machine-owner` names the computer of
 * the owner whose data the machine keeps (its identity is in the same
 * directory, its CLIs' sign-ins, notes and project copies beside it). A
 * machine serves one owner, so it never joins another owner's server by a
 * Server link, whatever enrollment file it was started with, and does not
 * start for another owner's computer.
 */
export const MACHINE_OWNER_FILE = "machine-owner";
/** `machine-join.lock.<n>`: the lock's generations, see lockMachineJoin. */
export const MACHINE_JOIN_LOCK_FILE = "machine-join.lock";

export type MachineOwnerClaim = { kind: "new" } | { kind: "same" } | { kind: "other" | "unreadable"; file: string };

/** Names this owner when no owner is named yet, all at once (a link made
 *  from a full file), so two runs at the same moment cannot both pass. A
 *  record already there is read first: a failed write never hides it. */
export async function claimMachineOwner(userDataDir: string, ownerDeviceId: string): Promise<MachineOwnerClaim> {
  const file = path.join(userDataDir, MACHINE_OWNER_FILE);
  let named = await readOwner(file);
  // A record removed between the two reads (a join refused for good) is tried again.
  for (let attempt = 0; named === undefined && attempt < 3; attempt += 1) {
    await mkdir(userDataDir, { recursive: true, mode: 0o700 });
    if (await linkWhole(file, `${ownerDeviceId}\n`)) return { kind: "new" };
    named = await readOwner(file);
  }
  if (named === undefined) throw new Error(`${file} keeps appearing and disappearing, so another --join may be changing it. Run this again once it has ended.`);
  if (!named) return { kind: "unreadable", file };
  return named === ownerDeviceId ? { kind: "same" } : { kind: "other", file };
}

/** The owner the record names: undefined without one, "" when it cannot be read. */
export function readOwnerRecord(userDataDir: string): Promise<string | undefined> {
  return readOwner(path.join(userDataDir, MACHINE_OWNER_FILE));
}

/** Why a record cannot be read, in words for whoever runs the machine. */
export async function ownerRecordProblem(file: string): Promise<string> {
  return readFile(file, "utf8").then(
    (text) => text.trim() ? "it changed while it was read" : "it is empty",
    (error: NodeJS.ErrnoException) => error.code === "EACCES"
      ? "this user may not read it; a --join run as another user, with sudo for example, leaves it as that user's"
      : error.code ?? error.message
  );
}

/** A value as one word for a POSIX shell line the user is asked to run. */
export function shellWord(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** A claim this run made and that came to nothing: the machine is nobody's again. */
export async function releaseMachineOwner(userDataDir: string, ownerDeviceId: string): Promise<void> {
  const file = path.join(userDataDir, MACHINE_OWNER_FILE);
  if ((await readOwner(file)) === ownerDeviceId) await rm(file, { force: true });
}

/**
 * The runtime's start: it does not start for another owner's computer, nor
 * when its record cannot be read (the installer likewise refuses another
 * owner's enrollment in its install directory). A machine starts here, so
 * `--join`'s note that none did goes, whatever comes next. Whether its
 * owner is recorded yet: when not, it is recorded only once the owner's
 * server knows this machine's key (recordMachineOwnerOnceKnown), so an
 * enrollment that server never admitted names nobody.
 */
export async function startForMachineOwner(userDataDir: string, ownerDeviceId: string): Promise<"recorded" | "unrecorded"> {
  const file = path.join(userDataDir, MACHINE_OWNER_FILE);
  const named = await readOwner(file);
  const sameOwner = `If it is the same owner on a new computer, name that computer in it (printf '%s\\n' ${shellWord(ownerDeviceId)} > ${shellWord(file)}) and start it again.`;
  if (named === "") {
    throw new Error(`${file} cannot be read (${await ownerRecordProblem(file)}), so it is not known whose machine this is. Make it readable by the user this machine runs as. ${sameOwner}`);
  }
  if (named !== undefined && named !== ownerDeviceId) {
    throw new Error(`This machine keeps another owner's data (${file}), and its enrollment is from a different computer. A machine serves one owner: make a new machine for that computer. ${sameOwner}`);
  }
  await rm(path.join(userDataDir, MACHINE_JOIN_FRESH_FILE), { force: true }).catch(() => undefined);
  return named === undefined ? "unrecorded" : "recorded";
}

/** The record changed while this machine was starting (a `--join` named another owner, or it cannot be read): it stops rather than serve someone it cannot name. */
export class MachineOwnerConflict extends Error {}

/** The owner's server knows this machine's key as a machine: the owner its
 *  enrollment is from is recorded, unless someone was named meanwhile. */
export async function recordMachineOwnerOnceKnown(userDataDir: string, ownerDeviceId: string): Promise<void> {
  const owner = await claimMachineOwner(userDataDir, ownerDeviceId);
  if (owner.kind === "other") {
    throw new MachineOwnerConflict(`${owner.file} names another owner's computer now (a --join ran while this machine was starting), so this machine stops rather than serve two owners. Start it again to see what it says.`);
  }
  if (owner.kind === "unreadable") {
    throw new MachineOwnerConflict(`${owner.file} cannot be read now (${await ownerRecordProblem(owner.file)}), so it is not known whose machine this is, and this machine stops. Make it readable by the user this machine runs as, and start it again.`);
  }
}

/** `--join` made this machine's key here, and no machine has started here since. */
export const MACHINE_JOIN_FRESH_FILE = "machine-join.fresh";

export async function noteFreshJoinData(userDataDir: string): Promise<void> {
  await writeFile(path.join(userDataDir, MACHINE_JOIN_FRESH_FILE), "", { mode: 0o600 });
}

/**
 * A machine ran in this data directory, and it is not recorded whose it is
 * (set up before machines recorded their owner, and not started since): it
 * has a key, no owner record, and its key was not made by a `--join` that
 * no machine started after.
 */
export async function usedMachineDataWithoutOwner(userDataDir: string, hasIdentity: boolean): Promise<boolean> {
  if (!hasIdentity || await readOwner(path.join(userDataDir, MACHINE_OWNER_FILE)) !== undefined) return false;
  return !(await readFile(path.join(userDataDir, MACHINE_JOIN_FRESH_FILE)).then(() => true, () => false));
}

export interface MachineJoinLock {
  /** Throws when another run holds the lock now, before anything is written. */
  check(): Promise<void>;
  release(): Promise<void>;
}

const FREE = "free\n";

/**
 * One `--join` at a time in a data directory, from before it reads the
 * machine's key and the waiting link until the enrollment is written: two at
 * once could each make the machine's key, or one refused could undo the
 * owner the other named. The lock is a row of generations,
 * `machine-join.lock.<n>`, and only the newest counts. A run takes the next
 * generation, all at once, and only after the newest one was released, or
 * its run is gone (its process ended, or it was taken before the last
 * boot); it holds the lock only while its generation stays the newest. No
 * run ever moves or removes the newest generation of another, so a lock
 * cannot be taken from a run that is alive.
 */
export async function lockMachineJoin(userDataDir: string): Promise<MachineJoinLock> {
  await mkdir(userDataDir, { recursive: true, mode: 0o700 });
  const boot = await currentBootId();
  const mine = `${process.pid} ${boot || "-"} ${randomUUID()}\n`;
  const fileOf = (generation: number): string => path.join(userDataDir, `${MACHINE_JOIN_LOCK_FILE}.${generation}`);
  const running = (held: string | undefined, generation: number | undefined): Error => {
    const pid = Number.parseInt(held ?? "", 10);
    const removal = generation === undefined ? "" : ` If no --join is running, remove ${fileOf(generation)} and run this again.`;
    return new Error(`Another --join is setting up this machine${pid > 0 ? ` (process ${pid})` : ""}. Wait for it to end, or stop it, and run this again.${removal}`);
  };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const newest = (await lockGenerations(userDataDir)).at(-1);
    if (newest !== undefined) {
      const held = await readFile(fileOf(newest), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw new Error(`${fileOf(newest)} cannot be read (${error.code ?? error.message}), so it is not known whether another --join is setting up this machine. Make it readable by this user, and run this again.`);
      });
      if (held === undefined) continue;
      if (held !== FREE && !leftByStoppedRun(held, boot)) throw running(held, newest);
    }
    const generation = (newest ?? -1) + 1;
    if (!(await linkWhole(fileOf(generation), mine))) continue;
    const generations = await lockGenerations(userDataDir);
    if (generations.at(-1) !== generation) {
      // A newer generation came first; this one never counted.
      await rm(fileOf(generation), { force: true });
      continue;
    }
    await Promise.all(generations.filter((older) => older < generation).map((older) => rm(fileOf(older), { force: true })));
    return {
      check: async () => {
        const now = (await lockGenerations(userDataDir)).at(-1);
        const held = now === undefined ? undefined : await readFile(fileOf(now), "utf8").catch(() => undefined);
        if (now !== generation || held !== mine) throw running(held, now);
      },
      release: async () => {
        // Marked free, never removed: the next run takes the generation after it.
        if ((await readFile(fileOf(generation), "utf8").catch(() => "")) !== mine) return;
        const partial = `${fileOf(generation)}.${randomUUID()}.tmp`;
        await writeFile(partial, FREE, { mode: 0o600 });
        await rename(partial, fileOf(generation)).catch(() => rm(partial, { force: true }));
      }
    };
  }
  const newest = (await lockGenerations(userDataDir)).at(-1);
  throw running(newest === undefined ? undefined : await readFile(fileOf(newest), "utf8").catch(() => undefined), newest);
}

async function lockGenerations(userDataDir: string): Promise<number[]> {
  const prefix = `${MACHINE_JOIN_LOCK_FILE}.`;
  const names = await readdir(userDataDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [] as string[];
    throw new Error(`${userDataDir} cannot be listed (${error.code ?? error.message}), so it is not known whether another --join is setting up this machine. Make it readable by this user, and run this again.`);
  });
  return names
    .filter((name) => name.startsWith(prefix) && /^\d{1,15}$/.test(name.slice(prefix.length)))
    .map((name) => Number(name.slice(prefix.length)))
    .sort((a, b) => a - b);
}

function leftByStoppedRun(held: string, boot: string): boolean {
  const [pidText, heldBoot] = held.trim().split(/\s+/);
  // A process number from before the last boot may be another process now.
  if (boot && heldBoot && heldBoot !== "-" && heldBoot !== boot) return true;
  const pid = Number.parseInt(pidText ?? "", 10);
  return Number.isSafeInteger(pid) && pid > 0 && !processRuns(pid);
}

let bootId: Promise<string> | undefined;
/** This boot's id where the system has one (Linux, macOS), else "". */
function currentBootId(): Promise<string> {
  bootId ??= readFile("/proc/sys/kernel/random/boot_id", "utf8").then((text) => text.trim(), () => process.platform !== "darwin" ? "" :
    new Promise<string>((resolve) => {
      execFile("sysctl", ["-n", "kern.bootsessionuuid"], { timeout: 5_000 }, (error, stdout) => resolve(error ? "" : String(stdout).trim()));
    }));
  return bootId;
}

/** The owner a record names; "" when it cannot be read or names nobody,
 *  undefined when there is none. */
async function readOwner(file: string): Promise<string | undefined> {
  try {
    return (await readFile(file, "utf8")).trim();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "";
  }
}

/** Creates `file` with `text` all at once, or reports that it exists. */
async function linkWhole(file: string, text: string): Promise<boolean> {
  const partial = `${file}.${randomUUID()}.tmp`;
  await writeFile(partial, text, { mode: 0o600 });
  try {
    await link(partial, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return false;
  } finally {
    await rm(partial, { force: true });
  }
}

function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
