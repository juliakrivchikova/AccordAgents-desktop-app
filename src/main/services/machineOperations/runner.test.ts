import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { MachineMaintenanceOperation, MachineMaintenanceProgressBody, MachineMaintenanceRequestBody, MachineMaintenanceResultBody } from "../../../shared/machineMaintenance";
import { CommandError } from "../command";
import { MachineOperationRunner, type MachineOperationHandler } from "./runner";

type Sent = MachineMaintenanceProgressBody | MachineMaintenanceResultBody;

function stand(handle: MachineOperationHandler, options: { dir?: string; instanceId?: string; now?: () => Date } = {}) {
  const dir = options.dir ?? mkdtempSync(path.join(tmpdir(), "machine-ops-"));
  const sent: Sent[] = [];
  const runner = new MachineOperationRunner({
    journalPath: path.join(dir, "journal.json"),
    instanceId: () => options.instanceId ?? "run-1",
    handle,
    send: async (body) => { sent.push(body); },
    ...(options.now ? { now: options.now } : {})
  });
  return { dir, sent, runner };
}

const request = (requestId: string, operation: MachineMaintenanceOperation, extra: Partial<MachineMaintenanceRequestBody> = {}): MachineMaintenanceRequestBody => ({
  type: "machine.maintenance.request", requestId, instanceId: "run-1", expiresAt: new Date(Date.now() + 60_000).toISOString(), operation, ...extra
});
const results = (sent: Sent[]): MachineMaintenanceResultBody[] => sent.filter((body): body is MachineMaintenanceResultBody => body.type === "machine.maintenance.result");
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a request heard again is answered from the journal and done once", async () => {
  let runs = 0;
  const { runner, sent, dir } = stand(async () => { runs += 1; return { measured: true }; });
  runner.request(request("a", { op: "disk", request: { mode: "report" } }));
  await settle();
  runner.request(request("a", { op: "disk", request: { mode: "report" } }));
  await settle();
  assert.equal(runs, 1);
  assert.deepEqual(results(sent).map((body) => [body.ok, body.end, body.result]), [[true, "done", { measured: true }], [true, "done", { measured: true }]]);
  rmSync(dir, { recursive: true, force: true });
});

test("another operation under a used id is refused", async () => {
  const { runner, sent, dir } = stand(async () => "ok");
  runner.request(request("a", { op: "disk", request: { mode: "report" } }));
  await settle();
  runner.request(request("a", { op: "reboot" }));
  await settle();
  const last = results(sent).at(-1)!;
  assert.equal(last.ok, false);
  assert.equal(last.end, "refused");
  assert.match(last.error!, /another operation/);
  rmSync(dir, { recursive: true, force: true });
});

test("a new request too old, or made for an earlier run, is refused and not kept", async () => {
  let runs = 0;
  const { runner, sent, dir } = stand(async () => { runs += 1; return "ok"; });
  runner.request(request("old", { op: "reboot" }, { expiresAt: new Date(Date.now() - 5 * 60_000).toISOString() }));
  runner.request(request("earlier", { op: "reboot" }, { instanceId: "run-0" }));
  await settle();
  assert.equal(runs, 0);
  assert.deepEqual(results(sent).map((body) => body.end), ["refused", "refused"]);
  // Asked again in time, the same id now runs: a refusal kept nothing.
  runner.request(request("old", { op: "reboot" }));
  await settle();
  assert.equal(runs, 1);
  rmSync(dir, { recursive: true, force: true });
});

test("an operation not in the catalog is refused", async () => {
  const { runner, sent, dir } = stand(async () => "ok");
  runner.request(request("x", { op: "shell", command: "rm -rf /" } as unknown as MachineMaintenanceOperation));
  await settle();
  assert.equal(results(sent)[0]!.end, "refused");
  rmSync(dir, { recursive: true, force: true });
});

test("changes run one at a time in the order asked; reads do not wait", async () => {
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { runner, sent, dir } = stand(async (operation) => {
    order.push(`start ${operation.op}`);
    if (operation.op === "tools.setup") await gate;
    order.push(`end ${operation.op}`);
    return operation.op;
  });
  runner.request(request("one", { op: "tools.setup", scope: {} }));
  runner.request(request("two", { op: "disk.grow" }));
  runner.request(request("read", { op: "checks", scope: {} }));
  await settle();
  assert.deepEqual([...order].sort(), ["end checks", "start checks", "start tools.setup"]);
  assert.ok(sent.some((body) => body.type === "machine.maintenance.progress" && body.requestId === "two" && /Waiting/.test(body.phase)));
  assert.equal(runner.busy(), true);
  release();
  await settle();
  assert.deepEqual(order.slice(3), ["end tools.setup", "start disk.grow", "end disk.grow"]);
  assert.equal(runner.busy(), false);
  rmSync(dir, { recursive: true, force: true });
});

test("after the program restarts, an operation it was doing is interrupted and not done again", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "machine-ops-"));
  const first = stand(() => new Promise(() => undefined), { dir });
  first.runner.request(request("long", { op: "tools.setup", scope: {} }));
  await settle();
  let runs = 0;
  const second = stand(async () => { runs += 1; return "ok"; }, { dir, instanceId: "run-2" });
  // Heard again after the restart, with the old run's id: answered, not run.
  second.runner.request(request("long", { op: "tools.setup", scope: {} }));
  await settle();
  assert.equal(runs, 0);
  const answer = results(second.sent)[0]!;
  assert.equal(answer.end, "interrupted");
  assert.equal(answer.ok, false);
  assert.equal(second.runner.summaries()[0]!.state, "interrupted");
  rmSync(dir, { recursive: true, force: true });
});

test("a step heard again keeps its number; cancel stops a waiting input", async () => {
  const { runner, sent, dir } = stand(async (_operation, context) => {
    context.progress({ phase: "one" });
    return context.input({ phase: "Paste the code", interaction: { prompt: "Code" } });
  });
  runner.request(request("signin", { op: "tools.setup", scope: {} }));
  await settle();
  const steps = sent.filter((body): body is MachineMaintenanceProgressBody => body.type === "machine.maintenance.progress");
  assert.deepEqual(steps.map((body) => [body.seq, body.phase]), [[1, "Waiting for another change on this machine to finish"], [2, "one"], [3, "Paste the code"]]);
  runner.request(request("signin", { op: "tools.setup", scope: {} }));
  await settle();
  const repeated = sent.at(-1) as MachineMaintenanceProgressBody;
  assert.deepEqual([repeated.seq, repeated.phase], [3, "Paste the code"]);
  runner.input({ type: "machine.maintenance.input", requestId: "signin", input: { kind: "cancel" } });
  await settle();
  const end = results(sent).at(-1)!;
  assert.equal(end.end, "cancelled");
  rmSync(dir, { recursive: true, force: true });
});

test("a text input reaches the operation waiting for it", async () => {
  const { runner, sent, dir } = stand(async (_operation, context) => `got ${await context.input({ phase: "Paste the code" })}`);
  runner.request(request("signin", { op: "checks", scope: {} }));
  await settle();
  runner.input({ type: "machine.maintenance.input", requestId: "signin", input: { kind: "text", value: "1234" } });
  await settle();
  assert.equal(results(sent).at(-1)!.result, "got 1234");
  rmSync(dir, { recursive: true, force: true });
});

test("a failed command says its own last words, not only how it exited", async () => {
  const { runner, sent, dir } = stand(async () => {
    throw new CommandError("bash exited with code 1", { command: "bash", args: [], stdout: "", stderr: "Reading package lists...\nE: Unable to locate package openjdk-21-jdk\n", exitCode: 1, timedOut: false });
  });
  runner.request(request("a", { op: "tools.setup", scope: {} }));
  await settle();
  assert.equal(results(sent)[0]?.error, "bash exited with code 1: E: Unable to locate package openjdk-21-jdk");
  rmSync(dir, { recursive: true, force: true });
});
