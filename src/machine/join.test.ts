import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MachineJoinRefused } from "../main/services/machineJoinClient";
import type { MachineJoinPackage } from "../shared/machineJoin";
import { refuseAnotherOwner } from "./join";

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
