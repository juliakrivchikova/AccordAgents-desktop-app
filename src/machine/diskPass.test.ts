import assert from "node:assert/strict";
import { createHmac, hkdfSync, randomBytes } from "node:crypto";
import test from "node:test";
import { HubHttpError } from "../main/services/hubClient";
import { machineDiskConfirmInfo, machineDiskWrapInfo, type MachineDiskKeyRecord, type MachineDiskKeyState } from "../shared/machineDiskKey";
import { DiskPassRefused, changeDiskPass, startDiskPassChanges, type DiskPassHelper, type DiskPassHub } from "./diskPass";

/**
 * The hourly change of pass (agreement on disk encryption, §6) against a
 * server that keeps what it is given, or spoils it: a record that does not
 * open the disk's key is never confirmed, and the one before keeps working.
 */

const hex = () => randomBytes(32).toString("hex");
const hkdf = (pass: string, info: string) => Buffer.from(hkdfSync("sha256", Buffer.from(pass, "hex"), Buffer.alloc(0), info, 32)).toString("hex");
const xorHex = (a: string, b: string) => Buffer.from(Buffer.from(a, "hex").map((byte, i) => byte ^ Buffer.from(b, "hex")[i]!)).toString("hex");

function recordOf(pass: string, generation: number, key: string): MachineDiskKeyRecord {
  return { generation, confirmKey: hkdf(pass, machineDiskConfirmInfo(generation)), wrappedKey: xorHex(key, hkdf(pass, machineDiskWrapInfo(generation))) };
}

/** The root helper as the machine runs it, its /boot in memory. */
function machine() {
  const key = hex();
  const passes = new Map<number, string>([[1, hex()]]);
  const calls: string[] = [];
  const helper: DiskPassHelper = async ([action, ...args]) => {
    calls.push(`${action} ${args[0]}`);
    const generation = Number(args[0]);
    if (action === "disk-pass-next") {
      if (!passes.has(generation + 1)) passes.set(generation + 1, hex());
      const record = recordOf(passes.get(generation + 1)!, generation + 1, key);
      return `${record.generation} ${record.confirmKey} ${record.wrappedKey}\n`;
    }
    if (action === "disk-pass-check") {
      const pass = passes.get(generation);
      const record = pass ? recordOf(pass, generation, key) : undefined;
      if (!record || record.confirmKey !== args[1] || record.wrappedKey !== args[2]) throw new DiskPassRefused("The server's record does not open this disk's key.");
      return `${createHmac("sha256", Buffer.from(record.confirmKey, "hex")).update(`yes ${generation}`).digest("hex")}\n`;
    }
    return "";
  };
  return { key, passes, calls, helper, first: () => recordOf(passes.get(1)!, 1, key) };
}

/** The owner's server: one record per machine, a pending next until confirmed. */
function server(first: MachineDiskKeyRecord | undefined, spoil = 0) {
  let state: MachineDiskKeyState | undefined = first ? { ok: true, current: first } : undefined;
  const confirmed: number[] = [];
  let spoiling = spoil;
  const hub: DiskPassHub = {
    machineDiskKey: async () => {
      if (!state) throw new HubHttpError(404, "No disk key record.");
      return structuredClone(state);
    },
    putMachineDiskKeyNext: async (basedOn, next) => {
      assert.equal(basedOn, state!.current.generation);
      state = { ...state!, next: spoiling-- > 0 ? { ...next, wrappedKey: hex() } : next };
      return { ok: true };
    },
    confirmMachineDiskKey: async (generation) => {
      assert.equal(generation, state!.next!.generation);
      confirmed.push(generation);
      state = { ok: true, current: state!.next! };
      return { ok: true };
    }
  };
  return { hub, confirmed, state: () => state };
}

test("a new pass is filed, read back, confirmed, and the one before it ends", async () => {
  const vm = machine();
  const s = server(vm.first());
  assert.equal(await changeDiskPass(s.hub, vm.helper), "changed");
  assert.deepEqual(s.confirmed, [2]);
  assert.deepEqual(s.state()!.current, recordOf(vm.passes.get(2)!, 2, vm.key));
  assert.deepEqual(vm.calls, ["disk-pass-done 1", "disk-pass-next 1", "disk-pass-check 2", "disk-pass-done 2"]);
  assert.equal(await changeDiskPass(s.hub, vm.helper), "changed");
  assert.deepEqual(s.confirmed, [2, 3]);
});

test("a record the server spoiled is never confirmed, the current one keeps opening the disk, and the next run files it again", async () => {
  const vm = machine();
  const s = server(vm.first(), 1);
  await assert.rejects(changeDiskPass(s.hub, vm.helper), DiskPassRefused);
  assert.deepEqual(s.confirmed, []);
  assert.deepEqual(s.state()!.current, vm.first(), "the record before keeps working");
  assert.ok(!vm.calls.includes("disk-pass-done 2"));
  // The next run finds the spoiled record pending and files it again from the same pass.
  assert.equal(await changeDiskPass(s.hub, vm.helper), "changed");
  assert.deepEqual(s.confirmed, [2]);
  assert.equal(vm.calls.filter((call) => call === "disk-pass-next 1").length, 2);
  assert.equal(vm.passes.size, 2, "no third pass");
  assert.deepEqual(s.state()!.current, recordOf(vm.passes.get(2)!, 2, vm.key));
});

test("a change cut short goes on from what the server holds, and a machine its server keeps no record for changes nothing", async () => {
  const vm = machine();
  const s = server(vm.first());
  // Filed, then cut short before the yes.
  vm.passes.set(2, hex());
  const record = recordOf(vm.passes.get(2)!, 2, vm.key);
  await s.hub.putMachineDiskKeyNext(1, record);
  assert.equal(await changeDiskPass(s.hub, vm.helper), "changed");
  assert.deepEqual(vm.calls, ["disk-pass-done 1", "disk-pass-check 2", "disk-pass-done 2"], "nothing filed twice");
  assert.equal(await changeDiskPass(server(undefined).hub, machine().helper), "none");
});

test("no pass changes while a move to another server is not finished; it changes once the move ended", async () => {
  const vm = machine();
  const s = server(vm.first());
  let moving = true;
  const changes = startDiskPassChanges({ hub: () => s.hub, helper: vm.helper, log: () => undefined, everyMs: 20, paused: () => moving });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(vm.calls.length, 0, "nothing while it moves");
  moving = false;
  for (let waited = 0; !vm.calls.includes("disk-pass-done 2") && waited < 2000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
  changes.stop();
  assert.deepEqual(vm.calls.slice(0, 4), ["disk-pass-done 1", "disk-pass-next 1", "disk-pass-check 2", "disk-pass-done 2"]);
});

test("with the kernel it runs gone, an encrypted VM boots the newest one by its numbers", async () => {
  const { compareKernelVersions } = await import("./diskEncryption");
  assert.deepEqual(["6.8.0-10-generic", "6.8.0-9-generic", "6.8.0-100-generic", "6.10.0-1-generic"].sort(compareKernelVersions),
    ["6.8.0-9-generic", "6.8.0-10-generic", "6.8.0-100-generic", "6.10.0-1-generic"]);
});
