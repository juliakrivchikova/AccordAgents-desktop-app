import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MACHINE_LINK_PROTOCOL, type MachineLinkEnvelope } from "../shared/machineLink";
import type { MachineMaintenanceProgressBody, MachineMaintenanceResultBody } from "../shared/machineMaintenance";
import { createDeviceIdentity } from "../main/services/deviceIdentity";
import { signMachineControl, verifyMachineControl } from "../main/services/machineControlAuthentication";
import { MachineOperationRunner } from "../main/services/machineOperations/runner";
import { machineRootHelperScript } from "../main/services/machineRootHelper";
import { rootHelperKnows } from "./diskPass";
import { machineMaintenanceHandler, machineOperations } from "./maintenance";

/**
 * An encrypted VM its owner removes (agreement on disk encryption, §11): it
 * erases its disk's key slots, answers, then powers off; a machine whose disk
 * is not encrypted has nothing to erase; only its owner's computer asks.
 */
async function stand(t: test.TestContext, encrypted: boolean) {
  const root = await mkdtemp(path.join(tmpdir(), "machine-retire-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const helperCalls: string[][] = [];
  const sent: Array<MachineMaintenanceProgressBody | MachineMaintenanceResultBody> = [];
  const runner = new MachineOperationRunner({
    journalPath: path.join(root, "maintenance-journal.json"),
    instanceId: () => "run-1",
    handle: machineMaintenanceHandler({ installRoot: path.join(root, "program"), userDataDir: root }, () => ({}), { waitFor: async () => undefined } as never, {
      encrypted: () => encrypted,
      helper: async (args) => { helperCalls.push(args); return ""; },
      powerOffAfterMs: 20
    }),
    send: async (body) => { sent.push(body); }
  });
  const retire = async () => {
    const requestId = randomUUID();
    await runner.request({ type: "machine.maintenance.request", requestId, expiresAt: new Date(Date.now() + 60_000).toISOString(), operation: { op: "machine.retire" } });
    const deadline = Date.now() + 5_000;
    let result: MachineMaintenanceResultBody | undefined;
    while (!(result = sent.find((body): body is MachineMaintenanceResultBody => body.type === "machine.maintenance.result" && body.requestId === requestId))) {
      if (Date.now() > deadline) throw new Error("No result.");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return result;
  };
  return { retire, helperCalls };
}

test("an encrypted machine its owner removes erases its disk key, answers, then powers off", async (t) => {
  const machine = await stand(t, true);
  assert.ok(machineOperations(true, () => true).includes("machine.retire"));
  const result = await machine.retire();
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.result, { retired: true });
  assert.deepEqual(machine.helperCalls, [["disk-retire"]], "the answer goes before it powers off");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(machine.helperCalls, [["disk-retire"], ["poweroff"]]);
});

test("a machine whose disk is not encrypted has no key to erase and does not offer to", async (t) => {
  const machine = await stand(t, false);
  assert.ok(!machineOperations(false, () => true).includes("machine.retire"));
  const result = await machine.retire();
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /not encrypted/);
  assert.deepEqual(machine.helperCalls, []);
});

test("a removal signed by any computer but the one that set the machine up does not pass its gate", () => {
  const owner = createDeviceIdentity(new Date().toISOString());
  const other = createDeviceIdentity(new Date().toISOString());
  const machine = createDeviceIdentity(new Date().toISOString());
  const room = "room-1";
  const envelope: MachineLinkEnvelope = {
    protocol: MACHINE_LINK_PROTOCOL, messageId: randomUUID(), sentAt: new Date().toISOString(),
    body: { type: "machine.maintenance.request", requestId: randomUUID(), expiresAt: new Date(Date.now() + 60_000).toISOString(), operation: { op: "machine.retire" } }
  };
  // What the machine checks (machineHost.handleMessage): the sender is its
  // pairing's issuer, with the issuer's key.
  const expected = { from: owner.originId, to: machine.originId, room, publicKeyDerBase64: owner.publicKeyDerBase64 };
  assert.equal(verifyMachineControl(signMachineControl(envelope, owner, room, machine.originId), expected), true);
  const forged = signMachineControl(envelope, other, room, machine.originId);
  assert.equal(verifyMachineControl(forged, expected), false);
  assert.equal(verifyMachineControl({ ...forged, authentication: { ...forged.authentication, from: owner.originId } } as MachineLinkEnvelope, expected), false);
});

test("a machine whose root helper came with an older program offers no erase, nor a move, until it has the newer one", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "machine-helper-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const helper = path.join(dir, "root-helper");
  assert.equal(rootHelperKnows("disk-retire", helper), false, "no helper");
  await writeFile(helper, machineRootHelperScript());
  for (const action of ["disk-retire", "disk-server", "kernel-trial", "apt"]) assert.equal(rootHelperKnows(action, helper), true, action);
  await writeFile(helper, machineRootHelperScript().replace("\n  disk-retire)", "\n  disk-retired-not)").replace("\n  disk-server)", "\n  disk-server-not)"));
  assert.equal(rootHelperKnows("disk-retire", helper), false);
  assert.ok(!machineOperations(true, (action) => rootHelperKnows(action, helper)).includes("machine.retire"));
});
