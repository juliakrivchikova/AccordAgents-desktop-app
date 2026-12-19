import assert from "node:assert/strict";
import test from "node:test";
import type { AwsWorkerHandleInfo } from "../../shared/types";
import type { MachineRecord } from "../../shared/machineLink";
import type { AwsWorkerInstanceInfo } from "./awsWorkerLifecycle";
import { normalizeAwsWorkerHandle } from "./settings/aws/storedAws";
import { InstalledPrograms } from "./cloudRunAws/programs/installedPrograms";
import { SshMove } from "./cloudRunAws/setup/sshMove";
import type { AwsDependencies } from "./cloudRunAws/dependencies";
import { movedHandle } from "./cloudRunAws/access/handles";
import { FakeEc2Client, FakeSettings, NEW_CREDS, serviceWith } from "./cloudRunAws/test/awsFixtures";

// The one-time move off SSH (agreement «единый механизм обслуживания машин
// через сервер», 2.9): an instance set up over SSH becomes a joined one once
// every machine of this computer's on it updates itself through the server.

const LEGACY: AwsWorkerHandleInfo = {
  instanceId: "i-0legacy0000000001", securityGroupId: "sg-legacy", keyName: "accordagents-worker-old", accessKeyName: "accordagents-access-old",
  region: "us-east-1", instanceType: "t3.medium", lastKnownHost: "203.0.113.20", createdAt: "2026-07-03T00:00:00.000Z"
};

class MoveSettings extends FakeSettings {
  saves = 0;
  async updateMachine(record: MachineRecord): Promise<boolean> {
    this.machines = this.machines.map((machine) => machine.id === record.id ? record as typeof machine : machine);
    return true;
  }
  override async saveAwsWorkerHandle(handle: AwsWorkerHandleInfo | undefined): Promise<void> {
    this.saves += 1;
    await super.saveAwsWorkerHandle(handle);
  }
}

function hello(updatesItself: boolean): MachineRecord["lastHello"] {
  return { maintenance: { updatesItself } } as MachineRecord["lastHello"];
}

function moveWith(settings: MoveSettings): { move: SshMove; log: string[] } {
  const log: string[] = [];
  const deps = { settings, logger: (event: string) => { log.push(event); }, now: () => Date.parse("2026-12-19T10:00:00.000Z") } as unknown as AwsDependencies;
  return { move: new SshMove({ installedPrograms: new InstalledPrograms(deps) }, deps), log };
}

function legacySetup(): MoveSettings {
  const settings = new MoveSettings();
  settings.handle = { ...LEGACY };
  // One machine names the instance; the other was installed over its pinned
  // host key and has no instance id yet.
  settings.machines = [
    { id: "m1", awsInstanceId: LEGACY.instanceId, lastHello: hello(true) },
    { id: "m2", lastHello: hello(false) }
  ] as typeof settings.machines;
  settings.installs = [{
    machineId: "m2", target: { host: "203.0.113.20", user: "ubuntu", hostKeyAlias: `accordagents-${LEGACY.instanceId}` },
    installRoot: "/home/ubuntu/accordagents-machine", userDataDir: "/home/ubuntu/.accordagents/machine", serviceName: "accordagents-machine-2", serviceScope: "system"
  }];
  return settings;
}

test("the instance stays an SSH one while any of its machines has not moved, and becomes a joined one once all have", async () => {
  const settings = legacySetup();
  const { move, log } = moveWith(settings);
  assert.equal(await move.noteMoved(), false);
  assert.deepEqual(settings.handle, LEGACY, "nothing changes while one machine still waits for its move");
  assert.equal(settings.saves, 0);

  settings.machines[1] = { ...settings.machines[1], lastHello: hello(true) } as typeof settings.machines[number];
  assert.equal(await move.noteMoved(), true);
  const handle = settings.handle as AwsWorkerHandleInfo;
  assert.equal(handle.joined, true);
  assert.equal(handle.keyName, "");
  assert.equal(handle.accessKeyName, undefined);
  assert.equal(handle.lastKnownHost, undefined, "its address no longer names it");
  assert.deepEqual(handle.legacySsh, { accessKeyName: "accordagents-access-old", movedAt: "2026-12-19T10:00:00.000Z" }, "the key names are kept for the cleanup");
  assert.equal(settings.machines.find((machine) => machine.id === "m2")?.awsInstanceId, LEGACY.instanceId, "its id, not the pinned host key, names it from now on");
  assert.deepEqual(log, ["aws-worker.moved-off-ssh"]);

  assert.equal(await move.noteMoved(), false, "a joined instance is not moved again");
  assert.equal(settings.saves, 1);
});

test("an instance with none of this computer's machines on it is not taken as moved", async () => {
  const settings = new MoveSettings();
  settings.handle = { ...LEGACY };
  const { move } = moveWith(settings);
  assert.equal(await move.noteMoved(), false);
  assert.deepEqual(settings.handle, LEGACY);
});

test("hellos arriving together move the instance once", async () => {
  const settings = legacySetup();
  settings.machines[1] = { ...settings.machines[1], lastHello: hello(true) } as typeof settings.machines[number];
  const { move } = moveWith(settings);
  const results = await Promise.all([move.noteMoved(), move.noteMoved(), move.noteMoved()]);
  assert.deepEqual(results, [true, true, true], "the second and third share the first look");
  assert.equal(settings.saves, 1);
});

test("a saved moved handle keeps its key names; one that is not joined, or names none, keeps no such record", () => {
  const moved = movedHandle(LEGACY, "2026-12-19T10:00:00.000Z");
  assert.deepEqual(normalizeAwsWorkerHandle(JSON.parse(JSON.stringify(moved)))?.legacySsh, moved.legacySsh);
  assert.equal(normalizeAwsWorkerHandle({ ...moved, legacySsh: { movedAt: "t" } })?.legacySsh, undefined);
  assert.equal(normalizeAwsWorkerHandle({ ...LEGACY, legacySsh: moved.legacySsh })?.legacySsh, undefined, "an SSH handle has its keys in place");
});

test("a moved instance keeps its key pair on AWS yet is set up and grown through the server, its key names kept", async () => {
  const settings = new MoveSettings();
  settings.credentials = NEW_CREDS;
  settings.handle = movedHandle(LEGACY, "2026-12-19T10:00:00.000Z");
  settings.awsRootVolumeSizeGb = 64;
  // AWS still lists the key pair it was launched with: that cannot change.
  const info: AwsWorkerInstanceInfo = {
    instanceId: LEGACY.instanceId, state: "running", region: "us-east-1", instanceType: "t3.medium", keyName: LEGACY.keyName,
    securityGroupId: LEGACY.securityGroupId, rootVolumeSizeGb: 40, rootVolumeId: "vol-legacy", rootVolumeBackedByEbs: true
  };
  const client = new FakeEc2Client({ ...info });
  client.discovered = [{ ...info }];
  const operations: string[] = [];
  const service = serviceWith(settings, new Map([[NEW_CREDS.accessKeyId, client]]), {
    generateKeyMaterial: async () => { throw new Error("no key for a moved instance"); },
    sshExec: async () => { throw new Error("no SSH to a moved instance"); },
    joinedOperate: async (instanceId, operation) => { operations.push(`${instanceId}:${operation.op}`); return { sizeGb: 64 }; }
  });
  const prepared = await service.prepareWorker({ operationId: "op-moved", rootVolumeSizeGb: 64 });
  assert.equal(prepared.handle.joined, true);
  assert.deepEqual(prepared.handle.legacySsh, settings.handle?.legacySsh);
  assert.deepEqual(client.importedKeyPairs, []);
  const grown = await service.growDisk(prepared);
  assert.deepEqual(operations, [`${LEGACY.instanceId}:disk.grow`]);
  assert.deepEqual(grown.handle.legacySsh?.accessKeyName, "accordagents-access-old");
  assert.deepEqual(client.authorizedCidrs, [], "nothing is let in over SSH");
});
