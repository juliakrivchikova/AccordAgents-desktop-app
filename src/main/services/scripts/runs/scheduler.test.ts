import assert from "node:assert/strict";
import test from "node:test";
import { approvedScript, finishedRuns, harness, waitFor } from "../test/scriptHarness";

// When a task's runs are due, missed, skipped or held by a restart.
test("a run missed by more than the grace period is recorded, not run, and the schedule stays on its grid", async (t) => {
  const h = await harness(t);
  const request = await approvedScript(h);
  const runtime = await h.store.readRuntime(request.scriptId);
  const due = Date.now() - 5 * 3600_000 - 1000;
  runtime.nextDueAt = new Date(due).toISOString();
  await h.store.writeRuntime(request.scriptId, runtime);
  await h.service.tick();
  const runs = await h.service.runs(request.scriptId);
  assert.equal(runs[0]!.status, "missed");
  assert.equal(h.posted.length, 0);
  const next = Date.parse((await h.store.readRuntime(request.scriptId)).nextDueAt!);
  assert.ok(next > Date.now());
  assert.equal((next - due) % 3600_000, 0, "anchored to the original schedule");
});

test("a due run while the previous one is still going is skipped", async (t) => {
  const h = await harness(t);
  const request = await approvedScript(h, {
    schedule: { kind: "interval", everySeconds: 60 },
    files: [{ path: "watch.mjs", content: "await new Promise((r) => setTimeout(r, 2000)); console.log('done');" }]
  }, {});
  await h.service.runNow(request.scriptId);
  await waitFor(async () => ((await h.service.summary(request.scriptId)).running ? true : undefined));
  const runtime = await h.store.readRuntime(request.scriptId);
  runtime.nextDueAt = new Date(Date.now() - 1000).toISOString();
  await h.store.writeRuntime(request.scriptId, runtime);
  await h.service.tick();
  const runs = await finishedRuns(h, request.scriptId, 1);
  const statuses = runs.map((row) => row.status);
  assert.ok(statuses.includes("skipped"), statuses.join(","));
  assert.ok(statuses.includes("ok"), statuses.join(","));
});

test("held while a restart waits, a due run does not start and stays due; let go, it runs", async (t) => {
  const h = await harness(t);
  const request = await approvedScript(h);
  const runtime = await h.store.readRuntime(request.scriptId);
  const due = Date.now() - 1000;
  runtime.nextDueAt = new Date(due).toISOString();
  await h.store.writeRuntime(request.scriptId, runtime);
  h.service.holdStarts(true);
  await h.service.tick();
  assert.deepEqual(await h.service.runs(request.scriptId), []);
  assert.equal(Date.parse((await h.store.readRuntime(request.scriptId)).nextDueAt!), due, "still due, for after the restart");
  assert.equal(h.service.keepsHostAwake(), true);
  h.service.holdStarts(false);
  await h.service.tick();
  const runs = await finishedRuns(h, request.scriptId, 1);
  assert.deepEqual(runs.map((row) => row.status), ["ok"]);
});

test("a due run being taken as a restart holds new runs counts as running: the restart waits and the run is not lost", async (t) => {
  const h = await harness(t);
  const request = await approvedScript(h);
  const runtime = await h.store.readRuntime(request.scriptId);
  runtime.nextDueAt = new Date(Date.now() - 1000).toISOString();
  await h.store.writeRuntime(request.scriptId, runtime);
  const write = h.store.writeRuntime.bind(h.store);
  let entered!: () => void;
  let release!: () => void;
  const writing = new Promise<void>((resolve) => { entered = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  h.store.writeRuntime = async (...args: Parameters<typeof write>) => { entered(); await released; return write(...args); };
  const ticking = h.service.tick();
  await writing;
  h.service.holdStarts(true);
  assert.equal(h.service.scriptsRunning(), true, "its next time is being written");
  release();
  await ticking;
  h.store.writeRuntime = write;
  const runs = await finishedRuns(h, request.scriptId, 1);
  assert.deepEqual(runs.map((row) => row.status), ["ok"]);
});

test("a tick that finds nothing due is not running, and a run held before it is taken stays due for after the restart", async (t) => {
  const h = await harness(t);
  const request = await approvedScript(h);
  const read = h.store.readRuntime.bind(h.store);
  const dueAt = async (at: number) => {
    const runtime = await read(request.scriptId);
    runtime.nextDueAt = new Date(at).toISOString();
    await h.store.writeRuntime(request.scriptId, runtime);
    return runtime.nextDueAt;
  };
  // The tick's next read of the run's time waits until released.
  const gate = () => {
    let entered!: () => void;
    let release!: () => void;
    const reading = new Promise<void>((resolve) => { entered = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    h.store.readRuntime = async (...args: Parameters<typeof read>) => { h.store.readRuntime = read; entered(); await released; return read(...args); };
    return { reading, release };
  };
  await dueAt(Date.now() + 3_600_000);
  let g = gate();
  let ticking = h.service.tick();
  await g.reading;
  assert.equal(h.service.scriptsRunning(), false, "nothing is due");
  g.release();
  await ticking;
  const due = await dueAt(Date.now() - 1000);
  g = gate();
  ticking = h.service.tick();
  await g.reading;
  h.service.holdStarts(true);
  g.release();
  await ticking;
  assert.equal(h.service.scriptsRunning(), false);
  assert.equal((await read(request.scriptId)).nextDueAt, due, "held, it stays due");
  h.service.holdStarts(false);
  await h.service.tick();
  const runs = await finishedRuns(h, request.scriptId, 1);
  assert.deepEqual(runs.map((row) => row.status), ["ok"]);
});

test("once a restart is committed no run starts, Run now included; if it could not go, the due run starts", async (t) => {
  const h = await harness(t);
  const request = await approvedScript(h);
  h.service.closeForRestart(true);
  await assert.rejects(h.service.runNow(request.scriptId), /stopping/);
  const runtime = await h.store.readRuntime(request.scriptId);
  runtime.nextDueAt = new Date(Date.now() - 1000).toISOString();
  await h.store.writeRuntime(request.scriptId, runtime);
  await h.service.tick();
  assert.equal(h.service.scriptsRunning(), false);
  assert.equal((await h.store.readRuntime(request.scriptId)).nextDueAt, runtime.nextDueAt, "it stays due");
  h.service.closeForRestart(false);
  await h.service.tick();
  const runs = await finishedRuns(h, request.scriptId, 1);
  assert.deepEqual(runs.map((row) => row.status), ["ok"]);
});
