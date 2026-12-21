import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import test from "node:test";
import type { HostedCreateSnapshot, HostedVm } from "../../../shared/types";
import type { MachineJoinPackage } from "../../../shared/machineJoin";
import { CommandError, runCommand, type CommandResult } from "../command";
import type { CheckedServerLink } from "./hostedLink";
import { commandFailure, HostedMachines, runToItsEnd } from "./hostedMachines";
import { rootRunner, type HostedPreparation } from "./hostedPrepare";
import { hostedCapacity, hostedSizeLimits, MACHINE_WAITING_OWNER_LINE, parseHostedStatus } from "./hostedStatus";
import { HOSTED_ACCOUNT, HOSTED_IMAGE, hostedLayout } from "./hostLayout";
import { HOSTED_HUNG_ROUNDS, HOSTED_SANDBOX_PROFILE, hostedCommandScript, hostedNetworkRules, hostedPrepareScript, hostedQaPrepareScript } from "./hostScripts";
import { hostedLimaYaml, hostedProvisionScript } from "./limaTemplate";

const GIB = 1024 ** 3;
const VM = "aa-0123456789";
const LINK = "https://lena.example/join#the-secret-part";

const lima = (status: string, id = VM): string => JSON.stringify({ name: id, status, cpus: 4, memory: 8 * GIB, disk: 100 * GIB });
const meta = (id = VM): string => `meta ${id} ${Buffer.from(JSON.stringify({ name: "Lena", ownerName: "Lena", hubUrl: "https://lena.example", system: "Ubuntu 24.04", createdAt: "2026-12-18T10:00:00.000Z" })).toString("base64")}`;
const said = (...lines: string[]): string[] => lines.map((line) => `line ${VM} accordagents-${line}`);

function result(stdout = "", exitCode = 0, stderr = ""): CommandResult {
  return { command: "accordagents-vms", args: [], stdout, stderr, exitCode, timedOut: false };
}

/** The machines' command as a script of answers, and a clock that moves only when the code sleeps. */
function stand(options: {
  startFails?: boolean; status: string[][]; claims?: Array<CheckedServerLink["state"]>; env?: NodeJS.ProcessEnv;
  /** A machine already there and started. */
  running?: boolean;
  failStatus?: () => boolean;
  stopFails?: boolean;
  /** Its command is the one an earlier version installed. */
  olderCommand?: boolean;
}) {
  const calls: Array<{ file: string; args: string[]; input?: string }> = [];
  const snapshots: HostedCreateSnapshot[] = [];
  let clock = 0;
  let statusCalls = 0;
  let started = Boolean(options.running);
  // The answers name VM; the machine made gets its own random id.
  let made = VM;
  let linkChecks = 0;
  let finished: (snapshot: HostedCreateSnapshot) => void = () => undefined;
  const done = new Promise<HostedCreateSnapshot>((resolve) => { finished = resolve; });
  const layout = hostedLayout(options.env ?? { ACCORDAGENTS_HOSTED_ROOT: "/private/tmp/hosted-test" });
  const pkg = { ownerName: "Lena Petrova", expiresAt: "2026-12-19T10:00:00.000Z", hubUrl: "https://lena.example" } as MachineJoinPackage;
  const machines = new HostedMachines({
    layout,
    run: async (file, args, runOptions) => {
      const command = layout.qa ? args : args.slice(4);
      calls.push({ file, args, ...(runOptions?.input !== undefined ? { input: runOptions.input } : {}) });
      if (command[0] === "start" && options.startFails) return result("", 1, 'time="2026-12-18" level=fatal msg="vz: \\"failed\\" to start"\n');
      if (command[0] === "resize" && options.stopFails) return result("", 1, 'level=fatal msg="the machine did not stop"');
      if (command[0] === "create") made = command[1]!;
      if (command[0] === "start") started = true;
      // Before its start the machine has said nothing (the size check reads the list too).
      if (command[0] === "status" && options.failStatus?.()) return result("", 1, 'level=fatal msg="lima is busy"');
      if (command[0] === "status") return result(started ? options.status[Math.min(statusCalls++, options.status.length - 1)]!.join("\n").replaceAll(VM, made) : "");
      return result();
    },
    preparation: { status: async () => options.olderCommand
      ? { prepared: false, missing: ["a newer machines' command"], installed: true }
      : { prepared: true, missing: [], installed: true } } as unknown as HostedPreparation,
    loader: async () => "#!/bin/sh\necho loader\n",
    thisMachine: async () => ({ model: "Mac Studio", chip: "Apple M2 Ultra", memoryBytes: 64 * GIB, cores: 24, diskBytes: 1000 * GIB, canHostMachines: true }),
    diskSpace: async () => ({ totalBytes: 1000 * GIB, freeBytes: 800 * GIB }),
    publishCreation: (snapshot) => { snapshots.push(snapshot); if (snapshot.phase !== "running") finished(snapshot); },
    publishView: () => undefined,
    checkLink: async (text) => {
      assert.equal(text, LINK);
      const state = linkChecks === 0 ? "open" : options.claims?.[Math.min(linkChecks - 1, options.claims.length - 1)] ?? "pending";
      linkChecks += 1;
      return { link: LINK, hubUrl: "https://lena.example", token: "t", package: pkg, state };
    },
    sleep: async (ms) => { clock += ms; },
    now: () => clock
  });
  const commands = (): string[][] => calls.map((call) => layout.qa ? call.args : call.args.slice(4));
  return { machines, calls, commands, snapshots, done };
}

const NEW = { link: LINK, name: "Lena", memoryGiB: 8, cpus: 4, diskGiB: 100 };

test("a machine is made from a checked link: the link reaches it only on stdin, never in its template, and it is done once it says ready", async () => {
  const ui = stand({ status: [
    [lima("Running"), meta(), ...said("step program")],
    [lima("Running"), meta(), ...said("step program", "step connect")],
    [lima("Running"), meta(), ...said("step program", "step connect", "state ready")]
  ], claims: ["accepted"] });
  const started = await ui.machines.create(NEW);
  assert.ok(!("ownerName" in started), "no person is named (the User, 2026-12-20)");
  const final = await ui.done;
  assert.equal(final.phase, "done");
  assert.deepEqual(final.steps.map((step) => [step.id, step.state]),
    [["create", "done"], ["system", "done"], ["encrypt", "done"], ["program", "done"], ["confirm", "done"], ["connect", "done"]]);
  assert.deepEqual(ui.commands().map((command) => command[0]).filter((name) => name !== "status"), ["create", "meta", "start", "link"]);
  const yaml = ui.calls.find((call) => call.args[0] === "create")!.input!;
  assert.ok(!yaml.includes("the-secret-part"), "the template keeps no link");
  assert.ok(yaml.includes(HOSTED_IMAGE.digest), "the system image is pinned");
  assert.match(yaml, /^mounts: \[\]$/m);
  assert.equal(ui.calls.find((call) => call.args[0] === "link")!.input, `${LINK}\n`);
  assert.equal(JSON.parse(ui.calls.find((call) => call.args[0] === "meta")!.input!).hubUrl, "https://lena.example");
});

test("a machine whose system does not start is deleted, with Lima's own words; it never got the link", async () => {
  const ui = stand({ startFails: true, status: [[]] });
  await ui.machines.create(NEW);
  const final = await ui.done;
  assert.equal(final.phase, "error");
  assert.equal(final.message, 'vz: "failed" to start');
  assert.equal(final.steps.find((step) => step.id === "system")?.state, "failed");
  assert.deepEqual(ui.commands().map((command) => command[0]).filter((name) => name !== "status"), ["create", "meta", "start", "delete"]);
});

test("a new machine's steps follow its boot: its disk once it says so, tools, the owner's confirmation while its start waits, then its connection", async () => {
  const ui = stand({ status: [
    [lima("Running"), meta(), ...said("step prepare", "say Installing Node.js.")],
    [lima("Running"), meta(), ...said("step prepare", "step encrypt")],
    [lima("Running"), meta(), ...said("step prepare", "step encrypt", "step program")],
    [lima("Running"), meta(), ...said("step program", "step connect")],
    [lima("Running"), meta(), ...said("step unlock", "state waiting-start")],
    [lima("Running"), meta(), ...said("step unlock", "state unlocked")],
    [lima("Running"), meta(), ...said("step unlock", "state unlocked", "state ready")]
  ], claims: ["accepted"] });
  await ui.machines.create(NEW);
  const final = await ui.done;
  assert.equal(final.phase, "done");
  assert.ok(final.steps.every((step) => step.state === "done"));
  const current = (snapshot: HostedCreateSnapshot) => snapshot.steps.find((step) => step.state === "current");
  const order = ui.snapshots.map((snapshot) => current(snapshot)?.id).filter((id, index, all) => id && id !== all[index - 1]);
  assert.deepEqual(order, ["create", "system", "encrypt", "program", "confirm", "connect"]);
  const confirming = ui.snapshots.map(current).find((step) => step?.id === "confirm");
  assert.match(confirming?.detail ?? "", /Start to be confirmed on the computer or phone of the server’s owner/);
  const installing = ui.snapshots.find((snapshot) => current(snapshot)?.detail === "Installing Node.js.");
  assert.equal(installing && current(installing)?.id, "system", "installing on its open system is not encrypting yet");
});

test("a server that does not answer is not a start waiting for its owner; time spent waiting is not the setup's hour, and a start that waits again moves the steps back", async () => {
  const waiting = (state: string) => [lima("Running"), meta(), ...said("step unlock", `state ${state}`)];
  const unlocked = [lima("Running"), meta(), ...said("step unlock", "state unlocked")];
  const ui = stand({ status: [
    [lima("Running"), meta(), ...said("step encrypt", "step program", "step connect")],
    ...Array.from({ length: 150 }, () => waiting("waiting-server")),
    ...Array.from({ length: 350 }, () => waiting("waiting-start")),
    ...Array.from({ length: 800 }, () => unlocked),
    waiting("waiting-start"), unlocked,
    [lima("Running"), meta(), ...said("step unlock", "state unlocked", "state ready")]
  ], claims: ["accepted"] });
  await ui.machines.create(NEW);
  const final = await ui.done;
  assert.equal(final.phase, "done", "an hour and more since its setup began, most of it waiting");
  const confirm = ui.snapshots.map((snapshot) => snapshot.steps.find((step) => step.id === "confirm")!);
  assert.equal(confirm.find((step) => step.state === "current")?.detail, "Waiting for the server.");
  const both = ui.snapshots.filter((snapshot) => snapshot.steps.filter((step) => step.state === "current").length > 1);
  assert.equal(both.length, 0, "one step at a time, back or forth");
  const connecting = ui.snapshots.findIndex((snapshot) => snapshot.steps.at(-1)!.state === "current");
  assert.ok(confirm.slice(connecting).some((step) => step.state === "current"), "waiting again, it is back at the confirmation");

  const silent = stand({ status: [[lima("Running"), meta(), ...said("step encrypt", "step program", "step connect", "step unlock", "state waiting-server")]], claims: ["accepted"] });
  await silent.machines.create(NEW);
  const left = await silent.done;
  assert.equal(left.phase, "done");
  assert.match(left.message, /waits for the server; once it answers, its start is to be confirmed/);
  assert.ok(!silent.snapshots.some((snapshot) => snapshot.steps.some((step) => /is asked on/.test(step.detail ?? ""))), "nobody is asked while its server does not answer");

  // One that stops each time it is started is not followed for ever.
  const looping = stand({ status: [[lima("Running"), meta(), ...said("step encrypt", "step program", "step connect")], [lima("Stopped"), meta()]], claims: ["accepted"] });
  await looping.machines.create(NEW);
  assert.match((await looping.done).message, /did not finish in an hour/);
});

test("two creations asked together get no more than this Mac has free", async () => {
  const ui = stand({ status: [[lima("Running"), meta(), ...said("step program")]], claims: ["open"] });
  const results = await Promise.allSettled([ui.machines.create({ ...NEW, memoryGiB: 40 }), ui.machines.create({ ...NEW, memoryGiB: 40 })]);
  assert.deepEqual(results.map((item) => item.status), ["fulfilled", "rejected"]);
  assert.doesNotMatch(String((results[1] as PromiseRejectedResult).reason), /already used/);
});

test("a resize whose stop fails starts the machine again, so the service goes on starting it", async () => {
  const ui = stand({ status: [[lima("Running"), meta(), ...said("state ready")]], running: true, stopFails: true });
  await assert.rejects(ui.machines.resize({ vmId: VM, memoryGiB: 8, cpus: 4, diskGiB: 100 }), /did not stop/);
  assert.deepEqual(ui.commands().map((command) => command[0]).filter((name) => name !== "status"), ["resize", "start"]);
});

test("a Mac whose machines' command an earlier version installed takes no change until it is prepared again, and is still read", async () => {
  const ui = stand({ status: [[lima("Running"), meta(), ...said("state ready")]], running: true, olderCommand: true });
  await assert.rejects(ui.machines.resize({ vmId: VM, memoryGiB: 8, cpus: 4, diskGiB: 100 }), /preparing again/);
  await assert.rejects(ui.machines.remove(VM), /preparing again/);
  assert.deepEqual(ui.commands().map((command) => command[0]).filter((name) => name !== "status"), []);
  assert.equal((await ui.machines.view()).vms[0]?.state, "running");
});

test("a machine its owner's computer has not accepted in three minutes is left waiting, not deleted", async () => {
  const ui = stand({ status: [[lima("Running"), meta(), ...said("step program", "step connect", `say ${MACHINE_WAITING_OWNER_LINE}`)]], claims: ["pending"] });
  await ui.machines.create(NEW);
  const final = await ui.done;
  assert.equal(final.phase, "done");
  assert.match(final.message, /accepted once AccordAgents is open on the computer that owns the server/);
  assert.ok(!ui.commands().some((command) => command[0] === "delete"));
});

test("a machine its owner's computer refused fails with that reason", async () => {
  const ui = stand({ status: [[lima("Running"), meta(), ...said("step program", "step connect")]], claims: ["refused"] });
  await ui.machines.create(NEW);
  const final = await ui.done;
  assert.equal(final.phase, "error");
  assert.match(final.message, /was not accepted on the server/);
});

test("outside a test copy the command runs only as the machines' account, through sudo without a password", async () => {
  const ui = stand({ status: [[]], env: {} });
  await ui.machines.view();
  assert.deepEqual(ui.calls[0], { file: "/usr/bin/sudo", args: ["-n", "-u", "_accordagentsvm", "/Library/AccordAgents/bin/accordagents-vms", "status"] });
});

test("the status of each machine comes from Lima and its own console lines; another machine's lines or a foreign VM do not count", () => {
  const other = "aa-9999999999";
  const vms = parseHostedStatus([
    lima("Running"), meta(), `used ${VM} 12582912`, ...said("step program", "state ready", "usage memory=5368709120 disk=1"),
    lima("Running", other), meta(other), `line ${other} accordagents-say ${MACHINE_WAITING_OWNER_LINE}`,
    JSON.stringify({ name: "qa1", status: "Running" }), "line qa1 accordagents-state ready",
    `line ${VM} accordagents-say \u001b[31mred\u0007`
  ].join("\n"));
  assert.deepEqual(vms.map((vm) => [vm.id, vm.state]), [[VM, "running"], [other, "waiting-owner"]]);
  assert.equal(vms[0]!.diskUsedBytes, 12 * GIB);
  assert.equal(vms[0]!.memoryUsedBytes, 5 * GIB);
  assert.equal(vms[0]!.detail, "[31mred", "control characters are dropped from what a machine says");
  const later = parseHostedStatus([lima("Running"), ...said("state ready", "step program")].join("\n"));
  assert.equal(later[0]!.state, "setting-up", "a step after ready means it is setting up again");
  assert.equal(parseHostedStatus([lima("Broken"), meta()].join("\n"))[0]!.state, "failed");
  assert.equal(parseHostedStatus([lima("Stopped"), ...said("state ready")].join("\n"))[0]!.state, "stopped");
});

test("macOS keeps a sixteenth of the memory (at least 8 GB) and a tenth of the disk (at least 64 GB); a disk only grows", () => {
  const vm: HostedVm = { id: VM, name: "Lena", system: "Ubuntu 24.04", memoryBytes: 16 * GIB, cpus: 4,
    diskBytes: 200 * GIB, diskUsedBytes: 50 * GIB, memoryUsedBytes: 6 * GIB, state: "running" };
  assert.equal(hostedCapacity({ memoryBytes: 16 * GIB, cores: 8, diskBytes: 500 * GIB, diskFreeBytes: 300 * GIB, vms: [] }).keptMemoryBytes, 8 * GIB);
  const studio = hostedCapacity({ memoryBytes: 256 * GIB, cores: 24, diskBytes: 2000 * GIB, diskFreeBytes: 1000 * GIB, vms: [vm] });
  assert.equal(studio.keptMemoryBytes, 16 * GIB);
  assert.equal(studio.freeDiskBytes, (1000 - 150 - 200) * GIB, "free minus what the disk may still grow by, minus the reserve");
  const resize = hostedSizeLimits(studio, [vm, { ...vm, id: "aa-9999999999", memoryBytes: 32 * GIB }], vm);
  assert.equal(resize.minDiskGiB, 200);
  assert.equal(resize.minMemoryGiB, 6, "not below what it uses");
  assert.equal(resize.maxMemoryGiB, 256 - 16 - 32, "what the others have is not free");
  assert.equal(hostedSizeLimits(studio, [vm]).minDiskGiB, 20);
  assert.equal(hostedSizeLimits(studio, [vm]).freeMoreDiskGiB, 0);
  // 50 GB free under a 100 GB reserve: those 50 GB and the smallest machine's 20 GB.
  const full = hostedCapacity({ memoryBytes: 64 * GIB, cores: 12, diskBytes: 1000 * GIB, diskFreeBytes: 50 * GIB, vms: [] });
  assert.equal(hostedSizeLimits(full, []).freeMoreDiskGiB, 70);
});

test("Lima's failures are its own last words; a refused sudo asks to prepare this Mac again", async () => {
  // Through the app's command runner, which rejects a failed command.
  assert.equal(commandFailure(await runToItsEnd(runCommand, "/bin/sh", ["-c", "echo 'Stop the machine first.' >&2; exit 64"], {})), "Stop the machine first.");
  // One that ended well but was not given its input (a link) is no success.
  const notGiven = async (): Promise<CommandResult> => { throw new CommandError("write EPIPE", result("", 0, "write EPIPE")); };
  await assert.rejects(runToItsEnd(notGiven, "accordagents-vms", ["link", VM], {}), /EPIPE/);
  assert.equal(commandFailure(result("", 1, "level=info msg=\"x\"\nlevel=fatal msg=\"instance \\\"aa\\\" not found\"\n")), 'instance "aa" not found');
  assert.match(commandFailure(result("", 1, "sudo: a password is required\n")), /Prepare this Mac again/);
});

test("every script the app writes is valid shell", () => {
  for (const [name, script] of Object.entries({
    command: hostedCommandScript(), prepare: hostedPrepareScript("/Library/AccordAgents"), qa: hostedQaPrepareScript("/private/tmp/x"),
    provision: hostedProvisionScript("Lena", "#!/bin/sh\necho loader\n")
  })) {
    const check = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
    assert.equal(check.status, 0, `${name}: ${check.stderr}`);
  }
  assert.throws(() => hostedLimaYaml({ name: "x", memoryGiB: 0, cpus: 1, diskGiB: 20 }, ""), /Not a size/);
  // The rule file preparing writes is the one its status reads as current, byte for byte.
  const written = /^cat > "\$ROOT\/network\.pf" <<'(\w+)'\n[\s\S]*?\n\1\n/m.exec(hostedPrepareScript("/Library/AccordAgents"))?.[0];
  const root = mkdtempSync(path.join(tmpdir(), "hosted-rules-"));
  try {
    assert.equal(spawnSync("bash", ["-c", `ROOT='${root}'\n${written}`]).status, 0);
    assert.equal(readFileSync(path.join(root, "network.pf"), "utf8"), hostedNetworkRules());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the machines' own ssh on 127.0.0.1 passes every packet, not only the first (a Mac mini's setup hung, 2026-12-21)", { skip: process.platform !== "darwin" }, () => {
  // As macOS's pf reads it; this Mac's own account in place of the machines'.
  const rules = hostedNetworkRules().replaceAll(HOSTED_ACCOUNT, userInfo().username);
  const parsed = spawnSync("/sbin/pfctl", ["-nvf", "-"], { input: rules, encoding: "utf8" });
  assert.equal(parsed.status, 0, parsed.stderr);
  const pass = parsed.stdout.split("\n").find((line) => line.startsWith("pass out quick"));
  assert.match(pass ?? "", /from 127\.0\.0\.1 to 127\.0\.0\.1 user = \d+ no state$/);
  assert.match(parsed.stdout, /^block return out quick .* to <accordagents-local> user = \d+$/m);
});

test("the command reads a machine that has said nothing yet (just started, its console empty)", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hosted-command-"));
  try {
    const vm = path.join(root, "VMs", "lima", VM);
    mkdirSync(path.join(root, "bin"), { recursive: true });
    mkdirSync(path.join(root, "lima", "2.3.1", "bin"), { recursive: true });
    symlinkSync("2.3.1", path.join(root, "lima", "current"));
    // As Lima 2.3.1 does once a machine's template is over 64 KB: its json format fails the whole list.
    writeFileSync(path.join(root, "lima", "2.3.1", "bin", "limactl"),
      `#!/bin/sh\n[ "$3" = json ] && { echo 'level=fatal msg="bufio.Scanner: token too long"' >&2; exit 1; }\necho '${lima("Running")}'\n`);
    chmodSync(path.join(root, "lima", "2.3.1", "bin", "limactl"), 0o755);
    mkdirSync(vm, { recursive: true });
    writeFileSync(path.join(vm, "lima.yaml"), "vmType: vz\n");
    writeFileSync(path.join(vm, "accordagents.json"), JSON.stringify({ name: "Lena" }));
    writeFileSync(path.join(vm, "serialv.log"), "Ubuntu boot lines only\n");
    writeFileSync(path.join(root, "bin", "accordagents-vms"), hostedCommandScript());
    const run = spawnSync("bash", [path.join(root, "bin", "accordagents-vms"), "status"], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(parseHostedStatus(run.stdout).map((item) => [item.id, item.name, item.state]), [[VM, "Lena", "starting"]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the list keeps the line that said a machine is ready, whatever its usage lines and bytes; a start waits for the network rule; a resize stays started", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hosted-lines-"));
  try {
    const vm = path.join(root, "VMs", "lima", VM);
    mkdirSync(path.join(root, "bin"), { recursive: true });
    mkdirSync(path.join(root, "lima", "2.3.1", "bin"), { recursive: true });
    symlinkSync("2.3.1", path.join(root, "lima", "current"));
    writeFileSync(path.join(root, "lima", "2.3.1", "bin", "limactl"),
      `#!/bin/sh
echo "$@" >> ${JSON.stringify(path.join(root, "limactl.calls"))}
[ "$1" = list ] && echo '${lima("Running")}'
exit 0
`);
    chmodSync(path.join(root, "lima", "2.3.1", "bin", "limactl"), 0o755);
    mkdirSync(vm, { recursive: true });
    writeFileSync(path.join(vm, "lima.yaml"), "vmType: vz\n");
    writeFileSync(path.join(vm, "ha.pid"), String(process.pid));
    // Up for hours: one ready line, then usage every 5 minutes, one line not UTF-8.
    const usage = Array.from({ length: 45 }, (_, index) => `accordagents-usage memory=${index + 1} disk=1`);
    writeFileSync(path.join(vm, "serialv.log"), Buffer.concat([Buffer.from(`accordagents-state ready\n${usage.join("\n")}\naccordagents-say `), Buffer.from([0xd0, 0x0a])]));
    const command = path.join(root, "bin", "accordagents-vms");
    writeFileSync(command, hostedCommandScript());
    const run = (...args: string[]) => spawnSync("bash", [command, ...args], { encoding: "utf8", env: { ...process.env, LC_ALL: "en_US.UTF-8" } });
    const status = run("status");
    assert.equal(status.status, 0, status.stderr);
    assert.deepEqual(parseHostedStatus(status.stdout).map((item) => [item.state, item.memoryUsedBytes]), [["running", 45]]);
    // A resize leaves it one the service starts, whoever asked for it gone.
    assert.equal(run("resize", VM, "8", "4", "100").status, 0);
    assert.ok(readFileSync(path.join(root, "limactl.calls"), "utf8").includes(`edit --tty=false --memory=8 --cpus=4 --disk=100 ${VM}`));
    assert.ok(statSync(path.join(vm, "accordagents.autostart")).isFile());
    // A machine starts only while root's mark of the network rule is fresh,
    // whether or not the rule's file is there; only a marked test copy goes without.
    rmSync(path.join(vm, "ha.pid"));
    const refused = run("start", VM, "600");
    assert.equal(refused.status, 64);
    assert.match(refused.stderr, /network rule/);
    writeFileSync(path.join(root, "network.ok"), "");
    assert.equal(run("start", VM, "600").status, 0);
    assert.ok(readFileSync(path.join(root, "limactl.calls"), "utf8").includes(`start --tty=false --timeout=600s ${VM}`));
    rmSync(path.join(root, "network.ok"));
    writeFileSync(path.join(root, "qa-copy"), "");
    assert.equal(run("start", VM, "600").status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the background service starts a machine under the sandbox profile, where nohup cannot detach; never where the profile leaves this Mac open", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hosted-daemon-start-"));
  try {
    const vm = path.join(root, "VMs", "lima", VM);
    const tools = path.join(root, "tools");
    const calls = path.join(root, "limactl.calls");
    mkdirSync(path.join(root, "bin"), { recursive: true });
    mkdirSync(path.join(root, "lima", "2.3.1", "bin"), { recursive: true });
    mkdirSync(tools);
    mkdirSync(vm, { recursive: true });
    symlinkSync("2.3.1", path.join(root, "lima", "current"));
    writeFileSync(path.join(vm, "lima.yaml"), "vmType: vz\n");
    writeFileSync(path.join(root, "qa-copy"), "");
    // Lima: a new machine has no ssh port yet; its start tries this Mac,
    // says its agent runs, then stays a while.
    writeFileSync(path.join(root, "lima", "2.3.1", "bin", "limactl"), `#!/bin/sh
echo "$@" >> ${JSON.stringify(calls)}
[ "$1" = list ] && echo 0
[ "$1" = start ] && { /usr/bin/nc -v -z -G 1 127.0.0.1 9 >> ${JSON.stringify(calls)} 2>&1; echo $$ > ${JSON.stringify(path.join(vm, "ha.pid"))}; exec sleep 3; }
exit 0
`);
    chmodSync(path.join(root, "lima", "2.3.1", "bin", "limactl"), 0o755);
    // macOS's nohup in a launchd daemon, which has no console.
    writeFileSync(path.join(tools, "nohup"), "#!/bin/sh\necho \"nohup: can't detach from console: Inappropriate ioctl for device\" >&2\nexit 127\n");
    chmodSync(path.join(tools, "nohup"), 0o755);
    const command = path.join(root, "bin", "accordagents-vms");
    const start = () => spawnSync("bash", [command, "start", VM, "600", "running"], {
      encoding: "utf8", env: { ...process.env, PATH: `${tools}:${process.env.PATH}` }, timeout: 60_000
    });
    writeFileSync(command, hostedCommandScript());
    const started = start();
    assert.equal(started.status, 0, started.stderr);
    assert.match(readFileSync(calls, "utf8"), /edit --tty=false --set \.ssh\.localPort = \d+ /);
    assert.match(readFileSync(calls, "utf8"), /127\.0\.0\.1 port 9 \(tcp\) failed: Operation not permitted/);
    // A profile that no longer closes this Mac (macOS stopped keeping it): no start.
    rmSync(path.join(vm, "ha.pid"));
    writeFileSync(command, hostedCommandScript().replace(HOSTED_SANDBOX_PROFILE, "(version 1)\n(allow default)"));
    const refused = start();
    assert.equal(refused.status, 64);
    assert.match(refused.stderr, /sandbox/);
    assert.equal(readFileSync(calls, "utf8").split("\n").filter((line) => line.startsWith("start ")).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the service starts a machine whose lock was taken in another boot of the Mac (power lost mid-resize), never one a change holds now", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "hosted-stale-lock-"));
  try {
    const calls = path.join(root, "limactl.calls");
    mkdirSync(path.join(root, "bin"), { recursive: true });
    mkdirSync(path.join(root, "lima", "2.3.1", "bin"), { recursive: true });
    symlinkSync("2.3.1", path.join(root, "lima", "current"));
    writeFileSync(path.join(root, "qa-copy"), "");
    writeFileSync(path.join(root, "lima", "2.3.1", "bin", "limactl"), `#!/bin/sh
echo "$@" >> ${JSON.stringify(calls)}
[ "$1" = list ] && echo 0
[ "$1" = start ] && { echo $$ > "$LIMA_HOME/$4/ha.pid"; exec sleep 3; }
exit 0
`, { mode: 0o755 });
    // Both locks were touched just now; only the boot they were taken in differs.
    const tools = path.join(root, "tools");
    mkdirSync(tools);
    writeFileSync(path.join(tools, "sysctl"), `#!/bin/sh\n[ "$2" = kern.bootsessionuuid ] && { echo this-boot; exit 0; }\nexec /usr/sbin/sysctl "$@"\n`, { mode: 0o755 });
    // Its name comes first, so the round looked at it before the start.
    const held = "aa-00heldnow1";
    for (const [id, boot] of [[VM, "another-boot"], [held, "this-boot"]] as const) {
      mkdirSync(path.join(root, "VMs", "lima", id, "accordagents.lock"), { recursive: true });
      writeFileSync(path.join(root, "VMs", "lima", id, "accordagents.lock", "boot"), `${boot}\n`);
      writeFileSync(path.join(root, "VMs", "lima", id, "lima.yaml"), "vmType: vz\n");
      writeFileSync(path.join(root, "VMs", "lima", id, "accordagents.autostart"), "");
    }
    writeFileSync(path.join(root, "bin", "accordagents-vms"), hostedCommandScript(), { mode: 0o755 });
    const serve = spawn("bash", [path.join(root, "bin", "accordagents-vms"), "serve"], {
      stdio: "ignore", detached: true, env: { ...process.env, PATH: `${tools}:${process.env.PATH}` }
    });
    const starts = () => { try { return readFileSync(calls, "utf8").split("\n").filter((line) => line.startsWith("start ")); } catch { return []; } };
    try {
      for (let waited = 0; starts().length === 0 && waited < 15_000; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
    } finally {
      process.kill(-serve.pid!, "SIGKILL");
    }
    assert.deepEqual(starts().map((line) => line.split(" ").pop()), [VM]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("changes that find one lock left behind take it one at a time, never two at once", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "hosted-lock-race-"));
  try {
    const calls = path.join(root, "limactl.calls");
    mkdirSync(path.join(root, "bin"), { recursive: true });
    mkdirSync(path.join(root, "lima", "2.3.1", "bin"), { recursive: true });
    symlinkSync("2.3.1", path.join(root, "lima", "current"));
    // Each change notes whether another was inside at the same time.
    writeFileSync(path.join(root, "lima", "2.3.1", "bin", "limactl"), `#!/bin/sh
mkdir ${JSON.stringify(path.join(root, "inside"))} 2>/dev/null || echo together >> ${JSON.stringify(calls)}
echo "$@" >> ${JSON.stringify(calls)}
sleep 0.2
rmdir ${JSON.stringify(path.join(root, "inside"))} 2>/dev/null
exit 0
`, { mode: 0o755 });
    const lock = path.join(root, "VMs", "lima", VM, "accordagents.lock");
    mkdirSync(lock, { recursive: true });
    utimesSync(lock, new Date("2001-01-01"), new Date("2001-01-01"));
    writeFileSync(path.join(root, "bin", "accordagents-vms"), hostedCommandScript(), { mode: 0o755 });
    const statuses = await Promise.all(Array.from({ length: 8 }, () => new Promise<number | null>((resolve) => {
      spawn("bash", [path.join(root, "bin", "accordagents-vms"), "resize", VM, "4", "2", "20"], { stdio: "ignore" }).on("exit", resolve);
    })));
    assert.deepEqual(statuses, Array(8).fill(0));
    const lines = readFileSync(calls, "utf8").trim().split("\n");
    assert.equal(lines.filter((line) => line === "together").length, 0, lines.join("\n"));
    assert.equal(lines.filter((line) => line.startsWith("edit ")).length, 8);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the service ends a running machine that said nothing for 20 minutes, never one waiting for its owner or its server", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hosted-watch-"));
  try {
    const vm = path.join(root, "VMs", "lima", VM);
    mkdirSync(path.join(root, "bin"), { recursive: true });
    mkdirSync(path.join(root, "lima", "2.3.1", "bin"), { recursive: true });
    symlinkSync("2.3.1", path.join(root, "lima", "current"));
    writeFileSync(path.join(root, "lima", "2.3.1", "bin", "limactl"), `#!/bin/sh\necho "$@" >> ${JSON.stringify(path.join(root, "limactl.calls"))}\n`);
    chmodSync(path.join(root, "lima", "2.3.1", "bin", "limactl"), 0o755);
    mkdirSync(vm, { recursive: true });
    writeFileSync(path.join(vm, "lima.yaml"), "vmType: vz\n");
    // Its process runs (this test's own).
    writeFileSync(path.join(vm, "ha.pid"), String(process.pid));
    writeFileSync(path.join(root, "bin", "accordagents-vms"), hostedCommandScript());
    const watch = () => {
      const run = spawnSync("bash", [path.join(root, "bin", "accordagents-vms"), "watch", VM], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
    };
    const stops = () => { try { return readFileSync(path.join(root, "limactl.calls"), "utf8").trim().split("\n").filter(Boolean); } catch { return []; } };
    const screen = (text: string) => writeFileSync(path.join(vm, "serialv.log"), text);
    // Waiting for its owner's yes: silent for as long as that takes.
    screen("\naccordagents-step unlock\n\naccordagents-state waiting-start\n");
    for (let round = 0; round < HOSTED_HUNG_ROUNDS + 5; round += 1) watch();
    assert.deepEqual(stops(), []);
    // Started (a trial kernel, say), then nothing: hung.
    screen("\naccordagents-step unlock\n\naccordagents-state unlocked\n");
    for (let round = 0; round < HOSTED_HUNG_ROUNDS; round += 1) watch();
    // A line in time starts the count again.
    screen("\naccordagents-step unlock\n\naccordagents-state unlocked\n\naccordagents-usage memory=1 disk=1\n");
    for (let round = 0; round < HOSTED_HUNG_ROUNDS; round += 1) watch();
    assert.deepEqual(stops(), []);
    watch();
    assert.deepEqual(stops(), [`stop --force ${VM}`]);
    // One whose virtual machine ended in an error while Lima's agent stayed
    // is ended at the next look, even while it waits for its owner.
    screen("\naccordagents-step unlock\n\naccordagents-state waiting-start\n");
    writeFileSync(path.join(vm, "ha.stderr.log"), `{"msg":"[VZ] - vm state change: \`VirtualMachineStateRunning\`"}\n`);
    watch();
    assert.equal(stops().length, 1);
    writeFileSync(path.join(vm, "ha.stderr.log"), `{"msg":"[VZ] - vm state change: \`VirtualMachineStateError\`"}\n`, { flag: "a" });
    watch();
    assert.deepEqual(stops(), [`stop --force ${VM}`, `stop --force ${VM}`]);
    // A change that holds it now keeps it; a lock its holder left behind does not.
    const lock = path.join(vm, "accordagents.lock");
    mkdirSync(lock);
    watch();
    assert.equal(stops().length, 2, "a change holds it");
    utimesSync(lock, new Date("2001-01-01"), new Date("2001-01-01"));
    watch();
    assert.equal(stops().length, 3, "the lock its holder left behind is taken");
    assert.equal(statSync(lock, { throwIfNoEntry: false }), undefined);
    // Hung while a change holds it: its count is kept, and it is ended at the first look once free.
    writeFileSync(path.join(vm, "ha.stderr.log"), "");
    screen("\naccordagents-step unlock\n\naccordagents-state unlocked\n\naccordagents-usage memory=2 disk=2\n");
    mkdirSync(lock);
    for (let round = 0; round <= HOSTED_HUNG_ROUNDS + 2; round += 1) watch();
    assert.equal(stops().length, 3, "a change holds it");
    rmSync(lock, { recursive: true });
    watch();
    assert.equal(stops().length, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a list that cannot be read keeps the machines last read, with the reason", async () => {
  let fails = false;
  const ui = stand({ running: true, status: [[lima("Running"), meta(), ...said("state ready")]], failStatus: () => fails });
  assert.deepEqual((await ui.machines.view()).vms.map((vm) => vm.state), ["running"]);
  fails = true;
  const view = await ui.machines.view();
  assert.deepEqual(view.vms.map((vm) => vm.id), [VM]);
  assert.equal(view.error, "lima is busy");
});

test("an encrypted machine's boot lines say where its start stands, and a machine being made restarts from its encrypted disk and waits for its owner's yes", async () => {
  const at = (...lines: string[]) => parseHostedStatus([lima("Running"), meta(), ...said("step unlock", ...lines)].join("\n"))[0]!;
  assert.equal(at("state waiting-server").state, "waiting-server");
  assert.equal(at("state waiting-start").state, "waiting-start");
  assert.equal(at("state running").state, "copy-running");
  assert.equal(at("state removed").state, "removed");
  assert.equal(at("state old-copy").state, "old-copy");
  assert.equal(at("state unlocked").state, "starting");
  assert.equal(at("step unlock").state, "starting", "opening its disk, it starts; it is not set up again");
  assert.equal(at("state unlocked", "state ready").state, "running");
  assert.deepEqual([at("state disk-failed Its boot partition cannot be read.").state, at("state disk-failed Its boot partition cannot be read.").detail],
    ["disk-failed", "Its boot partition cannot be read."]);
  assert.equal(at("state constructor").state, "starting", "a word of its own is no state");

  // Its restart from the encrypted disk stops it under Apple's virtualization: it is started again, not waited for.
  const ui = stand({ status: [
    [lima("Running"), meta(), ...said("step program", "step encrypt")],
    [lima("Running"), meta(), ...said("step program", "step encrypt", "step connect")],
    [lima("Stopped"), meta()],
    [lima("Running"), meta(), ...said("step unlock", "state waiting-start")]
  ], claims: ["accepted"] });
  await ui.machines.create(NEW);
  const final = await ui.done;
  assert.equal(final.phase, "done");
  assert.match(final.message, /starts once its start is confirmed/);
  assert.deepEqual(ui.commands().filter((command) => command[0] === "start").map((command) => command.slice(2)), [["1800"], ["600", "running"]]);
  assert.ok(!ui.commands().some((command) => command[0] === "delete"));

  // Accepted after a while of waiting, it is not taken for a machine its owner never accepted,
  // however long its restart takes after that.
  const connecting = [lima("Running"), meta(), ...said("step program", "step encrypt", "step connect")];
  const slow = stand({ status: [
    connecting, ...Array.from({ length: 100 }, () => connecting),
    [lima("Running"), meta(), ...said("step unlock", "state waiting-start")]
  ], claims: ["pending", "accepted"] });
  await slow.machines.create(NEW);
  assert.match((await slow.done).message, /starts once its start is confirmed/);
});

test("preparing the Mac runs as root only a copy of the script it wrote, from a folder its account cannot change", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "hosted-root-"));
  const text = "#!/bin/bash\necho \"$1 $2\"\n";
  writeFileSync(path.join(dir, "prepare.sh"), text);
  writeFileSync(path.join(dir, "lima.tar.gz"), "x");
  const run = (sha: string) => spawnSync("/bin/bash", ["-c", rootRunner(sha), "accordagents", path.join(dir, "prepare.sh"), "lena", path.join(dir, "lima.tar.gz")], { encoding: "utf8" });
  const good = run(createHash("sha256").update(text).digest("hex"));
  assert.equal(good.status, 0);
  assert.match(good.stdout, /^lena \/private\/var\/tmp\/accordagents-prepare\.\w+\/lima\.tar\.gz$/m, "the archive is the copy");
  const swapped = run("0".repeat(64));
  assert.equal(swapped.status, 1);
  assert.match(swapped.stderr, /changed before it ran/);
  rmSync(dir, { recursive: true, force: true });
});
