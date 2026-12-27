import assert from "node:assert/strict";
import test from "node:test";
import type { EC2Client, Instance } from "@aws-sdk/client-ec2";

import {
  awsRefusedRequest,
  awsWorkerInstanceInfoFromSdkInstance,
  isAwsAuthorizationError,
  SdkEc2Client
} from "./awsEc2Client";

test("AWS authorization errors recognize SDK identifiers and user-visible messages", () => {
  const byCode = new Error("denied") as Error & { Code?: string };
  byCode.Code = "AccessDenied";
  assert.equal(isAwsAuthorizationError(Object.assign(new Error("denied"), { name: "UnauthorizedOperation" })), true);
  assert.equal(isAwsAuthorizationError(byCode), true);
  assert.equal(isAwsAuthorizationError({ code: "AccessDeniedException", message: "denied" }), true);
  assert.equal(isAwsAuthorizationError(new Error("User is not authorized to perform: ec2:DescribeRegions because no identity-based policy allows it")), true);
});

test("AWS authorization classifier does not hide unrelated failures", () => {
  assert.equal(isAwsAuthorizationError(new Error("socket timed out")), false);
  assert.equal(isAwsAuthorizationError(Object.assign(new Error("missing"), { name: "InvalidInstanceID.NotFound" })), false);
  assert.equal(isAwsAuthorizationError(new Error("Permission denied (publickey)")), false);
  assert.equal(isAwsAuthorizationError(new Error("GitHub API returned 403 access denied")), false);
  assert.equal(isAwsAuthorizationError(new Error("AccessDenied")), false);
  assert.equal(isAwsAuthorizationError(undefined), false);
});

test("EC2 instance mapping derives EBS state independently from block-device mappings", () => {
  const pendingEbs = awsWorkerInstanceInfoFromSdkInstance({
    InstanceId: "i-ebs-pending",
    State: { Name: "pending" },
    RootDeviceName: "/dev/sda1",
    RootDeviceType: "ebs"
  });
  assert.equal(pendingEbs?.rootVolumeBackedByEbs, true);
  assert.equal(pendingEbs?.rootVolumeId, undefined);

  const instanceStore = awsWorkerInstanceInfoFromSdkInstance({
    InstanceId: "i-instance-store",
    State: { Name: "running" },
    RootDeviceType: "instance-store"
  });
  assert.equal(instanceStore?.rootVolumeBackedByEbs, false);

  const unknown = awsWorkerInstanceInfoFromSdkInstance({
    InstanceId: "i-unknown",
    State: { Name: "pending" }
  });
  assert.equal(unknown?.rootVolumeBackedByEbs, undefined);

  const mappedEbs = awsWorkerInstanceInfoFromSdkInstance({
    InstanceId: "i-ebs-running",
    State: { Name: "running" },
    RootDeviceName: "/dev/sda1",
    RootDeviceType: "ebs",
    BlockDeviceMappings: [{
      DeviceName: "/dev/sda1",
      Ebs: { VolumeId: "vol-0123456789abcdef0" }
    }]
  });
  assert.equal(mappedEbs?.rootVolumeBackedByEbs, true);
  assert.equal(mappedEbs?.rootVolumeId, "vol-0123456789abcdef0");
});

test("EC2 instance mapping preserves unknown future root-device types", () => {
  const instance = {
    InstanceId: "i-future",
    State: { Name: "pending" },
    RootDeviceType: "future-storage"
  } as unknown as Instance;
  assert.equal(awsWorkerInstanceInfoFromSdkInstance(instance)?.rootVolumeBackedByEbs, undefined);
});

test("tag discovery includes shutting-down and selects only the app-tagged security group", async () => {
  let discoveryFilters: Array<{ Name?: string; Values?: string[] }> = [];
  const ec2 = fakeClient(async (command) => {
    switch (command.constructor.name) {
      case "DescribeInstancesCommand":
        discoveryFilters = command.input.Filters ?? [];
        return {
          Reservations: [{ Instances: [{
            InstanceId: "i-shared",
            State: { Name: "running" },
            PublicIpAddress: "198.51.100.8",
            RootDeviceName: "/dev/sda1",
            BlockDeviceMappings: [{ DeviceName: "/dev/sda1", Ebs: { VolumeId: "vol-root" } }],
            InstanceType: "t3.medium",
            Placement: { AvailabilityZone: "eu-west-1a" },
            SecurityGroups: [{ GroupId: "sg-foreign" }, { GroupId: "sg-app" }]
          }] }]
        };
      case "DescribeVolumesCommand":
        return { Volumes: [{ VolumeId: "vol-root", Size: 32 }] };
      case "DescribeInstanceTypesCommand":
        return { InstanceTypes: [{ VCpuInfo: { DefaultVCpus: 2 }, MemoryInfo: { SizeInMiB: 4096 } }] };
      case "DescribeSecurityGroupsCommand":
        return { SecurityGroups: [
          { GroupId: "sg-foreign", Tags: [{ Key: "Name", Value: "shared" }] },
          { GroupId: "sg-app", Tags: [{ Key: "accordagents-worker", Value: "1" }] }
        ] };
      default:
        throw new Error(`Unexpected ${command.constructor.name}`);
    }
  });
  const client = new SdkEc2Client(ec2 as EC2Client, "eu-west-1");
  const workers = await client.findWorkerInstances();
  assert.ok(discoveryFilters.find((filter) => filter.Name === "instance-state-name")?.Values?.includes("shutting-down"));
  assert.equal(workers[0]?.securityGroupId, "sg-app");
  assert.equal(workers[0]?.rootVolumeSizeGb, 32);
  assert.equal(workers[0]?.memoryMiB, 4096);
});

test("tag discovery tolerates missing optional volume and instance-type permissions", async () => {
  const sent: string[] = [];
  const ec2 = fakeClient(async (command) => {
    sent.push(command.constructor.name);
    switch (command.constructor.name) {
      case "DescribeInstancesCommand":
        return {
          Reservations: [{ Instances: [{
            InstanceId: "i-shared",
            State: { Name: "running" },
            PublicIpAddress: "198.51.100.8",
            RootDeviceName: "/dev/sda1",
            BlockDeviceMappings: [{ DeviceName: "/dev/sda1", Ebs: { VolumeId: "vol-root" } }],
            InstanceType: "t3.small",
            Placement: { AvailabilityZone: "us-east-1a" },
            SecurityGroups: [{ GroupId: "sg-app" }]
          }] }]
        };
      case "DescribeVolumesCommand":
      case "DescribeInstanceTypesCommand": {
        const error = new Error(`not authorized to perform ${command.constructor.name}`);
        error.name = "UnauthorizedOperation";
        throw error;
      }
      case "DescribeSecurityGroupsCommand":
        return { SecurityGroups: [
          { GroupId: "sg-app", Tags: [{ Key: "accordagents-worker", Value: "1" }] }
        ] };
      default:
        throw new Error(`Unexpected ${command.constructor.name}`);
    }
  });
  const client = new SdkEc2Client(ec2 as EC2Client, "us-east-1");

  const workers = await client.findWorkerInstances();

  assert.deepEqual(sent.filter((name) => name === "DescribeVolumesCommand"), ["DescribeVolumesCommand"]);
  assert.deepEqual(sent.filter((name) => name === "DescribeInstanceTypesCommand"), ["DescribeInstanceTypesCommand"]);
  assert.equal(workers[0]?.instanceId, "i-shared");
  assert.equal(workers[0]?.publicIp, "198.51.100.8");
  assert.equal(workers[0]?.rootVolumeId, "vol-root");
  assert.equal(workers[0]?.rootVolumeSizeGb, undefined);
  assert.equal(workers[0]?.memoryMiB, undefined);
  assert.equal(workers[0]?.securityGroupId, "sg-app");
});

test("describeInstance translates InvalidInstanceID.NotFound to absence", async () => {
  const ec2 = fakeClient(async () => {
    const error = new Error("missing");
    error.name = "InvalidInstanceID.NotFound";
    throw error;
  });
  const client = new SdkEc2Client(ec2 as EC2Client, "us-east-1");
  assert.equal(await client.describeInstance("i-gone"), undefined);
});

test("describeInstance of a terminated instance says terminated without asking for its deleted disk or security group", async () => {
  const sent: string[] = [];
  const ec2 = fakeClient(async (command) => {
    sent.push(command.constructor.name);
    if (command.constructor.name !== "DescribeInstancesCommand") {
      const error = new Error("The security group 'sg-gone' does not exist");
      error.name = "InvalidGroup.NotFound";
      throw error;
    }
    return { Reservations: [{ Instances: [{
      InstanceId: "i-gone",
      State: { Name: "terminated" },
      InstanceType: "t3.small",
      RootDeviceName: "/dev/sda1",
      SecurityGroups: [{ GroupId: "sg-gone" }]
    }] }] };
  });
  const client = new SdkEc2Client(ec2 as EC2Client, "us-east-1");
  const info = await client.describeInstance("i-gone");
  assert.equal(info?.state, "terminated");
  assert.equal(info?.region, "us-east-1");
  assert.deepEqual(sent, ["DescribeInstancesCommand"]);
});

test("describeInstance says which account the instance belongs to", async () => {
  const ec2 = fakeClient(async (command) => command.constructor.name === "DescribeInstancesCommand"
    ? { Reservations: [{ OwnerId: "210987654321", Instances: [{ InstanceId: "i-gone", State: { Name: "terminated" } }] }] }
    : {});
  const client = new SdkEc2Client(ec2 as EC2Client, "us-east-1");
  assert.equal((await client.describeInstance("i-gone"))?.ownerId, "210987654321");
});

test("terminateInstance treats InvalidInstanceID.NotFound as an idempotent success", async () => {
  const ec2 = fakeClient(async () => {
    const error = new Error("The instance ID 'i-gone' does not exist");
    error.name = "InvalidInstanceID.NotFound";
    throw error;
  });
  const client = new SdkEc2Client(ec2 as EC2Client, "us-east-1");
  await assert.doesNotReject(() => client.terminateInstance("i-gone"));
});

test("deleteKeyPair skips the doomed delete-by-name when the key is already gone", async () => {
  const sent: string[] = [];
  const ec2 = fakeClient(async (command) => {
    sent.push(command.constructor.name);
    if (command.constructor.name === "DescribeKeyPairsCommand") {
      const error = new Error("does not exist");
      error.name = "InvalidKeyPair.NotFound";
      throw error;
    }
    // A scoped policy denies delete-by-name of an absent key; if we ever reach
    // here the teardown would falsely fail. The skip must prevent that.
    const denied = new Error("You are not authorized to perform this operation.");
    denied.name = "UnauthorizedOperation";
    throw denied;
  });
  const client = new SdkEc2Client(ec2 as EC2Client, "us-east-1");
  await assert.doesNotReject(() => client.deleteKeyPair("accordagents-worker-gone"));
  assert.equal(sent.includes("DeleteKeyPairCommand"), false);
});

test("deleteKeyPair deletes the key when it still exists", async () => {
  const sent: string[] = [];
  const ec2 = fakeClient(async (command) => {
    sent.push(command.constructor.name);
    if (command.constructor.name === "DescribeKeyPairsCommand") {
      return { KeyPairs: [{ KeyName: "accordagents-worker-live" }] };
    }
    return {};
  });
  const client = new SdkEc2Client(ec2 as EC2Client, "us-east-1");
  await client.deleteKeyPair("accordagents-worker-live");
  assert.equal(sent.includes("DeleteKeyPairCommand"), true);
});

test("device ingress replacement revokes only this device's stale rule", async () => {
  const calls: Array<{ name: string; input: any }> = [];
  const ec2 = fakeClient(async (command) => {
    calls.push({ name: command.constructor.name, input: command.input });
    if (command.constructor.name === "DescribeSecurityGroupsCommand") {
      return { SecurityGroups: [{ IpPermissions: [{
        FromPort: 22,
        ToPort: 22,
        IpRanges: [
          { CidrIp: "198.51.100.1/32", Description: "AccordAgents device device-a" },
          { CidrIp: "198.51.100.2/32", Description: "AccordAgents device device-b" }
        ]
      }] }] };
    }
    return {};
  });
  const client = new SdkEc2Client(ec2 as EC2Client, "us-east-1");
  await client.replaceDeviceSshIngress("sg-app", "203.0.113.9/32", "device-a");
  const revoke = calls.find((call) => call.name === "RevokeSecurityGroupIngressCommand");
  assert.deepEqual(revoke?.input.IpPermissions[0].IpRanges, [
    { CidrIp: "198.51.100.1/32", Description: "AccordAgents device device-a" }
  ]);
});

test("letting a moved instance read its tags keeps whether it requires IMDSv2", async () => {
  const sent: Array<{ name: string; input: any }> = [];
  const client = new SdkEc2Client(fakeClient(async (command) => {
    sent.push({ name: command.constructor.name, input: command.input });
    if (command.constructor.name === "DescribeInstancesCommand") {
      return { Reservations: [{ Instances: [{ InstanceId: "i-old", MetadataOptions: { HttpTokens: "optional", InstanceMetadataTags: "disabled" } }] }] };
    }
    return {};
  }) as EC2Client, "us-east-1");
  await client.allowInstanceTagsInMetadata("i-old");
  assert.deepEqual(sent.at(-1), { name: "ModifyInstanceMetadataOptionsCommand", input: { InstanceId: "i-old", InstanceMetadataTags: "enabled", HttpTokens: "optional" } });
  sent.length = 0;
  const reading = new SdkEc2Client(fakeClient(async (command) => {
    sent.push({ name: command.constructor.name, input: command.input });
    return { Reservations: [{ Instances: [{ InstanceId: "i-old", MetadataOptions: { HttpTokens: "required", InstanceMetadataTags: "enabled" } }] }] };
  }) as EC2Client, "us-east-1");
  await reading.allowInstanceTagsInMetadata("i-old");
  assert.deepEqual(sent.map((item) => item.name), ["DescribeInstancesCommand"], "one that reads them already is left alone");
});

function fakeClient(send: (command: any) => Promise<any>): { send: (command: any) => Promise<any> } {
  return { send };
}

test("only an answer AWS gave and refused counts as a launch that did not happen", () => {
  assert.equal(awsRefusedRequest(Object.assign(new Error("Insufficient capacity"), { $metadata: { httpStatusCode: 400 } })), true);
  assert.equal(awsRefusedRequest(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })), false);
  assert.equal(awsRefusedRequest(Object.assign(new Error("Internal error"), { $metadata: { httpStatusCode: 500 } })), false);
  assert.equal(awsRefusedRequest(Object.assign(new Error("Timed out"), { $metadata: {} })), false);
});
