import assert from "node:assert/strict";
import test from "node:test";
import type { AwsWorkerInstanceInfo } from "./awsWorkerLifecycle";
import { FakeEc2Client, FakeSettings, InstancesEc2Client, NEW_CREDS, serviceWith } from "./cloudRunAws/test/awsFixtures";
import { joinedHandleFromInfo } from "./cloudRunAws/access/handles";

/** An instance that joined the server, launched with `clientToken`. */
function joined(instanceId: string, clientToken: string, extra: Partial<AwsWorkerInstanceInfo> = {}): AwsWorkerInstanceInfo {
  return { instanceId, state: "stopped", region: "us-east-1", instanceType: "t3.small", securityGroupId: "sg-machines", rootVolumeSizeGb: 8, clientToken, ...extra };
}

/** The AWS page's instance, launched with its setup's token, and a machine
 *  of its own, launched with its invite's id. */
const PAGE = joined("i-page", "setup-token");
const OWN_MACHINE = joined("i-machine", "invite-machine", { state: "running" });
const INVITES = [
  { inviteId: "invite-page", state: "accepted", aws: { launchToken: "setup-token" } },
  { inviteId: "invite-machine", state: "accepted", aws: { launchToken: "invite-machine" } }
];

function account(...instances: AwsWorkerInstanceInfo[]) {
  const settings = new FakeSettings();
  settings.credentials = NEW_CREDS;
  settings.invites = INVITES;
  const client = new InstancesEc2Client(...instances);
  const found: string[] = [];
  const service = serviceWith(settings, new Map([[NEW_CREDS.accessKeyId, client]]), {
    // As launchOncePerToken: a token of an instance that is there launches nothing.
    joinedLaunch: async (_credentials, spec) => {
      const live = [...client.instances.values()].find((info) => info.clientToken === spec.clientToken && info.state !== "terminated");
      if (!live) return client.launchJoined(spec);
      found.push(live.instanceId);
      return { instanceId: live.instanceId };
    }
  });
  return { settings, client, service, found };
}

test("this computer's saved instance starts whatever other instances the account holds", async () => {
  for (const order of [[PAGE, OWN_MACHINE], [OWN_MACHINE, PAGE]]) {
    const { settings, client, service, found } = account(...order);
    settings.handle = joinedHandleFromInfo(PAGE, true);
    const prepared = await service.prepareWorker({ operationId: "start" });
    assert.equal(prepared.info.instanceId, "i-page");
    assert.equal(settings.handle?.instanceId, "i-page");
    assert.deepEqual([client.launches.length, found], [0, ["i-page"]]);
    assert.equal((await service.prepareWorker({ operationId: "resize", expectedInstanceId: "i-page" })).info.instanceId, "i-page");
  }
});

test("an instance another computer launched, saved here, starts beside a machine of this computer", async () => {
  const { settings, service, found } = account(OWN_MACHINE, joined("i-shared", "elsewhere"));
  settings.handle = joinedHandleFromInfo(joined("i-shared", "elsewhere"), false);
  assert.equal((await service.prepareWorker({ operationId: "start" })).info.instanceId, "i-shared");
  assert.deepEqual(found, []);
});

test("a saved instance in another region is found though the keys' own region holds another one", async () => {
  const settings = new FakeSettings();
  settings.credentials = NEW_CREDS;
  settings.handle = joinedHandleFromInfo(joined("i-eu", "elsewhere", { region: "eu-west-1" }), false);
  const east = new FakeEc2Client();
  east.enabledRegions = ["us-east-1", "eu-west-1"];
  east.discovered = [OWN_MACHINE];
  const west = new FakeEc2Client();
  west.discovered = [joined("i-eu", "elsewhere", { region: "eu-west-1" })];
  const service = serviceWith(settings, new Map([[`${NEW_CREDS.accessKeyId}:us-east-1`, east], [`${NEW_CREDS.accessKeyId}:eu-west-1`, west]]));
  assert.equal((await service.prepareWorker({ operationId: "start" })).info.instanceId, "i-eu");
});

test("this computer's own instance in another region than the keys starts there, and none is launched", async () => {
  const eu = { ...PAGE, instanceId: "i-eu", region: "eu-west-1" };
  const settings = new FakeSettings();
  settings.credentials = NEW_CREDS;
  settings.invites = INVITES;
  settings.handle = joinedHandleFromInfo(eu, true);
  const east = new InstancesEc2Client(OWN_MACHINE);
  east.enabledRegions = ["us-east-1", "eu-west-1"];
  const west = new InstancesEc2Client(eu);
  const regions: string[] = [];
  const service = serviceWith(settings, new Map([[`${NEW_CREDS.accessKeyId}:us-east-1`, east], [`${NEW_CREDS.accessKeyId}:eu-west-1`, west]]), {
    joinedLaunch: async (credentials) => { regions.push(credentials.region); return { instanceId: "i-eu" }; }
  });
  assert.equal((await service.prepareWorker({ operationId: "start" })).info.instanceId, "i-eu");
  assert.deepEqual([regions, settings.handle?.region], [["eu-west-1"], "eu-west-1"]);
});

test("with no saved instance, a lost launch of this setup goes on; otherwise nothing is guessed", async () => {
  const lost = account(OWN_MACHINE, PAGE);
  assert.equal((await lost.service.prepareWorker({ operationId: "retry" })).info.instanceId, "i-page");
  assert.deepEqual(lost.found, ["i-page"]);
  const unknown = account(joined("i-a", "elsewhere-a"), joined("i-b", "elsewhere-b"));
  await assert.rejects(unknown.service.prepareWorker({ operationId: "fresh" }), /Multiple tagged AccordAgents workers exist: i-a \(us-east-1\), i-b \(us-east-1\)/);
  assert.equal(unknown.client.launches.length, 0);
});

test("a replacement launches a new instance and leaves the account's others alone", async () => {
  const { settings, client, service } = account(PAGE, OWN_MACHINE);
  settings.handle = joinedHandleFromInfo(PAGE, true);
  const prepared = await service.prepareWorker({ operationId: "bigger", instanceType: "t3.large" });
  const replaced = await service.recreateWorker(prepared, "i-page", "bigger");
  assert.equal(replaced.info.instanceId, "i-new1");
  assert.equal(replaced.info.instanceType, "t3.large");
  assert.deepEqual(client.terminatedInstances, ["i-page"]);
  assert.equal(client.instances.get("i-machine")?.state, "running");
  assert.equal(settings.handle?.instanceId, "i-new1");
});

test("a replacement whose launch failed never takes another instance when it is tried again", async () => {
  const { settings, client, service } = account(PAGE, OWN_MACHINE);
  settings.handle = joinedHandleFromInfo(PAGE, true);
  const prepared = await service.prepareWorker({ operationId: "bigger", instanceType: "t3.large" });
  const launch = client.launchJoined.bind(client);
  client.launchJoined = async () => { throw new Error("InsufficientInstanceCapacity"); };
  await assert.rejects(service.recreateWorker(prepared, "i-page", "bigger"), /InsufficientInstanceCapacity/);
  assert.deepEqual([settings.handle, settings.besides], [undefined, ["i-machine"]]);
  client.launchJoined = launch;
  // Another machine was made meanwhile.
  settings.invites.push({ inviteId: "invite-second", state: "accepted", aws: { launchToken: "invite-second" } });
  client.instances.set("i-second", joined("i-second", "invite-second", { state: "running" }));
  client.discovered.push(client.instances.get("i-second")!);
  assert.equal((await service.prepareWorker({ operationId: "later" })).info.instanceId, "i-new1");
  assert.deepEqual(["i-machine", "i-second"].map((id) => client.instances.get(id)?.state), ["running", "running"]);
  assert.equal(settings.besides, undefined);
});

test("a saved instance that is being terminated keeps its place until it is gone, so that its machines leave with it", async () => {
  const { settings, client } = account(PAGE);
  settings.handle = joinedHandleFromInfo(PAGE, true);
  // Its token finds nothing alive any more, though AWS still lists it.
  const service = serviceWith(settings, new Map([[NEW_CREDS.accessKeyId, client]]), { joinedLaunch: async (_credentials, spec) => client.launchJoined(spec) });
  await assert.rejects(service.prepareWorker({ operationId: "start" }), /Multiple tagged AccordAgents workers exist/);
  assert.equal(settings.handle?.instanceId, "i-page");
});

test("another computer's instance that appears during a launch is told about, and a retry goes on with this computer's", async () => {
  const { settings, client, service } = account();
  const launch = client.launchJoined.bind(client);
  client.launchJoined = async (spec) => {
    const launched = await launch(spec);
    client.instances.set(launched.instanceId, { ...client.instances.get(launched.instanceId)!, clientToken: spec.clientToken });
    client.discovered = [client.instances.get(launched.instanceId)!, joined("i-rival", "elsewhere")];
    settings.invites = [{ inviteId: "invite-new", state: "pending", aws: { launchToken: spec.clientToken } }];
    return launched;
  };
  await assert.rejects(service.prepareWorker({ operationId: "setup" }), /i-new1 .*i-rival/);
  assert.equal(settings.handle, undefined);
  assert.equal((await service.prepareWorker({ operationId: "again" })).info.instanceId, "i-new1");
  assert.equal(client.launches.length, 1);
});
