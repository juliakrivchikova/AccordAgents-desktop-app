import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MachineJoinRefused } from "../main/services/machineJoinClient";
import type { MachineJoinPackage } from "../shared/machineJoin";
import { refuseAnotherOwner } from "./join";
import { claimMachineOwner, releaseMachineOwner } from "./machineOwner";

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
