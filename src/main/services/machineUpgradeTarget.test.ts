import assert from "node:assert/strict";
import test from "node:test";
import type { MachineInstallRecord } from "../../shared/machineInstall";
import { machineUpgradeTarget, type MachineUpgradeTargetOptions } from "./machineUpgradeTarget";

const INSTANCE = "i-0aaaabbbbccccdddd";
const ALIAS = `accordagents-${INSTANCE}`;

function record(target: MachineInstallRecord["target"] = { host: "54.0.0.1", hostKeyAlias: ALIAS }): MachineInstallRecord {
  return { machineId: "m1", target, installRoot: "~/accordagents-machine", userDataDir: "~/.accordagents/machine",
    serviceName: "accordagents-machine", serviceScope: "system" } as MachineInstallRecord;
}

function harness(overrides: Partial<MachineUpgradeTargetOptions> = {}) {
  const asked: string[] = [];
  const logs: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const options: MachineUpgradeTargetOptions = {
    machineInstanceId: async () => INSTANCE,
    moveTarget: async (instanceId) => {
      asked.push(instanceId);
      return { host: "203.0.113.108", user: "ubuntu", identityFile: "/key", hostKeyAlias: ALIAS };
    },
    log: (event, payload) => { logs.push({ event, payload }); },
    ...overrides
  };
  return { options, asked, logs };
}

test("the move of a machine on an AWS instance goes to the address the instance has now", async () => {
  const h = harness();
  assert.deepEqual(await machineUpgradeTarget(record(), h.options),
    { host: "203.0.113.108", user: "ubuntu", identityFile: "/key", hostKeyAlias: ALIAS });
  assert.deepEqual(h.asked, [INSTANCE]);
});

test("an instance that is stopped, or one with nothing to move, holds the move until it can run", async () => {
  const h = harness({ moveTarget: async () => undefined });
  assert.equal(await machineUpgradeTarget(record(), h.options), undefined);
});

test("a machine matched only by its pinned host key is moved on that instance", async () => {
  const h = harness({ machineInstanceId: async () => undefined });
  await machineUpgradeTarget(record(), h.options);
  assert.deepEqual(h.asked, [INSTANCE]);
});

test("a machine that is not on AWS keeps the address it was set up with", async () => {
  const h = harness({ machineInstanceId: async () => undefined });
  const target = { host: "192.0.2.5", user: "me" };
  assert.deepEqual(await machineUpgradeTarget(record(target), h.options), target);
  assert.deepEqual(h.asked, []);
});

test("an instance AWS cannot be asked about holds the move, and the reason is logged", async () => {
  const h = harness({ moveTarget: async () => { throw new Error("UnauthorizedOperation"); } });
  assert.equal(await machineUpgradeTarget(record(), h.options), undefined);
  assert.equal(h.logs[0]?.event, "machines.auto-upgrade.target-failed");
  assert.match(String(h.logs[0]?.payload.message), /UnauthorizedOperation/);
});
