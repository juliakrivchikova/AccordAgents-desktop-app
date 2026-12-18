import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { createHeadlessPlatform, setHostPlatform, userDataPath } from "../main/platform";
import { DeviceIdentityService } from "../main/services/deviceIdentity";
import { MachineJoinRefused, joinOwnerServer } from "../main/services/machineJoinClient";
import { awsInstanceIdentityProof } from "./awsInstanceIdentity";
import type { MachineJoinPackage } from "../shared/machineJoin";
import { canonicalMachineDiskKeyRecord, isMachineDiskKeyRecord, type MachineDiskKeyRecord } from "../shared/machineDiskKey";
import { MACHINE_OWNER_FILE, claimMachineOwner, lockMachineJoin, noteFreshJoinData, ownerRecordProblem, readOwnerRecord, releaseMachineOwner, shellWord, usedMachineDataWithoutOwner, type MachineJoinLock } from "./machineOwner";
import { StorageService } from "../main/services/storage";

/** The storage keeps a sqlite3 process open; a setup command prints its one
 *  JSON line and exits instead of waiting for it. */
export function finishSetupCommand(result: unknown): Promise<never> {
  return new Promise(() => {
    process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0));
  });
}

/** The link (or an AWS instance's start-up line) as the loader pipes it:
 *  never in argv, so never in a process list. Its first line is enough, so a pipe left open does not hold the
 *  command; nothing on stdin means the link kept while waiting. */
async function readLinkFromStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 4096) throw new Error("A Server link is a short address; what was given is too long.");
    chunks.push(buffer);
    if (buffer.includes(0x0a)) break;
  }
  process.stdin.pause();
  return Buffer.concat(chunks).toString("utf8").split("\n")[0]!.trim();
}

/**
 * Setup only: joins the User's server by a Server link (agreement «единый
 * механизм обслуживания машин через сервер», 2.2). The link comes on stdin;
 * while the machine waits for its owner's computer it is kept in this
 * machine's data directory (only its user reads it), so a restart goes on
 * waiting with the same claim. Once accepted, the enrollment the owner
 * sealed for this machine is written for `--enrollment` and the link is
 * forgotten.
 */
export async function runMachineJoin(args: { userDataDir?: string; machineName?: string; enrollmentPath?: string; diskKeyPath?: string }): Promise<void> {
  setHostPlatform(createHeadlessPlatform({ userDataDir: args.userDataDir }));
  // A new machine's data directory may not exist yet; only its user reads it.
  await mkdir(userDataPath(), { recursive: true, mode: 0o700 });
  const lock = await lockMachineJoin(userDataPath());
  const result = await joinOnce(args, lock).finally(() => lock.release());
  await finishSetupCommand(result);
}

async function joinOnce(args: { machineName?: string; enrollmentPath?: string; diskKeyPath?: string }, lock: MachineJoinLock): Promise<{ ok: true; deviceId: string; enrollmentPath: string; hubUrl: string }> {
  const pendingPath = path.join(userDataPath(), "machine-join.link");
  const enrollmentPath = args.enrollmentPath ?? path.join(userDataPath(), "enrollment.json");
  const kept = (await readFile(pendingPath, "utf8").catch(() => "")).trim();
  const diskKey = args.diskKeyPath ? await readDiskKey(args.diskKeyPath) : undefined;
  const given = await readLinkFromStdin();
  const link = given || kept;
  if (!link) throw new Error("Give the Server link on stdin, for example: accordagents-machine --join --user-data <dir> < link.txt");
  await lock.check();
  const storage = new StorageService({ sqliteExecutable: "sqlite3" });
  await storage.init();
  // A key this run makes is noted, so that a later run knows no machine ran here.
  if (!(await storage.getDeviceIdentityRecord())) await noteFreshJoinData(userDataPath());
  if (given && given !== kept) await writePrivate(pendingPath, given);
  const identity = await new DeviceIdentityService(storage).getOrCreateDeviceIdentity();
  // The owner is named in the data directory before anything is claimed,
  // whatever enrollment path this run writes (agreed in the accord on this
  // work, 2026-12-18); a claim that comes to nothing names nobody again.
  let namedOwner: string | undefined;
  const enrollment = await joinOwnerServer({
    start: link, identity, name: args.machineName || hostname(), platform: `${process.platform}-${process.arch}`,
    // An AWS instance's start-up line: it proves which instance it is.
    awsProof: (challenge, hubId) => awsInstanceIdentityProof(challenge, hubId, identity.publicKeyDerBase64),
    ...(diskKey ? { diskKey } : {}),
    beforeClaim: async (joinPackage) => {
      await lock.check();
      // The same owner on a new computer says so by naming that computer in
      // the owner record; that record decides over every other sign.
      const record = path.join(userDataPath(), MACHINE_OWNER_FILE);
      const nameIt = `name the computer this link is from in its owner record (printf '%s\\n' ${shellWord(joinPackage.ownerDeviceId)} > ${shellWord(record)}) and run this again.`;
      const sameOwner = `If it is this link owner's machine and they are on a new computer, ${nameIt}`;
      if (await readOwnerRecord(userDataPath()) !== joinPackage.ownerDeviceId) {
        // Set up before machines recorded their owner and not started since:
        // whose data it keeps is not known, so it joins nobody until told.
        if (await usedMachineDataWithoutOwner(userDataPath(), true)) {
          throw new MachineJoinRefused(`A machine already ran in ${userDataPath()}, and it is not recorded whose it is. Its owner is recorded once that machine starts with its enrollment and its server admits it; then run this again. If it is this link owner's machine and that cannot happen (say, its server no longer has it), ${nameIt} For a new machine use a new --user-data directory.`);
        }
        await refuseAnotherOwner([enrollmentPath, path.join(userDataPath(), "enrollment.json")], joinPackage, sameOwner);
      }
      const owner = await claimMachineOwner(userDataPath(), joinPackage.ownerDeviceId);
      if (owner.kind === "other") {
        throw new MachineJoinRefused(`This machine keeps another owner's data (${owner.file}). A machine serves one owner: make a new machine for this link. ${sameOwner}`);
      }
      if (owner.kind === "unreadable") {
        throw new MachineJoinRefused(`${owner.file} cannot be read (${await ownerRecordProblem(owner.file)}), so it is not known whose machine this is. Make it readable by this user. ${sameOwner}`);
      }
      if (owner.kind === "new") namedOwner = joinPackage.ownerDeviceId;
    },
    onProgress: (progress) => {
      const line = progress.step === "checked" ? `Connecting to ${progress.ownerName}'s server.`
        : progress.step === "waiting" ? "Waiting for its owner's computer to accept this machine."
        : `Waiting for the server: ${progress.message}`;
      process.stderr.write(`${line}\n`);
    }
  }).catch(async (error: unknown) => {
    // A link refused for good is not tried again on the next run; the one
    // this machine was waiting with before stays.
    if (error instanceof MachineJoinRefused) {
      await (given && kept && given !== kept ? writePrivate(pendingPath, kept) : rm(pendingPath, { force: true })).catch(() => undefined);
      if (namedOwner) await releaseMachineOwner(userDataPath(), namedOwner).catch(() => undefined);
    }
    throw error;
  });
  await writePrivate(enrollmentPath, `${JSON.stringify(enrollment, null, 2)}\n`);
  await rm(pendingPath, { force: true });
  return { ok: true, deviceId: identity.originId, enrollmentPath, hubUrl: enrollment.hubUrl };
}

/** An encrypted VM's first disk key record, as its loader wrote it. */
async function readDiskKey(file: string): Promise<MachineDiskKeyRecord> {
  let text: string;
  try { text = await readFile(file, "utf8"); } catch (error) {
    throw new Error(`${file} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { parsed = undefined; }
  if (!isMachineDiskKeyRecord(parsed)) throw new Error(`${file} is not a disk key record.`);
  return canonicalMachineDiskKeyRecord(parsed);
}

/** Written whole or not at all: a crash midway leaves the old file. */
async function writePrivate(file: string, text: string): Promise<void> {
  const partial = `${file}.${randomUUID()}.tmp`;
  await writeFile(partial, text, { mode: 0o600 });
  await chmod(partial, 0o600);
  await rename(partial, file);
}

/**
 * A machine serves one owner: what it keeps (the CLIs' sign-ins, notes,
 * project copies) is that owner's. A machine already set up by another
 * owner's computer does not join a server by this owner's link; its own
 * owner may connect it again with a new one.
 */
export async function refuseAnotherOwner(files: string[], joinPackage: MachineJoinPackage, sameOwner = ""): Promise<void> {
  for (const file of new Set(files)) {
    const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (text === undefined) continue;
    let owner: unknown;
    try { owner = (JSON.parse(text) as { issuer?: { originId?: unknown } } | null)?.issuer?.originId; } catch { owner = undefined; }
    // The guard is against a mix-up, not against whoever runs this: they can
    // name the computer in the owner record. Said so, for an owner on a new
    // computer of theirs.
    if (typeof owner !== "string") {
      throw new MachineJoinRefused(`${file} cannot be read, so it is not known whose machine this is. Make it readable by this user. ${sameOwner}`.trim());
    }
    if (owner !== joinPackage.ownerDeviceId) {
      throw new MachineJoinRefused(`This machine is set up for another owner's computer (${file}). A machine serves one owner: make a new machine for this link. ${sameOwner}`.trim());
    }
  }
}
