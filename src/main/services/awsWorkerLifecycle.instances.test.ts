import assert from "node:assert/strict";
import test from "node:test";
import { AwsWorkerLifecycle } from "./awsWorkerLifecycle";
import type { AwsWorkerHandle, AwsWorkerInstanceInfo, Ec2Client } from "./awsWorkerLifecycle";
import { CREDS } from "./cloudRunAws/test/lifecycleFixtures";

class FakeEc2Client implements Ec2Client {
  state: AwsWorkerInstanceInfo;
  readonly ingressCidrs = new Set<string>();
  readonly keyPairs = new Set<string>();
  readonly deletedKeyPairs: string[] = [];
  readonly securityGroupNames: string[] = [];
  readonly deletedSecurityGroups: string[] = [];
  readonly authorizedSecurityGroups: string[] = [];
  terminateError: Error | undefined;
  startCount = 0;
  stopCount = 0;

  constructor(initial?: Partial<AwsWorkerInstanceInfo>) {
    this.state = { instanceId: "i-123", state: "running", publicIp: "1.1.1.1", ...initial };
  }

  async resolveUbuntuImage(): Promise<{ imageId: string; rootDeviceName: string }> {
    return { imageId: "ami-ubuntu", rootDeviceName: "/dev/sda1" };
  }
  async keyPairExists(name: string): Promise<boolean> {
    return this.keyPairs.has(name);
  }
  async deleteKeyPair(name: string): Promise<void> {
    this.deletedKeyPairs.push(name);
    this.keyPairs.delete(name);
  }
  async ensureSecurityGroup(name: string): Promise<string> {
    this.securityGroupNames.push(name);
    return "sg-123";
  }
  async deleteSecurityGroup(securityGroupId: string): Promise<void> {
    this.deletedSecurityGroups.push(securityGroupId);
  }
  /** This device's one port 22 rule, renewed for where it is now. */
  async replaceDeviceSshIngress(sg: string, cidr: string): Promise<void> {
    this.authorizedSecurityGroups.push(sg);
    this.ingressCidrs.clear();
    this.ingressCidrs.add(cidr);
  }
  async describeInstance(): Promise<AwsWorkerInstanceInfo | undefined> {
    return this.state;
  }
  async startInstance(): Promise<void> {
    this.startCount += 1;
    this.state = { ...this.state, state: "running", publicIp: "2.2.2.2" };
  }
  async stopInstance(): Promise<void> {
    this.stopCount += 1;
    this.state = { ...this.state, state: "stopped", publicIp: undefined };
  }
  async terminateInstance(): Promise<void> {
    if (this.terminateError) {
      throw this.terminateError;
    }
    this.state = { ...this.state, state: "terminated", publicIp: undefined };
  }
}

function lifecycleWith(client: FakeEc2Client, overrides = {}): AwsWorkerLifecycle {
  return new AwsWorkerLifecycle({
    createEc2Client: () => client,
    currentPublicIp: async () => "203.0.113.9",
    waitForState: async (poll, predicate) => {
      const info = await poll();
      if (!predicate(info)) {
        throw new Error("predicate not satisfied in test");
      }
      return info;
    },
    ...overrides
  });
}

const HANDLE: AwsWorkerHandle = {
  instanceId: "i-123",
  securityGroupId: "sg-123",
  keyName: "aa-key",
  privateKeyPath: "/tmp/aa-key",
  region: "us-east-1"
};

test("ensureRunning starts a stopped instance and rebuilds ingress to the current IP", async () => {
  const client = new FakeEc2Client({ state: "stopped", publicIp: undefined });
  const info = await lifecycleWith(client).ensureRunning(CREDS, HANDLE);
  assert.equal(client.startCount, 1);
  assert.equal(info.publicIp, "2.2.2.2");
  assert.deepEqual([...client.ingressCidrs], ["203.0.113.9/32"]);
});

test("a stop under way is waited for to its end: a stopped instance is started, one started meanwhile is not started again, one deleted fails at once", async () => {
  const waitingThrough = (client: FakeEc2Client, after: Partial<AwsWorkerInstanceInfo>) => lifecycleWith(client, {
    waitForState: async (poll: () => Promise<AwsWorkerInstanceInfo | undefined>, predicate: (info: AwsWorkerInstanceInfo | undefined) => boolean) => {
      if (client.state.state === "stopping") client.state = { ...client.state, ...after };
      const info = await poll();
      if (!predicate(info)) throw new Error("predicate not satisfied in test");
      return info;
    }
  });
  const stopped = new FakeEc2Client({ state: "stopping", publicIp: undefined });
  assert.equal((await waitingThrough(stopped, { state: "stopped" }).ensureRunning(CREDS, HANDLE)).publicIp, "2.2.2.2");
  assert.equal(stopped.startCount, 1);
  // The User's server started it again before a look saw it stopped.
  const restarted = new FakeEc2Client({ state: "stopping", publicIp: undefined });
  assert.equal((await waitingThrough(restarted, { state: "running", publicIp: "3.3.3.3" }).ensureRunning(CREDS, HANDLE)).publicIp, "3.3.3.3");
  assert.equal(restarted.startCount, 0);
  const deleted = new FakeEc2Client({ state: "stopping", publicIp: undefined });
  await assert.rejects(waitingThrough(deleted, { state: "terminated" }).ensureRunning(CREDS, HANDLE), /no longer exists/);
  assert.equal(deleted.startCount, 0);
});

test("without starting, a stopped instance is left stopped and a running one still gets this device's SSH access", async () => {
  const stopped = new FakeEc2Client({ state: "stopped", publicIp: undefined });
  await assert.rejects(lifecycleWith(stopped).ensureRunning(CREDS, HANDLE, "device", { start: false }), /is stopped, so nothing was started/);
  assert.equal(stopped.startCount, 0);
  const stopping = new FakeEc2Client({ state: "stopping", publicIp: undefined });
  await assert.rejects(lifecycleWith(stopping).ensureRunning(CREDS, HANDLE, "device", { start: false }), /is stopping/);
  assert.equal(stopping.startCount, 0, "a stop under way is not undone");
  const running = new FakeEc2Client({ state: "running", publicIp: "1.1.1.1" });
  const info = await lifecycleWith(running).ensureRunning(CREDS, HANDLE, "device", { start: false });
  assert.equal(info.publicIp, "1.1.1.1");
  assert.deepEqual([...running.ingressCidrs], ["203.0.113.9/32"], "a laptop on a new network can still reach the machine");
});

test("ensureRunning permits an EC2 root-volume state that is not known yet", async () => {
  const client = new FakeEc2Client({
    state: "running",
    publicIp: "1.1.1.1",
    rootVolumeBackedByEbs: undefined
  });
  const ip = await lifecycleWith(client).ensureRunning(CREDS, HANDLE);
  assert.equal(ip.publicIp, "1.1.1.1");
});

test("ensureRunning rejects an explicitly instance-store-backed root volume", async () => {
  const client = new FakeEc2Client({
    state: "running",
    publicIp: "1.1.1.1",
    rootVolumeBackedByEbs: false
  });
  await assert.rejects(
    () => lifecycleWith(client).ensureRunning(CREDS, HANDLE),
    /not backed by persistent EBS storage/
  );
});

test("ensureRunning on a running instance does not start again but still refreshes ingress", async () => {
  const client = new FakeEc2Client({ state: "running", publicIp: "5.5.5.5" });
  client.ingressCidrs.add("198.51.100.1/32");
  const info = await lifecycleWith(client).ensureRunning(CREDS, HANDLE);
  assert.equal(client.startCount, 0);
  assert.equal(info.publicIp, "5.5.5.5");
  assert.deepEqual([...client.ingressCidrs], ["203.0.113.9/32"], "the rule from an old address is replaced");
});

test("ensureRunning refuses a terminated instance", async () => {
  const client = new FakeEc2Client({ state: "terminated", publicIp: undefined });
  await assert.rejects(() => lifecycleWith(client).ensureRunning(CREDS, HANDLE), /no longer exists/);
});

test("deleteWorker terminates the instance and cleans up key material and security group", async () => {
  const client = new FakeEc2Client({ state: "running", publicIp: "1.1.1.1" });
  const deletedLocalKeys: string[] = [];
  await lifecycleWith(client, {
    deleteKeyMaterial: async (keyName: string) => {
      deletedLocalKeys.push(keyName);
    }
  }).deleteWorker(CREDS, HANDLE);
  assert.equal(client.state.state, "terminated");
  assert.deepEqual(client.deletedKeyPairs, ["aa-key"]);
  assert.deepEqual(deletedLocalKeys, ["aa-key"]);
  assert.deepEqual(client.deletedSecurityGroups, ["sg-123"]);
});

test("deleteWorker of an instance AWS already says is gone terminates nothing and still cleans up", async () => {
  const client = new FakeEc2Client({ state: "terminated", publicIp: undefined });
  client.terminateError = Object.assign(new Error("You are not authorized to perform this operation."), { name: "UnauthorizedOperation" });
  const deletedLocalKeys: string[] = [];
  let waited = false;
  const result = await lifecycleWith(client, {
    deleteKeyMaterial: async (keyName: string) => { deletedLocalKeys.push(keyName); },
    waitForState: async () => { waited = true; return undefined; }
  }).deleteWorker(CREDS, HANDLE, { alreadyGone: true });
  assert.deepEqual(result, { terminationConfirmed: true, cleanupFailures: [] });
  assert.equal(waited, false, "nothing to wait for");
  assert.deepEqual(client.deletedKeyPairs, ["aa-key"]);
  assert.deepEqual(deletedLocalKeys, ["aa-key"]);
  assert.deepEqual(client.deletedSecurityGroups, ["sg-123"]);
});

test("deleteWorker retains every access resource when termination fails", async () => {
  const client = new FakeEc2Client({ state: "running", publicIp: "1.1.1.1" });
  client.terminateError = new Error("AccessDenied");
  const result = await lifecycleWith(client).deleteWorker(CREDS, HANDLE);
  assert.equal(result.terminateFailed, "AccessDenied");
  assert.equal(client.state.state, "running");
  assert.equal(result.terminationConfirmed, false);
  assert.deepEqual(client.deletedKeyPairs, []);
  assert.deepEqual(client.deletedSecurityGroups, []);
});

test("deleteWorker treats an unverified termination wait as fatal and skips cleanup", async () => {
  const client = new FakeEc2Client({ state: "running", publicIp: "1.1.1.1" });
  const result = await lifecycleWith(client, {
    waitForState: async () => { throw new Error("wait timed out"); }
  }).deleteWorker(CREDS, HANDLE);
  assert.equal(result.terminationConfirmed, false);
  assert.equal(result.terminateFailed, "wait timed out");
  assert.deepEqual(client.deletedKeyPairs, []);
  assert.deepEqual(client.deletedSecurityGroups, []);
});

test("deleteWorker waits up to three minutes before first security group cleanup", async () => {
  const client = new FakeEc2Client({ state: "running", publicIp: "1.1.1.1" });
  let observedTimeout = 0;
  await lifecycleWith(client, {
    waitForState: async (_poll: () => Promise<AwsWorkerInstanceInfo | undefined>, _predicate: (info: AwsWorkerInstanceInfo | undefined) => boolean, timeoutMs: number) => {
      observedTimeout = timeoutMs;
      return { instanceId: "i-123", state: "terminated" };
    }
  }).deleteWorker(CREDS, HANDLE);
  assert.equal(observedTimeout, 3 * 60_000);
});

test("stopWorker stops a running instance without terminating it", async () => {
  const client = new FakeEc2Client({ state: "running", publicIp: "1.1.1.1" });
  await lifecycleWith(client).stopWorker(CREDS, HANDLE);
  assert.equal(client.stopCount, 1);
  assert.equal(client.state.state, "stopped");
});

test("stopWorker is a no-op for an already stopped instance", async () => {
  const client = new FakeEc2Client({ state: "stopped", publicIp: undefined });
  await lifecycleWith(client).stopWorker(CREDS, HANDLE);
  assert.equal(client.stopCount, 0);
  assert.equal(client.state.state, "stopped");
});

test("connections to a machine this app made read the app's known hosts first; others are as before", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { createHeadlessPlatform, setHostPlatform } = await import("../platform");
  const { cloudRunSshOptionArgs } = await import("./cloudRunWorkers");
  const userData = await mkdtemp(path.join(tmpdir(), "aa user data "));
  try {
    setHostPlatform(createHeadlessPlatform({ userDataDir: userData, appVersion: "test" }));
    const made = cloudRunSshOptionArgs({ host: "1.2.3.4", hostKeyAlias: "accordagents-i-0123456789abcdef0" });
    const known = made[made.indexOf("HostKeyAlias=accordagents-i-0123456789abcdef0") + 2];
    assert.equal(known, `UserKnownHostsFile="${path.join(userData, "cloud-runs-keys", "known_hosts").replace(/\\/g, "\\\\")}" ~/.ssh/known_hosts`);
    assert.ok(made.includes("StrictHostKeyChecking=accept-new"), "a machine made before still connects as it did");
    const other = cloudRunSshOptionArgs({ host: "1.2.3.4", hostKeyAlias: "my-own-box" });
    assert.ok(!other.some((arg) => arg.startsWith("UserKnownHostsFile=")), "a machine the User set up herself is as before");
  } finally {
    await rm(userData, { recursive: true, force: true });
  }
});

test("a Windows connection asks for no shared connection: Windows OpenSSH exits at once when it is asked for one", async () => {
  const { cloudRunSshOptionArgs } = await import("./cloudRunWorkers");
  const args = cloudRunSshOptionArgs({ host: "1.2.3.4", user: "ubuntu", identityFile: "C:\\Users\\a b\\key.pem" }, "win32");
  assert.ok(!args.some((arg) => /^Control(Master|Path|Persist)=/.test(arg)), args.join(" "));
  assert.deepEqual(args.slice(args.indexOf("-i"), args.indexOf("-i") + 2), ["-i", "C:\\Users\\a b\\key.pem"]);
});
