import assert from "node:assert/strict";
import test from "node:test";
import { readMachineBundle } from "./machineInstaller";
import type { MachineInstallRecord } from "../../shared/machineInstall";
import { bundleFixture, harness, INSTANCE, probeOutput, TARGET, type Harness } from "./machineInstaller/test/installerFixtures";

// The one-time move of a machine set up over SSH (agreement «единый механизм
// обслуживания машин через сервер», 2.9): the last install over SSH puts its
// watchdog in place, and from then on nothing reaches it over SSH.

const RUNNING_OLD = probeOutput({
  state: JSON.stringify({ version: "1.3.0", digest: "old" }),
  "active-release": "1.3.0-old",
  enrollment: "present",
  "service-scope": "system",
  "service-state": "active",
  "runtime-pids": "4210"
}, ["1.3.0-old"]);

const indexOf = (h: Harness, match: (script: string, input?: string) => boolean): number =>
  h.calls.findIndex((call) => match(call.script, typeof call.input === "string" ? call.input : undefined));

test("the move writes the unit with the watchdog's line, installs the watchdog before the start, and counts once the program says it updates itself", async () => {
  const took = { h: undefined as Harness | undefined };
  const h = harness({ probe: RUNNING_OLD, updatesItself: () => Boolean(took.h?.calls.some((call) => call.script.includes("--take-watchdog"))) });
  took.h = h;
  const result = await h.service.upgrade({ machineId: "m1", operationId: "op1", target: TARGET });
  assert.equal(result.snapshot.phase, "ready");
  const unit = indexOf(h, (_script, input) => Boolean(input?.includes("[Service]")));
  const take = indexOf(h, (script) => script.includes("--take-watchdog"));
  const start = indexOf(h, (script) => /systemctl start 'accordagents-machine\.service'/.test(script));
  assert.ok(unit >= 0 && take > unit && start > take, `unit ${unit} < watchdog ${take} < start ${start}`);
  const input = String(h.calls[unit].input);
  assert.match(input, /ExecStartPre=-\+\/usr\/local\/libexec\/accordagents-watchdog start accordagents-machine/);
  assert.match(input, /StartLimitIntervalSec=0/);
  const script = h.calls[take].script;
  assert.match(script, /sudo -n '\/usr\/bin\/node' '\/home\/ubuntu\/accordagents-machine\/current\/accordagents-machine\.cjs' --take-watchdog/);
  assert.match(script, /--user 'ubuntu' --service 'accordagents-machine' --install-root '\/home\/ubuntu\/accordagents-machine' --user-data '\/home\/ubuntu\/\.accordagents\/machine'/);
  assert.equal(result.record.transitionedAt, "2026-09-07T00:00:00.000Z");
});

test("a move whose program does not come back is undone: the watchdog's file goes before the release it replaced is put back", async () => {
  const h = harness({ probe: RUNNING_OLD, connected: false, updatesItself: () => false });
  const result = await h.service.upgrade({ machineId: "m1", operationId: "op2", target: TARGET });
  assert.equal(result.snapshot.recovery?.kind, "rolled-back");
  const drop = indexOf(h, (script) => script.includes("rm -f '/etc/accordagents/watchdog.d/accordagents-machine.env'"));
  const activations = h.calls.map((call, index) => [call.script, index] as const).filter(([script]) => script.includes("mv -Tf"));
  assert.equal(activations.length, 2);
  assert.ok(drop >= 0 && drop < activations[1][1], "the watchdog lets go of it before the old release runs again");
  assert.match(h.calls[drop].script, /rm -f '\/home\/ubuntu\/accordagents-machine\/program\/watched'/);
  assert.equal(result.record.transitionedAt, undefined);
});

test("a program that comes back without saying it updates itself is not counted as moved", async () => {
  const h = harness({ probe: RUNNING_OLD, updatesItself: () => false });
  const result = await h.service.upgrade({ machineId: "m1", operationId: "op3", target: TARGET });
  assert.equal(result.snapshot.phase, "ready");
  assert.equal(result.record.transitionedAt, undefined);
  assert.ok(result.snapshot.warnings?.some((warning) => /did not say it updates itself/.test(warning)));
});

test("a machine on this release that has not moved yet still takes its watchdog, without copying the release again", async () => {
  const dir = bundleFixture();
  const digest = readMachineBundle(dir).digest;
  const took = { h: undefined as Harness | undefined };
  const h = harness({
    bundleDir: dir,
    probe: probeOutput({
      state: JSON.stringify({ version: "1.4.0", digest }), "active-release": `1.4.0-${digest.slice(0, 12)}`,
      enrollment: "present", "service-scope": "system", "service-state": "active"
    }),
    updatesItself: () => Boolean(took.h?.calls.some((call) => call.script.includes("--take-watchdog")))
  });
  took.h = h;
  const result = await h.service.upgrade({ machineId: "m1", operationId: "op4", target: TARGET });
  assert.equal(result.snapshot.phase, "ready");
  assert.equal(h.uploads.length, 0, "the release that runs is kept");
  assert.ok(indexOf(h, (script) => script.includes("printf 'drained=")) >= 0, "its program is stopped first, as for any switch");
  assert.ok(indexOf(h, (script) => script.includes("--take-watchdog")) >= 0);
  assert.equal(result.record.transitionedAt, "2026-09-07T00:00:00.000Z");
});

test("a watchdog that fails to install leaves the machine running its new program, not stopped; the move is tried again", async () => {
  const h = harness({ probe: RUNNING_OLD, updatesItself: () => false, watchdogFailure: "sudo: a terminal is required" });
  const result = await h.service.upgrade({ machineId: "m1", operationId: "op6", target: TARGET });
  assert.equal(result.snapshot.phase, "ready");
  const take = indexOf(h, (script) => script.includes("--take-watchdog"));
  const drop = indexOf(h, (script) => script.includes("rm -f '/etc/accordagents/watchdog.d/accordagents-machine.env'"));
  const start = indexOf(h, (script) => /systemctl start 'accordagents-machine\.service'/.test(script));
  assert.ok(take >= 0 && drop > take && start > drop, `watchdog ${take} < dropped ${drop} < start ${start}`);
  assert.ok(result.snapshot.warnings?.some((warning) => /watchdog could not be installed/.test(warning)));
  assert.equal(result.record.transitionedAt, undefined);
});

test("a machine whose user has no root without a password takes no watchdog and is not counted as moved", async () => {
  const h = harness({ probe: probeOutput({ ...Object.fromEntries(RUNNING_OLD.trim().split("\n").filter((line) => !line.startsWith("release="))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])), "service-scope": "user", sudo: "missing" }, ["1.3.0-old"]),
  updatesItself: () => false });
  const result = await h.service.upgrade({ machineId: "m1", operationId: "op5", target: TARGET });
  assert.equal(indexOf(h, (script) => script.includes("--take-watchdog")), -1);
  const unit = indexOf(h, (_script, input) => Boolean(input?.includes("[Service]")));
  assert.ok(!String(h.calls[unit]?.input).includes("ExecStartPre"));
  assert.ok(result.snapshot.warnings?.some((warning) => /cannot run commands as root without a password/.test(warning)));
  assert.equal(result.record.transitionedAt, undefined);
});

test("a machine on an AWS instance this app made also takes the timer that reads another computer's environment from its tags; one elsewhere does not", async () => {
  const onAws = (h: Harness) => h.calls[indexOf(h, (script) => script.includes("--take-watchdog"))].script;
  const took = { h: undefined as Harness | undefined };
  const aws = harness({ probe: RUNNING_OLD, updatesItself: () => Boolean(took.h?.calls.some((call) => call.script.includes("--take-watchdog"))) });
  took.h = aws;
  await aws.service.upgrade({ machineId: "m1", operationId: "op-aws", target: INSTANCE });
  assert.match(onAws(aws), / --aws-environments$/m);
  const other = { h: undefined as Harness | undefined };
  const own = harness({ probe: RUNNING_OLD, updatesItself: () => Boolean(other.h?.calls.some((call) => call.script.includes("--take-watchdog"))) });
  other.h = own;
  await own.service.upgrade({ machineId: "m1", operationId: "op-own", target: TARGET });
  assert.doesNotMatch(onAws(own), /--aws-environments/);
});

test("a move cut short is resumed only where nothing of the program runs: a stopped or failed unit with no process of it left", async () => {
  const record: MachineInstallRecord = { machineId: "m1", target: TARGET, installRoot: "/home/ubuntu/accordagents-machine",
    userDataDir: "/home/ubuntu/.accordagents/machine", serviceName: "accordagents-machine", serviceScope: "system" };
  const cases: Array<[Record<string, string>, boolean]> = [
    [{ "service-state": "failed" }, true],
    [{ "service-state": "inactive" }, true],
    [{ "service-state": "active", "runtime-pids": "4210" }, false],
    // Still stopping: systemd has not given up on the old program yet.
    [{ "service-state": "deactivating", "runtime-pids": "4210" }, false],
    [{ "service-state": "failed", "provider-pids": "5120" }, false],
    [{ "service-state": "failed", "supervisor-pids": "5100" }, false]
  ];
  for (const [fields, down] of cases) {
    const h = harness({ probe: probeOutput({ enrollment: "present", "service-scope": "system", ...fields }) });
    assert.equal(await h.service.programDown(TARGET, record), down, JSON.stringify(fields));
    assert.equal(h.calls.length, 1, "one look, nothing changed on the machine");
  }
});
