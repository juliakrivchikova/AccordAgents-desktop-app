import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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
export const MACHINE_JOIN_LOCK_FILE = "machine-join.lock";

export type MachineOwnerClaim = { kind: "new" } | { kind: "same" } | { kind: "other" | "unreadable"; file: string };

/** Names this owner when no owner is named yet, all at once (a link made
 *  from a full file), so two runs at the same moment cannot both pass. */
export async function claimMachineOwner(userDataDir: string, ownerDeviceId: string): Promise<MachineOwnerClaim> {
  await mkdir(userDataDir, { recursive: true, mode: 0o700 });
  const file = path.join(userDataDir, MACHINE_OWNER_FILE);
  if (await linkWhole(file, `${ownerDeviceId}\n`)) return { kind: "new" };
  const named = (await readFile(file, "utf8").catch(() => "")).trim();
  if (!named) return { kind: "unreadable", file };
  return named === ownerDeviceId ? { kind: "same" } : { kind: "other", file };
}

/** A claim this run made and that came to nothing: the machine is nobody's again. */
export async function releaseMachineOwner(userDataDir: string, ownerDeviceId: string): Promise<void> {
  const file = path.join(userDataDir, MACHINE_OWNER_FILE);
  if ((await readFile(file, "utf8").catch(() => "")).trim() === ownerDeviceId) await rm(file, { force: true });
}

/**
 * The runtime's start: a machine set up any way (the installer, an
 * enrollment pasted by hand) names the owner its enrollment is from, and
 * does not start for another owner's computer when its data names someone
 * else (the installer likewise refuses another owner's enrollment in its
 * install directory). A file it cannot write or read does not stop the start.
 */
export async function startForMachineOwner(userDataDir: string, ownerDeviceId: string): Promise<void> {
  const owner = await claimMachineOwner(userDataDir, ownerDeviceId).catch(() => undefined);
  if (owner?.kind === "other") {
    throw new Error(`This machine keeps another owner's data (${owner.file}), and its enrollment is from a different computer. A machine serves one owner: make a new machine for that computer. If it is the same owner on a new computer, remove that file and start it again.`);
  }
}

export interface MachineJoinLock {
  /** Throws when another run has the lock now (it took over a lock it
   *  thought stale at the same moment), before anything is written. */
  check(): Promise<void>;
  release(): Promise<void>;
}

/**
 * One `--join` at a time in a data directory, from before it reads the
 * machine's key and the waiting link until the enrollment is written: two at
 * once could each make the machine's key, or one refused could undo the
 * owner the other named. A lock left by a run that was stopped (its process
 * is gone, or it was taken before the last boot) is taken over.
 */
export async function lockMachineJoin(userDataDir: string): Promise<MachineJoinLock> {
  await mkdir(userDataDir, { recursive: true, mode: 0o700 });
  const file = path.join(userDataDir, MACHINE_JOIN_LOCK_FILE);
  const boot = await currentBootId();
  const mine = `${process.pid} ${boot || "-"} ${randomUUID()}\n`;
  const running = (held: string): Error => {
    const pid = Number.parseInt(held, 10);
    return new Error(`Another --join is setting up this machine${pid > 0 ? ` (process ${pid})` : ""}. Wait for it to end, or stop it, and run this again. If no --join is running, remove ${file} and run this again.`);
  };
  const ownLock: MachineJoinLock = {
    check: async () => {
      const held = await readFile(file, "utf8").catch(() => "");
      if (held !== mine) throw running(held);
    },
    release: async () => {
      if ((await readFile(file, "utf8").catch(() => "")) === mine) await rm(file, { force: true });
    }
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await linkWhole(file, mine)) return ownLock;
    const held = await readFile(file, "utf8").catch(() => undefined);
    if (held === undefined) continue;
    if (!leftByStoppedRun(held, boot)) throw running(held);
    // Moved aside rather than removed: a lock another run took meanwhile is put back.
    const aside = `${file}.${randomUUID()}.stale`;
    if (!(await rename(file, aside).then(() => true, () => false))) continue;
    const moved = await readFile(aside, "utf8").catch(() => "");
    if (moved !== held) {
      await link(aside, file).catch(() => undefined);
      await rm(aside, { force: true });
      throw running(moved);
    }
    await rm(aside, { force: true });
  }
  throw running(await readFile(file, "utf8").catch(() => ""));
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
