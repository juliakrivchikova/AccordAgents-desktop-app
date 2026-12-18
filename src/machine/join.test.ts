import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { MachineJoinRefused } from "../main/services/machineJoinClient";
import type { MachineJoinPackage } from "../shared/machineJoin";
import { refuseAnotherOwner } from "./join";
import { MACHINE_JOIN_FRESH_FILE, MACHINE_JOIN_LOCK_FILE, MACHINE_OWNER_FILE, MachineOwnerConflict, claimMachineOwner, lockMachineJoin, noteFreshJoinData, readOwnerRecord, recordMachineOwnerOnceKnown, releaseMachineOwner, shellWord, startForMachineOwner, usedMachineDataWithoutOwner, type MachineJoinLock } from "./machineOwner";

test("a machine joins only its own owner's server: another owner's link, or an enrollment nobody can read, is refused", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-join-owner-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "enrollment.json");
  const joinPackage = { ownerDeviceId: "device-owner" } as MachineJoinPackage;
  await refuseAnotherOwner([file], joinPackage);
  await writeFile(file, JSON.stringify({ issuer: { originId: "device-owner" } }));
  await refuseAnotherOwner([file, file], joinPackage);
  await writeFile(file, JSON.stringify({ issuer: { originId: "device-someone-else" } }));
  await assert.rejects(refuseAnotherOwner([file], joinPackage), (error: unknown) => error instanceof MachineJoinRefused && /another owner's computer/.test(error.message));
  await writeFile(file, "{\"issuer\":");
  await assert.rejects(refuseAnotherOwner([file], joinPackage), (error: unknown) => error instanceof MachineJoinRefused && /cannot be read/.test(error.message));
});

test("a machine's data directory names one owner, at once, even when two joins race", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-machine-owner-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [a, b] = await Promise.all([claimMachineOwner(dir, "device-a"), claimMachineOwner(dir, "device-b")]);
  assert.deepEqual([a.kind, b.kind].sort(), ["new", "other"], "only one of two joins at the same moment names its owner");
  const winner = a.kind === "new" ? "device-a" : "device-b";
  assert.deepEqual(await claimMachineOwner(dir, winner), { kind: "same" });
  await releaseMachineOwner(dir, winner === "device-a" ? "device-b" : "device-a");
  assert.deepEqual(await claimMachineOwner(dir, winner), { kind: "same" }, "another owner cannot release it");
  await releaseMachineOwner(dir, winner);
  assert.deepEqual(await claimMachineOwner(dir, "device-c"), { kind: "new" }, "released, it is nobody's again");
  assert.deepEqual((await readdir(dir)).sort(), ["machine-owner"], "no partial file is left behind");
});

test("one --join at a time in a data directory: generations only move forward, a live run's lock is never taken", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-join-lock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const lockFile = (generation: number): string => path.join(dir, `${MACHINE_JOIN_LOCK_FILE}.${generation}`);
  const results = await Promise.allSettled([lockMachineJoin(dir), lockMachineJoin(dir)]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"], "of two joins at the same moment one goes on and the other is told");
  const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
  assert.match(String(refused.reason), new RegExp(`Another --join is setting up this machine \\(process ${process.pid}\\)`));
  const held = (results.find((result) => result.status === "fulfilled") as PromiseFulfilledResult<MachineJoinLock>).value;
  await held.check();
  await held.release();
  assert.equal(await readFile(lockFile(0), "utf8"), "free\n", "released, the generation stays, marked free");
  const next = await lockMachineJoin(dir);
  assert.deepEqual(await readdir(dir), [`${MACHINE_JOIN_LOCK_FILE}.1`], "the next run takes the next generation and clears the older ones");
  await next.release();

  // A process number no system gives out: the run that held it is gone.
  await rm(lockFile(1));
  await writeFile(lockFile(5), "4194305 - left-by-a-stopped-run\n");
  const afterStop = await lockMachineJoin(dir);
  assert.match(await readFile(lockFile(6), "utf8"), new RegExp(`^${process.pid} `), "a stopped run's lock is followed by a new generation");
  await writeFile(lockFile(7), `${process.pid} - taken-by-another-run\n`);
  await assert.rejects(afterStop.check(), /Another --join/, "a run whose generation is no longer the newest finds out before it writes anything");
  await afterStop.release();
  assert.match(await readFile(lockFile(7), "utf8"), /taken-by-another-run/, "it never touches a newer generation");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir);

  // Three runs over a stopped run's lock, many times: never two holders.
  for (let round = 0; round < 40; round += 1) {
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir);
    await writeFile(lockFile(round), "4194305 - left-by-a-stopped-run\n");
    const three = await Promise.allSettled([lockMachineJoin(dir), lockMachineJoin(dir), lockMachineJoin(dir)]);
    const holders = three.filter((result): result is PromiseFulfilledResult<MachineJoinLock> => result.status === "fulfilled").map((result) => result.value);
    assert.equal(holders.length, 1, `round ${round}: exactly one of three runs holds the lock`);
    await holders[0]!.check();
    await holders[0]!.release();
  }

  // A process with that number runs (this test's), but the lock is from another boot.
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir);
  const probe = await lockMachineJoin(dir);
  const boot = (await readFile(lockFile(0), "utf8")).split(" ")[1];
  await probe.release();
  await writeFile(lockFile(1), `${process.pid} boot-before-the-last-one left-before-a-reboot\n`);
  if (boot === "-") {
    await assert.rejects(lockMachineJoin(dir), /Another --join/, "where the system has no boot id, only the process tells");
    return;
  }
  const afterBoot = await lockMachineJoin(dir);
  assert.match(await readFile(lockFile(2), "utf8"), new RegExp(`^${process.pid} ${boot} `), "a lock from before the last boot is followed by a new generation");
  await afterBoot.release();
});

test("the runtime records its owner only once the server knows its key, and does not start for another owner's computer", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-machine-start-"));
  t.after(async () => { await chmod(dir, 0o700).catch(() => undefined); await rm(dir, { recursive: true, force: true }); });
  const record = path.join(dir, MACHINE_OWNER_FILE);
  const recorded = (): Promise<string | undefined> => readFile(record, "utf8").then((text) => text.trim(), () => undefined);
  await noteFreshJoinData(dir);
  assert.equal(await startForMachineOwner(dir, "device-a"), "unrecorded");
  assert.equal(await recorded(), undefined, "an enrollment names nobody before its server knows this machine");
  assert.equal(await readFile(path.join(dir, MACHINE_JOIN_FRESH_FILE)).then(() => true, () => false), false, "a machine starts here: --join's note goes at once");
  await recordMachineOwnerOnceKnown(dir, "device-a");
  assert.equal(await recorded(), "device-a");
  assert.equal(await startForMachineOwner(dir, "device-a"), "recorded");
  await assert.rejects(startForMachineOwner(dir, "device-b"), /keeps another owner's data/);
  await assert.rejects(recordMachineOwnerOnceKnown(dir, "device-b"), MachineOwnerConflict, "named meanwhile: it stops rather than serve two");
  assert.equal(await recorded(), "device-a", "the named owner stays");

  // Root writes into a directory it cannot write to: those checks need a user.
  const asUser = process.getuid?.() !== 0;
  if (asUser) {
    await chmod(dir, 0o500);
    await assert.rejects(startForMachineOwner(dir, "device-b"), /keeps another owner's data/, "a directory it cannot write does not hide the owner it names");
    await chmod(dir, 0o700);
  }
  await writeFile(record, "");
  assert.deepEqual(await claimMachineOwner(dir, "device-a"), { kind: "unreadable", file: record }, "a record naming nobody is not taken for another owner");
  await assert.rejects(startForMachineOwner(dir, "device-a"), /cannot be read \(it is empty\)/, "nor for this one, and it says why");
  await rm(record);
  if (asUser) {
    await chmod(dir, 0o500);
    assert.equal(await startForMachineOwner(dir, "device-b"), "unrecorded");
    await assert.rejects(recordMachineOwnerOnceKnown(dir, "device-b"), (error: unknown) => !(error instanceof MachineOwnerConflict), "a record it cannot write stops nothing: nobody else is named");
  }
});

test("--join does not set up a data directory a machine already ran in without a record of whose it is", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-machine-used-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await usedMachineDataWithoutOwner(dir, false), false, "a new directory, without a key, is nobody's yet");
  assert.equal(await usedMachineDataWithoutOwner(dir, true), true, "a key without an owner record: a machine ran here");
  await noteFreshJoinData(dir);
  assert.equal(await usedMachineDataWithoutOwner(dir, true), false, "a key --join made, with no machine started since, is not a machine's data");
  await startForMachineOwner(dir, "device-a");
  assert.equal(await usedMachineDataWithoutOwner(dir, true), true, "a machine started here, even one whose owner is not recorded yet");
  await recordMachineOwnerOnceKnown(dir, "device-a");
  assert.equal(await usedMachineDataWithoutOwner(dir, true), false, "with its owner recorded, the owner check decides");
  await rm(path.join(dir, MACHINE_OWNER_FILE));
  assert.equal(await usedMachineDataWithoutOwner(dir, true), true, "its record removed by hand, it is a used machine again");
  // The refusal's way out for the same owner: its printf line names that owner as read back.
  await writeFile(path.join(dir, MACHINE_OWNER_FILE), "device-a\n");
  assert.equal(await readOwnerRecord(dir), "device-a");
});

test("a key the setup's --device-identity made is a new machine's: the --join after it is not refused", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-machine-identity-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const printIdentity = () => promisify(execFile)(process.execPath, [path.join(__dirname, "main.js"), "--device-identity", "--user-data", dir]);
  await printIdentity();
  assert.equal(await usedMachineDataWithoutOwner(dir, true), false, "no machine ran with the key the setup just made");
  await startForMachineOwner(dir, "device-a");
  await printIdentity();
  assert.equal(await usedMachineDataWithoutOwner(dir, true), true, "asking again for a key a machine already ran with does not make it new");
});

test("a line the user is asked to run keeps each value one word", () => {
  assert.equal(shellWord("/home/u/My Machine/machine-owner"), "'/home/u/My Machine/machine-owner'");
  assert.equal(shellWord("it's"), "'it'\\''s'");
});
