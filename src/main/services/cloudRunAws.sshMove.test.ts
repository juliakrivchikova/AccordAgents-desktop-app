import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { AwsWorkerHandleInfo, CloudRunWorkerSettings } from "../../shared/types";
import { CommandError } from "./command";
import { ownKeyRemovalScript } from "./cloudRunAws/setup/sshCleanup";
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

// ---- what is left of SSH goes once nothing depends on it (2.9) ------------

const MOVED_ID = "i-0abc0000000000001";
const KEY_BODY = "AAAAC3NzaC1lZDI1NTE5AAAAIOwnkey0000000000000000000000000000000000";

class CleanupEc2 extends FakeEc2Client {
  ingress: string[] = [];
  revokedIngress: string[] = [];
  async replaceDeviceSshIngress(securityGroupId: string, cidr: string, deviceId: string): Promise<void> {
    this.ingress.push(`${securityGroupId} ${cidr} ${deviceId}`);
  }
  async revokeDeviceSshIngress(securityGroupId: string, deviceId: string): Promise<void> {
    this.revokedIngress.push(`${securityGroupId} ${deviceId}`);
  }
}

function sshFailure(exitCode: number, stdout = "", stderr = ""): CommandError {
  return new CommandError(`ssh exited with ${exitCode}`, { command: "ssh", args: [], stdout, stderr, exitCode, timedOut: false });
}

async function cleanupSetup(options: { ssh?: (script: string) => Promise<void>; keyFiles?: boolean; state?: "running" | "stopped" } = {}) {
  const keyDir = await mkdtemp(path.join(tmpdir(), "aa-ssh-cleanup-"));
  const keyPath = path.join(keyDir, "accordagents-worker-mine.pem");
  if (options.keyFiles !== false) {
    await writeFile(keyPath, "private", { mode: 0o600 });
    await writeFile(`${keyPath}.pub`, `ssh-ed25519 ${KEY_BODY} accordagents-worker-mine\n`);
  }
  const settings = new MoveSettings();
  settings.credentials = NEW_CREDS;
  settings.handle = movedHandle({ ...LEGACY, instanceId: MOVED_ID, keyName: "accordagents-worker-mine", accessKeyName: "accordagents-worker-mine" }, "2026-12-19T10:00:00.000Z");
  settings.machines = [{ id: "m1", awsInstanceId: MOVED_ID, lastHello: hello(true) }] as typeof settings.machines;
  settings.installs = [{ machineId: "m1", target: { host: "203.0.113.20", user: "ubuntu", hostKeyAlias: `accordagents-${MOVED_ID}` },
    installRoot: "/home/ubuntu/accordagents-cloud-a", userDataDir: "/home/ubuntu/.accordagents/cloud-a", serviceName: "accordagents-cloud-a", serviceScope: "system",
    transitionedAt: "2026-12-19T09:59:00.000Z" }];
  const client = new CleanupEc2({ instanceId: MOVED_ID, state: options.state ?? "running", publicIp: "203.0.113.30", keyName: "accordagents-worker-mine", securityGroupId: LEGACY.securityGroupId });
  client.discovered = [{ instanceId: MOVED_ID, state: "running", keyName: "accordagents-worker-mine", region: "us-east-1" }];
  const sshCalls: Array<{ worker: CloudRunWorkerSettings; script: string }> = [];
  const forgotten: string[] = [];
  let clock = Date.parse("2026-12-19T11:00:00.000Z");
  const service = serviceWith(settings, new Map([[NEW_CREDS.accessKeyId, client]]), {
    privateKeyPathForKeyName: (name) => path.join(keyDir, `${name}.pem`),
    currentPublicIp: async () => "198.51.100.77",
    sshExec: async (worker, script) => { sshCalls.push({ worker, script }); await options.ssh?.(script); },
    forgetSshKeys: async (keyName, instanceId) => { forgotten.push(`${keyName} ${instanceId}`); },
    now: () => clock
  });
  return { settings, client, service, sshCalls, forgotten, keyDir, advance: (ms: number) => { clock += ms; } };
}

test("once every environment moved, this computer's key leaves the instance, then its key pair, port 22 rule and local keys go", async () => {
  const { settings, client, service, sshCalls, forgotten } = await cleanupSetup();
  assert.equal(await service.noteMachinesMoved(), false, "the instance had moved already");
  assert.equal(sshCalls.length, 1);
  assert.equal(sshCalls[0].worker.host, "203.0.113.30");
  assert.equal(sshCalls[0].worker.hostKeyAlias, `accordagents-${MOVED_ID}`, "still checked against the host key it was pinned to");
  assert.match(sshCalls[0].script, new RegExp(KEY_BODY));
  assert.deepEqual(client.ingress, [`${LEGACY.securityGroupId} 198.51.100.77/32 device-a`], "its own rule names where it is now");
  assert.deepEqual(client.revokedIngress, [`${LEGACY.securityGroupId} device-a`]);
  assert.deepEqual(client.deletedKeyPairs, ["accordagents-worker-mine"]);
  assert.deepEqual(forgotten, [`accordagents-worker-mine ${MOVED_ID}`]);
  assert.ok(settings.handle?.legacySsh?.keyRemovedAt);
  assert.ok(settings.handle?.legacySsh?.cleanedAt);
  await service.noteMachinesMoved();
  assert.equal(sshCalls.length, 1, "nothing is left to do");
});

test("an environment on the instance that has not moved keeps the key there and everything else; the look comes back later by itself", async () => {
  const { settings, client, service, sshCalls, advance } = await cleanupSetup({ ssh: async () => { throw sshFailure(3, "waiting= accordagents-cloud-b\n"); } });
  await service.noteMachinesMoved();
  assert.equal(settings.handle?.legacySsh?.keyRemovedAt, undefined);
  assert.deepEqual(client.deletedKeyPairs, []);
  assert.deepEqual(client.revokedIngress, []);
  await service.noteMachinesMoved();
  assert.equal(sshCalls.length, 1, "not on every hello");
  advance(15 * 60_000);
  await service.noteMachinesMoved();
  assert.equal(sshCalls.length, 2);
});

test("a stopped instance is not started for it: the key waits until it runs", async () => {
  const { settings, service, sshCalls } = await cleanupSetup({ state: "stopped" });
  await service.noteMachinesMoved();
  assert.equal(sshCalls.length, 0);
  assert.equal(settings.handle?.legacySsh?.keyRemovedAt, undefined);
});

test("a key the instance already refuses, or whose private half is gone, counts as off the instance", async () => {
  const refused = await cleanupSetup({ ssh: async () => { throw sshFailure(255, "", "ubuntu@203.0.113.30: Permission denied (publickey)."); } });
  await refused.service.noteMachinesMoved();
  assert.ok(refused.settings.handle?.legacySsh?.cleanedAt);
  const lost = await cleanupSetup({ keyFiles: false });
  await lost.service.noteMachinesMoved();
  assert.equal(lost.sshCalls.length, 0);
  assert.ok(lost.settings.handle?.legacySsh?.cleanedAt);
});

test("the key pair, port 22 and local keys stay while another machine set up over SSH has not moved, or another instance was launched with the key pair", async () => {
  const { settings, client, service, forgotten, advance } = await cleanupSetup();
  // A machine on another instance (stopped now) this computer set up over SSH.
  settings.machines.push({ id: "m9", lastHello: hello(false) } as typeof settings.machines[number]);
  settings.installs.push({ ...settings.installs[0], machineId: "m9", transitionedAt: undefined, target: { host: "203.0.113.99", user: "ubuntu", hostKeyAlias: "accordagents-i-0abc0000000000009" } });
  await service.noteMachinesMoved();
  assert.ok(settings.handle?.legacySsh?.keyRemovedAt, "its own key left this instance");
  assert.equal(settings.handle?.legacySsh?.cleanedAt, undefined);
  assert.deepEqual(client.deletedKeyPairs, []);
  assert.deepEqual(forgotten, []);
  settings.machines = settings.machines.filter((machine) => machine.id !== "m9");
  client.discovered.push({ instanceId: "i-0abc0000000000009", state: "stopped", keyName: "accordagents-worker-mine", region: "us-east-1" });
  advance(15 * 60_000);
  await service.noteMachinesMoved();
  assert.deepEqual(client.deletedKeyPairs, [], "an instance launched with it still depends on it");
  client.discovered.pop();
  advance(15 * 60_000);
  await service.noteMachinesMoved();
  assert.deepEqual(client.deletedKeyPairs, ["accordagents-worker-mine"]);
});

test("deleting a moved instance takes this computer's key pair, local key and the instance's group along, as before its move", async () => {
  const { client, service } = await cleanupSetup();
  await service.deleteWorker();
  assert.deepEqual(client.terminatedInstances, [MOVED_ID]);
  assert.deepEqual(client.deletedKeyPairs, ["accordagents-worker-mine"]);
  assert.deepEqual(client.deletedSecurityGroups, [LEGACY.securityGroupId]);
});

test("the removal script takes only this key's line, and only when every machine service has its watchdog", async () => {
  const script = ownKeyRemovalScript(KEY_BODY);
  assert.throws(() => ownKeyRemovalScript("AAAA'; touch pwned"), /Not an SSH public key/);
  const dir = await mkdtemp(path.join(tmpdir(), "aa-ssh-script-"));
  const keys = path.join(dir, "authorized_keys");
  await writeFile(keys, `ssh-ed25519 ${KEY_BODY} accordagents-worker-mine\nssh-ed25519 AAAAotherkey other@laptop\nssh-ed25519 ${KEY_BODY} launch-key\n`);
  // The part after the check, run against a copy: sudo and systemd are the instance's.
  const removal = script.slice(script.indexOf("f=\"$HOME/.ssh/authorized_keys\"")).replace("f=\"$HOME/.ssh/authorized_keys\"", `f=${JSON.stringify(keys)}`);
  execFileSync("sh", ["-c", removal]);
  assert.equal(await readFile(keys, "utf8"), "ssh-ed25519 AAAAotherkey other@laptop\n");
  execFileSync("sh", ["-n", "-c", script]);
});
