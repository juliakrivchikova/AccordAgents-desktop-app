import assert from "node:assert/strict";
import test from "node:test";
import { MachineAutoUpgradeService, type MachineAutoUpgradeOptions } from "./machineAutoUpgrade";
import { isAutoUpgradeOf } from "../../shared/machineInstall";
import { machineRuntimeStatus, type MachineInstallRecord, type MachineInstallSnapshot, type MachineUpgradeRequest } from "../../shared/machineInstall";
import type { MachineActivity } from "./machineLink";

function record(overrides: Partial<MachineInstallRecord> = {}): MachineInstallRecord {
  return {
    machineId: "m1",
    target: { host: "10.0.0.5", user: "ubuntu" },
    installRoot: "/home/ubuntu/accordagents-machine",
    userDataDir: "/home/ubuntu/.accordagents/machine",
    serviceName: "accordagents-machine",
    serviceScope: "system",
    installedVersion: "1.10.4-beta.10",
    ...overrides
  };
}

function activity(overrides: Partial<MachineActivity> = {}): MachineActivity {
  return { machineId: "m1", connected: true, fresh: true, appVersion: "1.10.4-beta.10", activeRunIds: [], ...overrides };
}

function snapshot(overrides: Partial<MachineInstallSnapshot> = {}): MachineInstallSnapshot {
  return { machineId: "m1", operationId: "op", kind: "upgrade", phase: "ready", message: "Updated.", updatedAt: "", completed: [], ...overrides };
}

function harness(overrides: Partial<MachineAutoUpgradeOptions> & { records?: MachineInstallRecord[]; activity?: () => MachineActivity | undefined; outcome?: () => MachineInstallSnapshot;
  /** The stop key the machine ends up holding, as the installer records it. */
  taken?: () => string | undefined;
  /** A temporary failure the installer records for a key. */
  retry?: () => { keyId: string; attempts: number } | undefined } = {}) {
  const upgrades: MachineUpgradeRequest[] = [];
  const progress: MachineInstallSnapshot[] = [];
  const log: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const holds: string[] = [];
  let released = 0;
  let changed = 0;
  const records = overrides.records ?? [record()];
  const service = new MachineAutoUpgradeService({
    desktopVersion: "1.10.4-beta.11",
    listInstalls: async () => records,
    machineName: async () => "Cloud run",
    machineActivity: async () => (overrides.activity ?? (() => activity()))(),
    resolveTarget: async (item) => item.target,
    payloadReady: () => ({ ok: true }),
    holdTurns: (machineId, reason) => { holds.push(`${machineId}:${reason}`); return () => { released += 1; }; },
    upgrade: async (request, onProgress) => {
      upgrades.push(request);
      onProgress(snapshot({ operationId: request.operationId, phase: "bundle", message: "Staging…", completed: ["preflight"] }));
      const final = (overrides.outcome ?? (() => snapshot({ operationId: request.operationId })))();
      const keyId = overrides.taken?.();
      const retry = overrides.retry?.();
      const saved = { ...records[0], installedVersion: final.phase === "ready" ? "1.10.4-beta.11" : records[0].installedVersion, lastOperation: final,
        ...(keyId ? { power: { keyId, configuredAt: "t" } } : {}),
        ...(retry ? { powerRetry: { ...retry, message: "AWS could not be reached.", failedAt: `t${retry.attempts}` } } : {}) };
      // The installer saves its record; the next evaluation reads it.
      if (overrides.retry) records[0] = saved;
      return { snapshot: final, record: saved };
    },
    onProgress: (item) => { progress.push(item); },
    onChanged: () => { changed += 1; },
    logger: (event, payload) => { log.push({ event, payload }); },
    ...overrides
  });
  return { service, upgrades, progress, log, holds, released: () => released, changed: () => changed, events: () => log.map((entry) => entry.event) };
}

test("a connected, idle machine on an older runtime is upgraded with its turns held and progress shown", async () => {
  const h = harness();
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1);
  const request = h.upgrades[0];
  assert.deepEqual(request.target, { host: "10.0.0.5", user: "ubuntu" });
  assert.equal(request.installRoot, "/home/ubuntu/accordagents-machine");
  assert.equal(request.serviceName, "accordagents-machine");
  assert.match(request.operationId, /^auto-upgrade-1\.10\.4-beta\.11-\d+$/);
  assert.equal(request.allowDowngrade, undefined, "never a downgrade");
  assert.deepEqual(h.holds, ["m1:updating the runtime to 1.10.4-beta.11; the turn starts when the update is done"]);
  assert.equal(h.released(), 1, "the hold is released when the upgrade ends");
  assert.ok(h.progress.some((item) => item.phase === "bundle"), "the installer's progress reaches Settings → Machines");
  assert.equal(h.changed(), 1);
  assert.deepEqual(h.events(), ["machines.auto-upgrade.start", "machines.auto-upgrade.finished"]);
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1, "one automatic attempt per machine per desktop version");
});

test("a machine is never given a runtime newer than her server's: it waits until her server runs this version", async () => {
  let server: string | undefined = "1.10.4-beta.10";
  const h = harness({ serverVersion: async () => server });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0, "her server still runs the older program");
  assert.equal(h.service.hasWaiting(), true, "re-checked until it updates");
  assert.match(h.progress[0].message, /Waiting for your server to update to 1\.10\.4-beta\.11 before updating its runtime/);
  await h.service.evaluate();
  assert.equal(h.progress.length, 1, "said once");
  // Her server cannot be asked: still waiting.
  server = undefined;
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0);
  server = "1.10.4-beta.11";
  await h.service.evaluate("m1");
  assert.equal(h.upgrades.length, 1, "updated once her server runs this version");
  assert.equal(h.service.hasWaiting(), false);
});

test("her server catching up while the machine is busy: the machine's own wait is said; a development server build is not waited on", async () => {
  let server = "1.10.4-beta.10";
  let busy = true;
  const h = harness({ serverVersion: async () => server, activity: () => activity({ activeRunIds: busy ? ["run-1"] : [] }) });
  await h.service.evaluate();
  assert.match(h.progress.at(-1)!.message, /Waiting for your server to update/);
  server = "1.10.4-beta.11";
  await h.service.evaluate();
  assert.match(h.progress.at(-1)!.message, /Waiting for Cloud run to finish its current work/, "now it waits for the machine, and says so");
  busy = false;
  await h.service.evaluate("m1");
  assert.equal(h.upgrades.length, 1);
  const dev = harness({ serverVersion: async () => "dev" });
  await dev.service.evaluate();
  assert.equal(dev.upgrades.length, 1, "a development build of the server reports no version to wait for");
});

test("a stop key for the runtime version the machine already runs is not held back by an older server", async () => {
  const h = harness({
    serverVersion: async () => "1.10.4-beta.9",
    records: [record({ installedVersion: "1.10.4-beta.11" })],
    activity: () => activity({ appVersion: "1.10.4-beta.11" }),
    powerDue: async () => "key-1"
  });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1, "the stop key is handed over: no newer runtime goes with it");
});

test("a busy machine is told to wait once and is upgraded when it becomes idle", async () => {
  let running = true;
  const h = harness({ activity: () => activity({ activeRunIds: running ? ["run-1"] : [] }) });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0, "the drain would cut the member's turn short");
  assert.equal(h.service.hasWaiting(), true);
  assert.equal(h.progress.length, 1);
  assert.equal(h.progress[0].phase, "preflight");
  assert.equal(h.progress[0].operationId, "auto-upgrade-1.10.4-beta.11", "the notice carries the bare prefix");
  assert.match(h.progress[0].message, /Waiting for Cloud run to finish its current work before updating its runtime to 1\.10\.4-beta\.11/);
  await h.service.evaluate();
  assert.equal(h.progress.length, 1, "the waiting notice is shown once");
  running = false;
  await h.service.evaluate("m1");
  assert.equal(h.upgrades.length, 1);
  assert.equal(h.service.hasWaiting(), false);
});

test("a turn asked of the machine that it has not taken does not hold its update: it waits on the server for the runtime that is there", async () => {
  // Only what runs on the machine counts (its fresh hello); a turn waiting on
  // the User's server is taken by the updated runtime.
  const h = harness({ activity: () => activity({ activeRunIds: [] }) });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1);
});

test("a machine that did not answer in time is not taken as idle", async () => {
  // Its last hello says nothing is running, but that hello may predate a
  // turn; stopping the runtime on it could kill that turn.
  const h = harness({ activity: () => activity({ fresh: false, activeRunIds: [] }) });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0);
  assert.equal(h.service.hasWaiting(), true);
  assert.match(h.progress[0].message, /Waiting for Cloud run to report what it is doing/);
});

test("a machine that started work while the release was staged is retried once idle, not written off", async () => {
  let busyOnce = true;
  const h = harness({
    outcome: () => {
      if (busyOnce) {
        busyOnce = false;
        return snapshot({ phase: "needs-attention", message: "A member started work on the machine while the update was being staged, so its runtime was not stopped.", recovery: { kind: "machine-busy", detail: "staged" } });
      }
      return snapshot();
    }
  });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1);
  assert.equal(h.service.hasWaiting(), true, "back to waiting for idle");
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 2, "attempted again");
  assert.equal(h.released(), 2, "every hold is released");
});

test("a machine that is not connected is left alone until it reports in", async () => {
  const h = harness({ activity: () => undefined });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0);
  assert.equal(h.progress.length, 0);
  assert.equal(h.service.hasWaiting(), false);
});

test("a machine that was waiting stops waiting when it goes away or is removed", async () => {
  let connected = true;
  const records = [record()];
  const h = harness({ records, activity: () => (connected ? activity({ activeRunIds: ["run-1"] }) : undefined) });
  await h.service.evaluate();
  assert.equal(h.service.hasWaiting(), true);
  connected = false;
  await h.service.evaluate();
  assert.equal(h.service.hasWaiting(), false, "offline: nothing to wait for");
  connected = true;
  await h.service.evaluate();
  assert.equal(h.service.hasWaiting(), true);
  records.length = 0;
  await h.service.evaluate();
  assert.equal(h.service.hasWaiting(), false, "removed: pruned so the re-check does not run forever");
});

test("a machine already on this desktop's version that cannot take a watchdog, or ahead of it, is not touched", async () => {
  // Its user has no root without a password: the one-time move has nothing to install.
  const same = harness({ records: [record({ installedVersion: "1.10.4-beta.11", serviceScope: "user" })], activity: () => activity({ appVersion: "1.10.4-beta.11" }) });
  await same.service.evaluate();
  assert.equal(same.upgrades.length, 0);
  // The record is behind but the machine reports it runs a newer runtime
  // (installed from another desktop): what runs wins, and the fence would
  // refuse a downgrade anyway.
  let asked = 0;
  const ahead = harness({ activity: () => { asked += 1; return activity({ appVersion: "1.10.5" }); } });
  await ahead.service.evaluate();
  assert.equal(ahead.upgrades.length, 0);
  assert.equal(asked, 1, "the machine was asked what it runs");
});

test("a machine never set up from this desktop, or with a setup action running, is skipped", async () => {
  const fresh = harness({ records: [record({ installedVersion: undefined })] });
  await fresh.service.evaluate();
  assert.equal(fresh.upgrades.length, 0);
  const running = harness({ records: [record({ lastOperation: snapshot({ operationId: "upgrade-1", phase: "transfer", message: "Copying…" }) })] });
  await running.service.evaluate();
  assert.equal(running.upgrades.length, 0, "the button's own upgrade is in progress");
});

test("a failed automatic attempt for this desktop version is not retried on the next start; the manual button is the way forward", async () => {
  const failed = harness({ records: [record({ lastOperation: snapshot({ operationId: "auto-upgrade-1.10.4-beta.11-1", phase: "error", message: "The machine's current runtime did not stop." }) })] });
  await failed.service.evaluate();
  assert.equal(failed.upgrades.length, 0);
  // A failure from an earlier desktop version does not block this one, and
  // neither does one the button produced: a full run re-proves the machine
  // at preflight before changing anything.
  const older = harness({ records: [record({ lastOperation: snapshot({ operationId: "auto-upgrade-1.10.4-beta.10-1", phase: "error", message: "x" }) })] });
  await older.service.evaluate();
  assert.equal(older.upgrades.length, 1);
  const manual = harness({ records: [record({ lastOperation: snapshot({ operationId: "upgrade-1757000000", phase: "needs-attention", message: "Setup was interrupted." }) })] });
  await manual.service.evaluate();
  assert.equal(manual.upgrades.length, 1);
});

test("a machine whose current address is unknown is not dialed at a dead one, and is asked again later", async () => {
  let address: { host: string } | undefined;
  const h = harness({ resolveTarget: async () => address });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0);
  assert.deepEqual(h.events(), ["machines.auto-upgrade.unreachable"]);
  assert.equal(h.service.hasWaiting(), true, "the periodic re-check keeps asking");
  await h.service.evaluate();
  assert.equal(h.events().length, 1, "logged once");
  address = { host: "10.0.0.9" };
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1);
  assert.equal(h.upgrades[0].target.host, "10.0.0.9", "dialed at the current address, not the record's");
});

test("without a runtime payload nothing is attempted and the machine's row says why", async () => {
  const h = harness({ payloadReady: () => ({ ok: false, message: "dist/machine is missing." }) });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0);
  assert.deepEqual(h.events(), ["machines.auto-upgrade.no-payload"]);
  assert.equal(h.progress.length, 1);
  assert.equal(h.progress[0].phase, "error");
  assert.match(h.progress[0].message, /cannot be updated from this desktop: dist\/machine is missing\./);
  await h.service.evaluate();
  assert.equal(h.progress.length, 1, "said once");
});

test("an installer that refuses to start is logged and the machine is not retried in this process", async () => {
  const h = harness({ upgrade: async () => { throw new Error("Another setup action for this machine is still running."); } });
  await h.service.evaluate();
  assert.ok(h.events().includes("machines.auto-upgrade.error"));
  assert.equal(h.changed(), 1);
  assert.equal(h.released(), 1);
  await h.service.evaluate();
  assert.equal(h.events().filter((event) => event === "machines.auto-upgrade.error").length, 1);
});

test("a trigger whose lookup throws is logged, never an unhandled rejection", async () => {
  const h = harness({ listInstalls: async () => { throw new Error("settings unreadable"); } });
  await h.service.evaluate("m1");
  assert.deepEqual(h.events(), ["machines.auto-upgrade.evaluate-error"]);
});

test("two triggers arriving together start one upgrade, not two", async () => {
  let resolveActivity: (() => void) | undefined;
  const h = harness({ machineActivity: () => new Promise((resolve) => { resolveActivity = () => resolve(activity()); }) });
  const first = h.service.evaluate("m1");
  const second = h.service.evaluate("m1");
  await new Promise((resolve) => setTimeout(resolve, 5));
  resolveActivity?.();
  await first;
  resolveActivity?.();
  await second;
  assert.equal(h.upgrades.length, 1);
});

// ---- the Machines row -------------------------------------------------

test("the Machines row says when an update runs, failed, or is still owed, and stays quiet when current", () => {
  const desktopVersion = "1.10.4-beta.11";
  const behind = record();
  assert.equal(machineRuntimeStatus({ install: behind, live: undefined, connected: true, runningVersion: "1.10.4-beta.10", desktopVersion })?.state, "pending");
  assert.equal(machineRuntimeStatus({ install: record({ installedVersion: desktopVersion }), live: undefined, connected: true, runningVersion: desktopVersion, desktopVersion }), undefined);
  assert.equal(machineRuntimeStatus({ install: behind, live: undefined, connected: false, runningVersion: "1.10.5", desktopVersion }), undefined, "what runs wins over the record");
  const live = snapshot({ operationId: "auto-upgrade-1.10.4-beta.11-5", phase: "transfer", message: "Copying the runtime…" });
  assert.deepEqual(machineRuntimeStatus({ install: behind, live, connected: true, runningVersion: "1.10.4-beta.10", desktopVersion }), { state: "updating", text: "Copying the runtime…" });
  // Settings opened mid-update: the record carries the running phase.
  assert.equal(machineRuntimeStatus({ install: record({ lastOperation: live }), live: undefined, connected: true, runningVersion: "1.10.4-beta.10", desktopVersion })?.state, "updating");
  const failed = record({ lastOperation: snapshot({ phase: "needs-attention", message: "The machine's current runtime did not stop, so it was not replaced.", error: "The machine's current runtime did not stop, so it was not replaced." }) });
  assert.deepEqual(machineRuntimeStatus({ install: failed, live: undefined, connected: true, runningVersion: "1.10.4-beta.10", desktopVersion }),
    { state: "failed", text: "Runtime update failed: The machine's current runtime did not stop, so it was not replaced." });
  // Stepping back for a member's work is not a failure.
  const stepped = record({ lastOperation: snapshot({ phase: "needs-attention", message: "A member started work…", recovery: { kind: "machine-busy", detail: "staged" } }) });
  assert.equal(machineRuntimeStatus({ install: stepped, live: undefined, connected: true, runningVersion: "1.10.4-beta.10", desktopVersion })?.state, "pending");
  assert.match(machineRuntimeStatus({ install: stepped, live: undefined, connected: true, runningVersion: "1.10.4-beta.10", desktopVersion })?.text ?? "", /waits for the machine to be idle/);
  // A setup that brought a program back stood down because it came back by
  // itself: nothing failed, and only a version behind is still pending.
  const cameBack = (installedVersion: string) => record({ installedVersion, lastOperation: snapshot({ operationId: "recovery-5", phase: "needs-attention",
    message: "The machine's program came back while it was being set up again, so it was not stopped.",
    error: "The machine's program came back while it was being set up again, so it was not stopped.", recovery: { kind: "machine-busy", detail: "staged" } }) });
  assert.equal(machineRuntimeStatus({ install: cameBack(desktopVersion), live: undefined, connected: true, runningVersion: desktopVersion, desktopVersion }), undefined);
  assert.deepEqual(machineRuntimeStatus({ install: cameBack("1.10.4-beta.10"), live: undefined, connected: true, runningVersion: "1.10.4-beta.10", desktopVersion }),
    { state: "pending", text: "Runtime update to 1.10.4-beta.11 pending; it starts when the machine is connected and idle." });
});

test("the waiting notice is believed only while the machine is connected and behind", () => {
  const desktopVersion = "1.10.4-beta.11";
  const waiting = snapshot({ operationId: "auto-upgrade-1.10.4-beta.11", phase: "preflight", message: "Waiting for Cloud run to finish its current work…" });
  assert.equal(machineRuntimeStatus({ install: record(), live: waiting, connected: true, runningVersion: "1.10.4-beta.10", desktopVersion })?.state, "updating");
  assert.equal(machineRuntimeStatus({ install: record(), live: waiting, connected: false, runningVersion: "1.10.4-beta.10", desktopVersion })?.state, "pending", "offline: the notice is stale");
  assert.equal(machineRuntimeStatus({ install: record({ installedVersion: desktopVersion }), live: waiting, connected: true, runningVersion: desktopVersion, desktopVersion }), undefined, "updated meanwhile: quiet");
  const noPayload = snapshot({ operationId: "auto-upgrade-1.10.4-beta.11", phase: "error", message: "The runtime on Cloud run cannot be updated from this desktop: dist/machine is missing.", error: "dist/machine is missing." });
  assert.deepEqual(machineRuntimeStatus({ install: record(), live: noPayload, connected: true, runningVersion: "1.10.4-beta.10", desktopVersion }), { state: "failed", text: "dist/machine is missing." });
});

// ---- automatic stop key ----------------------------------------------------

test("a current machine without the stop key gets it once it is idle, with its turns held", async () => {
  let busy = true;
  let due: string | undefined = "AKIAPOWERKEY000000001";
  const h = harness({
    records: [record({ serviceScope: "user", installedVersion: "1.10.4-beta.11" })],
    activity: () => activity({ appVersion: "1.10.4-beta.11", activeRunIds: busy ? ["run-1"] : [] }),
    powerDue: async () => due,
    taken: () => due
  });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0, "a busy machine is never restarted for its key");
  assert.match(h.progress.at(-1)?.message ?? "", /finish its current work before setting up its automatic stop/);
  busy = false;
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1);
  assert.deepEqual(h.holds, ["m1:setting up automatic stop on the machine; the turn starts when that is done"]);
  assert.equal(h.released(), 1);
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1, "the same key is handed over once per process");
  due = "AKIAPOWERKEY000000002";
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 2, "a new key is handed over even after an earlier attempt");
  due = undefined;
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 2);
});

test("a version upgrade already made in this process does not block a stop key pasted afterwards", async () => {
  let due: string | undefined;
  const h = harness({ powerDue: async () => due });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1, "the runtime update");
  due = "AKIAPOWERKEY000000001";
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 2, "the key pasted after it");
});

test("a stop key is never a reason to put an older runtime on a machine", async () => {
  const h = harness({
    records: [record({ installedVersion: "1.10.4-beta.11" })],
    activity: () => activity({ appVersion: "1.10.4-beta.12" }),
    powerDue: async () => "AKIAPOWERKEY000000001"
  });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0);
});

test("a stop key whose lookup fails is not handed over and does not break the version check", async () => {
  const h = harness({ powerDue: async () => { throw new Error("settings unreadable"); } });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1, "the runtime update still runs");
});

test("a key handover interrupted by a member's turn is tried again once the machine is idle", async () => {
  let busyOnce = true;
  const h = harness({
    records: [record({ installedVersion: "1.10.4-beta.11" })],
    activity: () => activity({ appVersion: "1.10.4-beta.11" }),
    powerDue: async () => "AKIAPOWERKEY000000001",
    outcome: () => {
      if (!busyOnce) return snapshot();
      busyOnce = false;
      return snapshot({ phase: "needs-attention", recovery: { kind: "machine-busy", detail: "busy" } });
    }
  });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1);
  assert.equal(h.service.hasWaiting(), true, "the machine is re-checked while it is busy");
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 2, "the key is handed over once the machine is idle");
  assert.equal(h.released(), 2, "every hold is released");
});

test("a machine known to run a newer runtime is not probed for a stop key", async () => {
  let probes = 0;
  const h = harness({
    records: [record({ installedVersion: "1.10.4-beta.12" })],
    activity: () => { probes++; return activity({ appVersion: "1.10.4-beta.12" }); },
    powerDue: async () => "AKIAPOWERKEY000000001"
  });
  await h.service.evaluate();
  await h.service.evaluate();
  assert.equal(probes, 0);
  assert.equal(h.upgrades.length, 0);
});

test("a stop key does not re-run an update of this version that already failed on the machine", async () => {
  const failed = snapshot({ operationId: "auto-upgrade-1.10.4-beta.11-1", phase: "needs-attention", recovery: { kind: "rolled-back", detail: "x" } });
  let probes = 0;
  const h = harness({
    records: [record({ lastOperation: failed })],
    activity: () => { probes++; return activity(); },
    powerDue: async () => "AKIAPOWERKEY000000001"
  });
  await h.service.evaluate();
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0);
  assert.equal(probes, 1, "asked once for this key, not on every trigger");
});

test("a stop key that could not be handed over for a temporary reason is tried again later by itself, a few times at most", async () => {
  let attempts = 0;
  const h = harness({
    records: [record({ installedVersion: "1.10.4-beta.11" })],
    activity: () => activity({ appVersion: "1.10.4-beta.11" }),
    powerDue: async () => "AKIAPOWERKEY000000001",
    retry: () => ({ keyId: "AKIAPOWERKEY000000001", attempts: ++attempts }),
    powerRetryMs: 5,
    powerMaxAttempts: 3
  });
  await h.service.evaluate();
  // Nothing but the retry timer evaluates the machine again.
  for (let waited = 0; h.upgrades.length < 3 && waited < 2_000; waited += 10) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(h.upgrades.length, 3, "the key is handed over again once the retry time has come");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(h.upgrades.length, 3, "and the automatic tries stop at the limit");
});

test("a run that records nothing new about the key is not repeated on every hello", async () => {
  const stale = { keyId: "AKIAPOWERKEY000000001", message: "AWS could not be reached.", failedAt: "2026-09-01T00:00:00.000Z", attempts: 1 };
  const h = harness({
    records: [record({ installedVersion: "1.10.4-beta.11", powerRetry: stale })],
    activity: () => activity({ appVersion: "1.10.4-beta.11" }),
    powerDue: async () => "AKIAPOWERKEY000000001",
    outcome: () => snapshot({ phase: "error", message: "The doctor could not reach the machine." }),
    powerRetryMs: 5
  });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1);
  await h.service.evaluate();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(h.upgrades.length, 1, "the same record state is attempted once, and no retry is scheduled for it");
});

test("only this exact version's automatic updates count as its own", () => {
  assert.equal(isAutoUpgradeOf("auto-upgrade-1.11.1-1727000000000", "1.11.1"), true);
  assert.equal(isAutoUpgradeOf("auto-upgrade-1.11.1-beta.6-1727000000000", "1.11.1"), false, "a beta of it is another version");
  assert.equal(isAutoUpgradeOf("auto-upgrade-1.11.1-beta.6-1727000000000", "1.11.1-beta.6"), true);
  assert.equal(isAutoUpgradeOf("op-button", "1.11.1"), false);
});

test("a key whose temporary failure was recorded before this process is tried again when its time comes", async () => {
  const pending = { keyId: "AKIAPOWERKEY000000001", message: "AWS could not be reached.", failedAt: new Date(Date.now() - 50).toISOString(), attempts: 1 };
  let due: string | undefined;
  const h = harness({
    records: [record({ serviceScope: "user", installedVersion: "1.10.4-beta.11", powerRetry: pending })],
    activity: () => activity({ appVersion: "1.10.4-beta.11" }),
    powerDue: async () => due,
    powerRetryMs: 80
  });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0, "not yet: inside its window");
  due = "AKIAPOWERKEY000000001";
  for (let waited = 0; h.upgrades.length < 1 && waited < 2_000; waited += 10) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(h.upgrades.length, 1, "nothing else would have come back to it");
});

test("the User's Try again re-attempts an update that already failed here, still only once the machine is idle", async () => {
  let busy = true;
  const h = harness({
    records: [record({ lastOperation: snapshot({ operationId: "auto-upgrade-1.10.4-beta.11-1", phase: "error", message: "The machine's current runtime did not stop." }) })],
    activity: () => activity(busy ? { activeRunIds: ["run-1"] } : {})
  });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0, "a failed automatic attempt is not repeated by itself");
  await h.service.retry("m1");
  assert.equal(h.upgrades.length, 0, "a busy machine is not drained for it");
  assert.equal(h.service.hasWaiting(), true, "it waits for idle");
  busy = false;
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1);
  assert.equal(h.holds.length, 1, "new turns are held while it runs");
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1, "one try per request");
});

test("an update this desktop's closing cut short is finished by itself once the machine is idle", async () => {
  const h = harness({ records: [record({ lastOperation: snapshot({ operationId: "auto-upgrade-1.10.4-beta.11-1", phase: "needs-attention",
    message: "The desktop closed while the machine was being set up.", error: "Setup was interrupted.", interrupted: true }) })] });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1, "interrupted is not refused");
  assert.equal(h.holds.length, 1);
});

// ---- the one-time move off SSH (agreement «единый механизм…», 2.9) --------

test("a machine on this very release that has not moved yet is still updated once: the update installs its watchdog", async () => {
  const h = harness({ records: [record({ installedVersion: "1.10.4-beta.11" })], activity: () => activity({ appVersion: "1.10.4-beta.11" }) });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1);
});

test("a machine that moved is never reached over SSH again, whatever version it runs", async () => {
  for (const options of [
    { records: [record({ transitionedAt: "2026-12-19T00:00:00.000Z" })] },
    { updatesItself: () => true }
  ]) {
    const h = harness(options);
    await h.service.evaluate();
    assert.equal(h.upgrades.length, 0);
    assert.equal(h.service.hasWaiting(), false);
  }
});

test("a machine that runs a newer program than this desktop is not moved by an older one", async () => {
  const h = harness({ activity: () => activity({ appVersion: "1.10.5" }) });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0);
});

test("a move cut short that left the program stopped is moved again over SSH, though the machine cannot connect to say it is idle", async () => {
  const cutShort = snapshot({ operationId: "auto-upgrade-1.10.4-beta.11-1", phase: "needs-attention",
    message: "The desktop closed while the machine was being set up.", error: "Setup was interrupted.", interrupted: true });
  const asked: string[] = [];
  const h = harness({ records: [record({ lastOperation: cutShort })], activity: () => undefined,
    programDown: async (item, target) => { asked.push(`${item.machineId}@${target.host}`); return true; } });
  await h.service.evaluate();
  assert.deepEqual(asked, ["m1@10.0.0.5"], "the machine itself is asked first");
  assert.equal(h.upgrades.length, 1);
  assert.match(h.upgrades[0].operationId, /^recovery-1\.10\.4-beta\.11-\d+$/, "a program that came back meanwhile is not stopped");
  assert.equal(h.holds.length, 1);
  assert.equal(h.log.find((entry) => entry.event === "machines.auto-upgrade.start")?.payload.resume, true);
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1, "once per start of this desktop");
  // A resumed move that failed is tried once more by the next start, and an
  // automatic update that failed mid-drain counts as cut short too.
  for (const last of [
    snapshot({ operationId: "recovery-1.10.4-beta.11-2", phase: "error", message: "SSH dropped." }),
    snapshot({ operationId: "auto-upgrade-1.10.4-beta.11-3", phase: "error", message: "SSH dropped." })
  ]) {
    const next = harness({ records: [record({ lastOperation: last })], activity: () => undefined, isConnected: () => false, programDown: async () => true });
    await next.service.evaluate();
    assert.equal(next.upgrades.length, 1, last.operationId);
  }
});

test("a move cut short whose program is still there, or that cannot be asked, is looked at again later rather than moved", async () => {
  const cutShort = snapshot({ operationId: "auto-upgrade-1.10.4-beta.11-1", phase: "needs-attention", message: "x", interrupted: true });
  let answer: () => Promise<boolean> = async () => false;
  const h = harness({ records: [record({ lastOperation: cutShort })], activity: () => undefined, programDown: () => answer() });
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0);
  assert.equal(h.service.hasWaiting(), true, "the periodic re-check looks again");
  assert.deepEqual(h.events(), ["machines.auto-upgrade.program-alive"]);
  answer = async () => { throw new Error("ssh: connect timed out"); };
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 0);
  answer = async () => true;
  await h.service.evaluate();
  assert.equal(h.upgrades.length, 1, "moved once the machine says nothing of its program runs");
});

test("only a move cut short is resumed without the machine connecting; a step back for a member's work, or none at all, waits for it", async () => {
  for (const lastOperation of [
    undefined,
    snapshot({ operationId: "recovery-1.10.4-beta.11-1", phase: "needs-attention", message: "x", recovery: { kind: "machine-busy", detail: "came back" } }),
    snapshot({ operationId: "upgrade-1757000000", phase: "error", message: "x" }),
    snapshot({ operationId: "auto-upgrade-1.10.4-beta.11-1", phase: "ready", message: "x" })
  ]) {
    const h = harness({ records: [record({ lastOperation })], activity: () => undefined, isConnected: () => false, programDown: async () => true });
    await h.service.evaluate();
    assert.equal(h.upgrades.length, 0, lastOperation?.operationId ?? "no operation");
  }
  // Its program gone for another reason, it is moved again when the User asks (Reconnect on the AWS page).
  const asked = harness({ records: [record({})], activity: () => undefined, isConnected: () => false, programDown: async () => true });
  await asked.service.retry("m1");
  assert.equal(asked.upgrades.length, 1);
});
