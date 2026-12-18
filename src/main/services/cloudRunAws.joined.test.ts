import assert from "node:assert/strict";
import test from "node:test";
import type { AwsWorkerInstanceInfo } from "./awsWorkerLifecycle";
import type { MachineMaintenanceOperation } from "../../shared/machineMaintenance";
import { normalizeAwsWorkerHandle } from "./settings/aws/storedAws";
import { FakeEc2Client, FakeSettings, NEW_CREDS, serviceWith } from "./cloudRunAws/test/awsFixtures";

/** An instance launched with no key pair (it joined the server by itself). */
const JOINED: AwsWorkerInstanceInfo = {
  instanceId: "i-0joined00000000001", state: "running", region: "us-east-1", instanceType: "t3.medium",
  securityGroupId: "sg-machines", rootVolumeSizeGb: 40, rootVolumeId: "vol-joined", rootVolumeBackedByEbs: true
};

function joinedSetup(): { settings: FakeSettings; client: FakeEc2Client; keysMade: string[]; launches: unknown[]; operations: Array<[string, MachineMaintenanceOperation]> } {
  const settings = new FakeSettings();
  settings.credentials = NEW_CREDS;
  const client = new FakeEc2Client({ ...JOINED });
  return { settings, client, keysMade: [], launches: [], operations: [] };
}

test("a new instance joins the server by itself: no key pair is made, nothing is let in, and its handle has no key", async () => {
  const { settings, client, keysMade, launches } = joinedSetup();
  const service = serviceWith(settings, new Map([[NEW_CREDS.accessKeyId, client]]), {
    generateKeyMaterial: async () => { keysMade.push("key"); throw new Error("no key for a joined instance"); },
    joinedLaunch: async (_credentials, spec) => {
      launches.push(spec);
      client.discovered = [{ ...JOINED }];
      return { instanceId: JOINED.instanceId };
    }
  });
  const prepared = await service.prepareWorker({ operationId: "op-joined" });
  assert.equal(launches.length, 1);
  assert.equal(prepared.handle.joined, true);
  assert.equal(prepared.handle.keyName, "");
  assert.equal(prepared.handle.accessKeyName, undefined);
  assert.deepEqual(keysMade, []);
  assert.deepEqual(client.importedKeyPairs, []);
  assert.equal(settings.handle?.joined, true, "the keyless handle is what is saved");
  await assert.rejects(service.ensurePreparedRunning(prepared), /reached through your server, not over SSH/);
  client.state = { ...JOINED, state: "stopped" };
  await service.ensureJoinedRunning(prepared);
  assert.equal(client.state?.state, "running", "a stopped instance is started");
  assert.deepEqual(client.authorizedCidrs, [], "no SSH ingress is opened for it");
});

test("an instance found without a key pair is taken as joined: no key is made for it, and a second setup launches nothing", async () => {
  const { settings, client, keysMade, launches } = joinedSetup();
  client.discovered = [{ ...JOINED }];
  const service = serviceWith(settings, new Map([[NEW_CREDS.accessKeyId, client]]), {
    generateKeyMaterial: async () => { keysMade.push("key"); throw new Error("no key for a joined instance"); },
    joinedLaunch: async () => { launches.push("again"); return { instanceId: "i-other" }; }
  });
  const prepared = await service.prepareWorker({ operationId: "op-second" });
  assert.equal(prepared.handle.joined, true);
  assert.equal(prepared.handle.adopted, true);
  assert.deepEqual(keysMade, []);
  assert.deepEqual(launches, []);
});

test("deleting a joined instance deletes no key pair and leaves the group every machine shares", async () => {
  const { settings, client } = joinedSetup();
  client.discovered = [{ ...JOINED }];
  const service = serviceWith(settings, new Map([[NEW_CREDS.accessKeyId, client]]));
  await service.prepareWorker({ operationId: "op-delete" });
  await service.deleteWorker();
  assert.deepEqual(client.terminatedInstances, [JOINED.instanceId]);
  assert.deepEqual(client.deletedKeyPairs, []);
  assert.deepEqual(client.deletedSecurityGroups, []);
});

test("growing a joined instance's disk asks its machine to grow the file system, never SSH", async () => {
  const { settings, client, operations } = joinedSetup();
  client.discovered = [{ ...JOINED }];
  settings.awsRootVolumeSizeGb = 64;
  const service = serviceWith(settings, new Map([[NEW_CREDS.accessKeyId, client]]), {
    sshExec: async () => { throw new Error("no SSH to a joined instance"); },
    joinedOperate: async (instanceId, operation) => { operations.push([instanceId, operation]); return { sizeGb: 64 }; }
  });
  const prepared = await service.prepareWorker({ operationId: "op-grow", rootVolumeSizeGb: 64 });
  assert.equal(prepared.mismatch?.diskTooSmall, true);
  const grown = await service.growDisk(prepared);
  assert.deepEqual(client.modifiedSizes, [64]);
  assert.deepEqual(operations, [[JOINED.instanceId, { op: "disk.grow" }]]);
  assert.equal(grown.handle.joined, true);
  assert.equal(grown.handle.keyName, "");
});

test("a saved joined handle keeps no key, and a handle without a key that did not join is not kept", () => {
  const stored = { instanceId: JOINED.instanceId, securityGroupId: "sg-machines", keyName: "", region: "us-east-1", instanceType: "t3.medium", joined: true, createdAt: "t" };
  const joined = normalizeAwsWorkerHandle(stored);
  assert.equal(joined?.joined, true);
  assert.equal(joined?.keyName, "");
  assert.equal(joined?.accessKeyName, undefined);
  assert.equal(normalizeAwsWorkerHandle({ ...stored, joined: undefined }), undefined);
});
