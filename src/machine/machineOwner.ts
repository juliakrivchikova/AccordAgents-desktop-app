import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Whose machine this is: `<user-data>/machine-owner` names the computer of
 * the owner whose data the machine keeps (its identity is in the same
 * directory, its CLIs' sign-ins, notes and project copies beside it). A
 * machine serves one owner, so it never joins another owner's server by a
 * Server link, whatever enrollment file it was started with.
 */
export const MACHINE_OWNER_FILE = "machine-owner";

export type MachineOwnerClaim = { kind: "new" } | { kind: "same" } | { kind: "other"; file: string };

/** Names this owner when no owner is named yet, all at once (a link made
 *  from a full file), so two runs at the same moment cannot both pass. */
export async function claimMachineOwner(userDataDir: string, ownerDeviceId: string): Promise<MachineOwnerClaim> {
  await mkdir(userDataDir, { recursive: true, mode: 0o700 });
  const file = path.join(userDataDir, MACHINE_OWNER_FILE);
  const partial = `${file}.${randomUUID()}.tmp`;
  await writeFile(partial, `${ownerDeviceId}\n`, { mode: 0o600 });
  try {
    await link(partial, file);
    return { kind: "new" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    await rm(partial, { force: true });
  }
  const named = (await readFile(file, "utf8").catch(() => "")).trim();
  return named === ownerDeviceId ? { kind: "same" } : { kind: "other", file };
}

/** A claim this run made and that came to nothing: the machine is nobody's again. */
export async function releaseMachineOwner(userDataDir: string, ownerDeviceId: string): Promise<void> {
  const file = path.join(userDataDir, MACHINE_OWNER_FILE);
  if ((await readFile(file, "utf8").catch(() => "")).trim() === ownerDeviceId) await rm(file, { force: true });
}
