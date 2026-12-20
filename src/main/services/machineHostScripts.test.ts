import assert from "node:assert/strict";
import test from "node:test";
import type { MachineLinkMessage, MachineScriptsOperation } from "../../shared/machineLink";
import { MachineScriptRequests } from "./machineHostScripts";

test("a release on trial runs no task, not even one started by hand, and still answers what its tasks are", async () => {
  const handled: string[] = [];
  const replies: MachineLinkMessage[] = [];
  let trial = true;
  const requests = new MachineScriptRequests({
    scripts: { handle: async (operation) => { handled.push(operation.op); return []; } },
    instanceId: "run-1", now: () => new Date(), stopping: () => false,
    changeRefused: () => trial ? "The machine is starting a new version of its program; try again in a few minutes." : undefined,
    send: async (reply) => { replies.push(reply); }
  });
  const ask = async (requestId: string, operation: MachineScriptsOperation) => {
    requests.answer({ type: "machine.scripts.request", requestId, instanceId: "run-1", expiresAt: new Date(Date.now() + 60_000).toISOString(), operation }, undefined);
    await requests.queue;
    await new Promise((resolve) => setImmediate(resolve));
  };
  await ask("list", { op: "list" });
  await ask("run", { op: "runNow", scriptId: "script-1" });
  assert.deepEqual(handled, ["list"]);
  assert.match(String((replies.find((reply) => (reply as { requestId?: string }).requestId === "run") as { error?: string }).error), /new version/);
  trial = false;
  await ask("run-after", { op: "runNow", scriptId: "script-1" });
  assert.deepEqual(handled, ["list", "runNow"]);
});
