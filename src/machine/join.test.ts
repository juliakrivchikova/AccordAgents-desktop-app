import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MachineJoinRefused } from "../main/services/machineJoinClient";
import type { MachineJoinPackage } from "../shared/machineJoin";
import { refuseAnotherOwner } from "./join";
import { MACHINE_JOIN_LOCK_FILE, MACHINE_OWNER_FILE, claimMachineOwner, lockMachineJoin, releaseMachineOwner, startForMachineOwner, type MachineJoinLock } from "./machineOwner";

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

test("one --join at a time in a data directory; a lock left by a stopped run, or from before the last boot, is taken over", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-join-lock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const lockFile = path.join(dir, MACHINE_JOIN_LOCK_FILE);
  const results = await Promise.allSettled([lockMachineJoin(dir), lockMachineJoin(dir)]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"], "of two joins at the same moment one goes on and the other is told");
  const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
  assert.match(String(refused.reason), new RegExp(`Another --join is setting up this machine \\(process ${process.pid}\\)`));
  const held = (results.find((result) => result.status === "fulfilled") as PromiseFulfilledResult<MachineJoinLock>).value;
  await held.check();
  await held.release();
  assert.deepEqual(await readdir(dir), [], "released, nothing is left");

  // A process number no system gives out: the run that held it is gone.
  await writeFile(lockFile, "4194305 - left-by-a-stopped-run\n");
  const afterStop = await lockMachineJoin(dir);
  assert.match(await readFile(lockFile, "utf8"), new RegExp(`^${process.pid} `), "a stopped run's lock is taken over");
  await writeFile(lockFile, `${process.pid} - taken-by-another-run\n`);
  await assert.rejects(afterStop.check(), /Another --join/, "a run that lost its lock finds out before it writes anything");
  await afterStop.release();
  assert.match(await readFile(lockFile, "utf8"), /taken-by-another-run/, "it does not remove another run's lock");

  // A process with that number runs (this test's), but the lock is from another boot.
  await rm(lockFile, { force: true });
  const probe = await lockMachineJoin(dir);
  const boot = (await readFile(lockFile, "utf8")).split(" ")[1];
  await probe.release();
  await writeFile(lockFile, `${process.pid} boot-before-the-last-one left-before-a-reboot\n`);
  if (boot === "-") {
    await assert.rejects(lockMachineJoin(dir), /Another --join/, "where the system has no boot id, only the process tells");
    return;
  }
  const afterBoot = await lockMachineJoin(dir);
  assert.match(await readFile(lockFile, "utf8"), new RegExp(`^${process.pid} ${boot} `), "a lock from before the last boot is taken over");
  await afterBoot.release();
  assert.deepEqual(await readdir(dir), []);
});

test("the runtime names its enrollment's owner and does not start for another owner's computer", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-machine-start-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await startForMachineOwner(dir, "device-a");
  assert.equal((await readFile(path.join(dir, MACHINE_OWNER_FILE), "utf8")).trim(), "device-a");
  await startForMachineOwner(dir, "device-a");
  await assert.rejects(startForMachineOwner(dir, "device-b"), /keeps another owner's data/);
  assert.equal((await readFile(path.join(dir, MACHINE_OWNER_FILE), "utf8")).trim(), "device-a", "the named owner stays");
  await writeFile(path.join(dir, MACHINE_OWNER_FILE), "");
  assert.deepEqual(await claimMachineOwner(dir, "device-a"), { kind: "unreadable", file: path.join(dir, MACHINE_OWNER_FILE) }, "a file naming nobody is not taken for another owner");
  await startForMachineOwner(dir, "device-b");
});
