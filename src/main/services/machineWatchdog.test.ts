import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MACHINE_DISK_KEY_FILE, MACHINE_DISK_STATE_DIR } from "./machineDiskScripts";
import { machineWatchdogConfig, machineWatchdogScript } from "./machineWatchdog";

// The watchdog runs as root on the machine (agreement «единый механизм
// обслуживания машин через сервер», 2.6-2.7, the stage-5 checks of 2.12).
// Here it runs as it is, in a folder, with the commands of a Linux host it
// calls replaced by small scripts that note what they were asked.

const SERVICE = "accordagents-machine";
const A = "1.0.0-aaaaaaaaaaaa";
const C = "1.1.0-cccccccccccc";
const T0 = 1_800_000_000;

const STUBS: Record<string, string> = {
  runuser: `[ -n "\${ACCORDAGENTS_USER_DATA_DIR+x}" ] && echo "runuser saw ACCORDAGENTS_USER_DATA_DIR" >> "$WD_CALLS"
[ "$1" = "-u" ] && shift 2; [ "$1" = "--" ] && shift; exec "$@"`,
  sudo: `echo "User tester may run the following commands on host:"
if [ -f "$WD_ROOT/user-restricted" ]; then echo "    (ALL : ALL) ALL"; else echo "    (ALL) NOPASSWD: ALL"; fi`,
  flock: "exit 0",
  systemctl: `echo "systemctl $*" >> "$WD_CALLS"; [ "$1" = reboot ] && [ -f "$WD_ROOT/reboot-fails" ] && exit 1; exit 0`,
  journalctl: `echo "the program's last lines"`,
  // The server's health as it answers without a signature (HubHealth).
  curl: `echo "curl $*" >> "$WD_CALLS"; case "$*" in *" https://server.example:8443/v1/health") [ -f "$WD_ROOT/server-up" ] ;; *) exit 22 ;; esac`,
  getent: `echo "tester:x:501:20::$WD_ROOT/home:/bin/bash"`,
  timeout: `shift; exec "$@"`,
  "apt-get": `echo "apt-get $*" >> "$WD_CALLS"; rm -f "$WD_ROOT/node-broken"`,
  npm: `echo "npm $* in $PWD" >> "$WD_CALLS"; mkdir -p node_modules`,
  df: `if [ -n "\${WD_DF_AVAIL_KB:-}" ]; then echo "Filesystem 1024-blocks Used Available Capacity Mounted"; echo "/dev/x 100 0 $WD_DF_AVAIL_KB 1% /"; else exec /bin/df "$@"; fi`,
  // macOS has neither sha256sum nor mv -T (-h is its "do not follow the link").
  ...(process.platform === "darwin" ? {
    sha256sum: `exec shasum -a 256 "$@"`,
    mv: `args=(); for a in "$@"; do case "$a" in -*T*) a="\${a//T/h}" ;; esac; args+=("$a"); done; exec /bin/mv "\${args[@]}"`
  } : {})
};

/** The program as the watchdog runs it: its two helper actions only. */
const NODE_STUB = `[ -f "$WD_ROOT/node-broken" ] && exit 127
case "$*" in
  *--host-reboot*) echo "node --host-reboot" >> "$WD_CALLS"; exit "$(cat "$WD_ROOT/host-reboot-code" 2>/dev/null || echo 0)" ;;
  *--fetch-release*) echo "node --fetch-release" >> "$WD_CALLS"; [ -f "$WD_ROOT/fetch-from" ] || exit 1; cp "$(cat "$WD_ROOT/fetch-from")" "$(cat "$WD_ROOT/fetch-to")" ;;
esac
exit 0`;

function helperScript(version: number): string {
  return `#!/bin/bash\n# accordagents-helper-version: ${version}\necho "helper v${version} $*" >> "$WD_CALLS"\n`;
}

interface Stand {
  root: string;
  install: string;
  program: string;
  releases: string;
  userData: string;
  state: string;
  helper: string;
  proc: string;
  run(args: string[], options?: { now?: number; env?: Record<string, string> }): { status: number | null; stderr: string };
  calls(): string[];
  clearCalls(): void;
  current(): string;
  flag(name: string, value?: string): void;
  unflag(name: string): void;
}

function stand(t: { after(fn: () => void): void }, options: { encrypted?: boolean } = {}): Stand {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wd-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const install = path.join(root, "env", "app");
  const program = path.join(install, "program");
  const releases = path.join(install, "releases");
  const userData = path.join(root, "env", "data");
  const config = path.join(root, "conf");
  const bin = path.join(root, "bin");
  const proc = path.join(root, "proc");
  const helper = path.join(root, "helper");
  const node = path.join(root, "node-stub");
  for (const dir of [program, releases, userData, config, bin, proc, path.join(root, "home")]) fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  fs.writeFileSync(node, `#!/bin/bash\n${NODE_STUB}\n`, { mode: 0o755 });
  fs.writeFileSync(helper, helperScript(1), { mode: 0o755 });
  fs.writeFileSync(path.join(root, "watchdog.sh"), machineWatchdogScript(), { mode: 0o755 });
  fs.writeFileSync(path.join(config, `${SERVICE}.env`), machineWatchdogConfig({
    service: SERVICE, user: "tester", installRoot: install, userDataDir: userData,
    enrollmentPath: path.join(userData, "enrollment.json"), nodePath: node, encrypted: options.encrypted === true
  }));
  fs.writeFileSync(path.join(program, "server"), "https://server.example:8443\n");
  const callsFile = path.join(root, "calls.log");
  const stand: Stand = {
    root, install, program, releases, userData, state: path.join(root, "state"), helper, proc,
    run(args, runOptions = {}) {
      const result = spawnSync("/bin/bash", [path.join(root, "watchdog.sh"), ...args], {
        encoding: "utf8",
        env: {
          PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: path.join(root, "home"),
          ACCORDAGENTS_WATCHDOG_CONFIG_DIR: config, ACCORDAGENTS_WATCHDOG_STATE: path.join(root, "state"), ACCORDAGENTS_WATCHDOG_RUN: path.join(root, "run"),
          ACCORDAGENTS_HELPER_PATH: helper, ACCORDAGENTS_WATCHDOG_PATH: path.join(root, "installed-watchdog"),
          ACCORDAGENTS_WATCHDOG_PROC: proc, ACCORDAGENTS_WATCHDOG_NOW: String(runOptions.now ?? T0),
          WD_ROOT: root, WD_CALLS: callsFile, ...runOptions.env
        }
      });
      return { status: result.status, stderr: result.stderr };
    },
    calls: () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").split("\n").filter(Boolean) : []),
    clearCalls: () => fs.rmSync(callsFile, { force: true }),
    current: () => path.basename(fs.readlinkSync(path.join(install, "current"))),
    flag: (name, value = "") => fs.writeFileSync(path.join(root, name), value),
    unflag: (name) => fs.rmSync(path.join(root, name), { force: true })
  };
  return stand;
}

const RELEASE_FILES = ["accordagents-machine.cjs", "nativeProcessSupervisor.cjs", "package.json", "root-helper.sh"];

/** A release as the program stages it: its files, its packages and its sums. */
function release(s: Stand, name: string, options: { helperVersion?: number; sums?: boolean } = {}): string {
  const dir = path.join(s.releases, name);
  fs.mkdirSync(path.join(dir, "node_modules"), { recursive: true });
  fs.writeFileSync(path.join(dir, "accordagents-machine.cjs"), `// the program of ${name}\n`);
  fs.writeFileSync(path.join(dir, "nativeProcessSupervisor.cjs"), "// supervisor\n");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: name.split("-")[0] }));
  fs.writeFileSync(path.join(dir, "root-helper.sh"), helperScript(options.helperVersion ?? 1), { mode: 0o755 });
  if (options.sums !== false) {
    const lines = RELEASE_FILES.map((file) => `${createHash("sha256").update(fs.readFileSync(path.join(dir, file))).digest("hex")}  ${file}`);
    fs.mkdirSync(path.join(s.program, "sums"), { recursive: true });
    fs.writeFileSync(path.join(s.program, "sums", `${name}.sha256`), `${lines.join("\n")}\n`);
  }
  return dir;
}

/** The release's archive, as the program keeps it; its blob hash. */
function archive(s: Stand, name: string, into = path.join(s.program, "archives")): string {
  fs.mkdirSync(into, { recursive: true });
  const file = path.join(s.root, `${name}.tar.gz`);
  execFileSync("tar", ["-czf", file, "-C", path.join(s.releases, name), ...RELEASE_FILES]);
  const hex = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  fs.renameSync(file, path.join(into, `${hex}.tar.gz`));
  return `sha256:${hex}`;
}

/** A releases A that runs and is confirmed, with the program's state. */
function confirmedA(s: Stand): void {
  release(s, A);
  const blobHash = archive(s, A);
  fs.symlinkSync(path.join(s.releases, A), path.join(s.install, "current"));
  fs.writeFileSync(path.join(s.install, "install-state.json"), JSON.stringify({
    version: "1.0.0", digest: "digest-a", release: A, installedAt: "2026-12-01T00:00:00.000Z", confirmedAt: "2026-12-01T00:02:00.000Z",
    archive: { type: "device.event.blob", blobHash, byteLength: 1, fragments: 1 }
  }));
  fs.writeFileSync(path.join(s.userData, "settings.json"), JSON.stringify({ format: 1 }));
  fs.mkdirSync(path.join(s.userData, "scripts", "nightly"), { recursive: true });
  fs.writeFileSync(path.join(s.userData, "scripts", "nightly", "last-run.json"), "{\"at\":1}");
  fs.writeFileSync(path.join(s.userData, "enrollment.json"), "{\"hubUrl\":\"https://server.example:8443\"}");
}

/** Rows written by a program that was then killed: committed, still in its WAL. */
function writeAndKill(db: string, rows: string[]): void {
  const code = `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(${JSON.stringify(db)});
db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE IF NOT EXISTS t(v TEXT)");
for (const row of ${JSON.stringify(rows)}) db.prepare("INSERT INTO t VALUES (?)").run(row);
process.kill(process.pid, "SIGKILL");`;
  spawnSync(process.execPath, ["-e", code]);
  assert.ok(fs.statSync(`${db}-wal`).size > 0, "the rows are still in the WAL");
}

function rows(db: string): string[] {
  return execFileSync("sqlite3", [db, "SELECT v FROM t ORDER BY rowid"], { encoding: "utf8" }).split("\n").filter(Boolean);
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
}

function requestSwitch(s: Stand): void {
  fs.writeFileSync(path.join(s.program, "update.json"), JSON.stringify({
    release: C, version: "1.1.0", digest: "digest-c", blobHash: "sha256:cc", requestedAt: "2026-12-19T00:00:00.000Z"
  }));
}

/** A on the machine, C staged and switched to on trial at T0. */
function onTrial(t: { after(fn: () => void): void }, options: { encrypted?: boolean } = {}): Stand {
  const s = stand(t, options);
  confirmedA(s);
  writeAndKill(path.join(s.userData, "accordagents.sqlite3"), ["a-1", "a-2 committed, only in the WAL"]);
  release(s, C, { helperVersion: 2 });
  requestSwitch(s);
  const result = s.run(["start", SERVICE]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(s.current(), C, result.stderr);
  return s;
}

/** What release C does on trial before it fails: it changes the state. */
function trialWrites(s: Stand): void {
  fs.writeFileSync(path.join(s.userData, "settings.json"), JSON.stringify({ format: 2 }));
  fs.writeFileSync(path.join(s.userData, "plugin-mirror.json"), "{}");
  fs.writeFileSync(path.join(s.userData, "scripts", "nightly", "last-run.json"), "{\"at\":2}");
  writeAndKill(path.join(s.userData, "accordagents.sqlite3"), ["c-1 written by the failed release"]);
}

/** The server answered since `since`. */
function serverUpSince(s: Stand, since: number): void {
  s.flag("server-up");
  fs.mkdirSync(path.join(s.root, "run", SERVICE), { recursive: true });
  fs.writeFileSync(path.join(s.root, "run", SERVICE, "server-up-since"), `${since}\n`);
}

function assertBackOnA(s: Stand): void {
  assert.equal(s.current(), A);
  assert.ok(!fs.existsSync(path.join(s.userData, "accordagents.sqlite3-wal")), "the failed release's WAL is gone");
  assert.deepEqual(rows(path.join(s.userData, "accordagents.sqlite3")), ["a-1", "a-2 committed, only in the WAL"], "the copy, without the failed release's WAL");
  assert.deepEqual(readJson(path.join(s.userData, "settings.json")), { format: 1 }, "a changed file format is undone");
  assert.ok(!fs.existsSync(path.join(s.userData, "plugin-mirror.json")), "what was not there before is not there now");
  assert.equal(fs.readFileSync(path.join(s.userData, "scripts", "nightly", "last-run.json"), "utf8"), "{\"at\":1}");
  for (const file of ["trial.json", "snapshot", "update.json"]) assert.ok(!fs.existsSync(path.join(s.program, file)), file);
  assert.equal(fs.readFileSync(s.helper, "utf8"), helperScript(1), "the helper from before the trial");
}

test("an idle switch copies the state with its committed WAL, runs the new release on trial and installs its root helper", (t) => {
  const s = onTrial(t);
  const trial = readJson(path.join(s.program, "trial.json"));
  assert.deepEqual(
    { release: trial.release, previousRelease: trial.previousRelease, digest: trial.digest, startedAt: trial.startedAt, starts: trial.starts },
    { release: C, previousRelease: A, digest: "digest-c", startedAt: T0, starts: 1 }
  );
  assert.ok(!fs.existsSync(path.join(s.program, "update.json")));
  assert.deepEqual(rows(path.join(s.program, "snapshot", "accordagents.sqlite3")), ["a-1", "a-2 committed, only in the WAL"]);
  assert.deepEqual(readJson(path.join(s.program, "snapshot", "settings.json")), { format: 1 });
  assert.equal(fs.readFileSync(s.helper, "utf8"), helperScript(2), "the trial release's helper is installed");
});

test("a release that crashes at every start is swapped back once its server has answered a while", (t) => {
  const s = onTrial(t);
  trialWrites(s);
  serverUpSince(s, T0 - 400);
  for (const _ of [2, 3]) s.run(["start", SERVICE], { now: T0 + 30 });
  assert.equal(s.current(), C, "three starts are its due");
  const result = s.run(["start", SERVICE], { now: T0 + 40 });
  assertBackOnA(s);
  const mark = readJson(path.join(s.program, "rolled-back.json"));
  assert.equal(mark.digest, "digest-c");
  assert.equal(mark.reason, "It did not start: it failed 3 times.");
  assert.match(String(mark.log), /the program's last lines/);
  assert.match(result.stderr, /swapped .* back to /);
});

test("a release on trial is not swapped back while its server does not answer, nor just after it came back", (t) => {
  const s = onTrial(t);
  for (let i = 0; i < 5; i++) s.run(["start", SERVICE], { now: T0 + 700 });
  s.run(["tick"], { now: T0 + 700 });
  assert.equal(s.current(), C, "an unreachable server is no reason to swap back");
  assert.ok(!s.calls().some((call) => call.startsWith("systemctl stop")));
  s.flag("server-up");
  s.run(["tick"], { now: T0 + 800 });
  s.run(["start", SERVICE], { now: T0 + 900 });
  assert.equal(s.current(), C, "the server answers for less than five minutes");
  s.run(["start", SERVICE], { now: T0 + 1101 });
  assert.equal(s.current(), A);
});

test("a release that runs but never confirms is swapped back by the timer after 10 minutes", (t) => {
  const s = onTrial(t);
  trialWrites(s);
  serverUpSince(s, T0);
  s.run(["tick"], { now: T0 + 599 });
  assert.equal(s.current(), C);
  s.clearCalls();
  s.run(["tick"], { now: T0 + 601 });
  assertBackOnA(s);
  assert.equal(readJson(path.join(s.program, "rolled-back.json")).reason, "It did not confirm within 10 minutes while its server answered.");
  assert.ok(!fs.existsSync(path.join(s.program, "starts")), "the trial's starts are not the count of the release swapped back to");
  const calls = s.calls().filter((call) => call.startsWith("systemctl"));
  assert.deepEqual(calls, [`systemctl stop ${SERVICE}.service`, `systemctl --no-block start ${SERVICE}.service`]);
});

test("a confirmed release is left alone: the trial ends without a swap", (t) => {
  const s = onTrial(t);
  const state = readJson(path.join(s.install, "install-state.json"));
  fs.writeFileSync(path.join(s.install, "install-state.json"), JSON.stringify({ ...state, release: C, digest: "digest-c", confirmedAt: "2026-12-19T00:02:00.000Z" }));
  serverUpSince(s, T0 - 400);
  s.run(["tick"], { now: T0 + 700 });
  s.run(["start", SERVICE], { now: T0 + 700 });
  assert.equal(s.current(), C);
  assert.ok(!fs.existsSync(path.join(s.program, "trial.json")));
  assert.ok(!fs.existsSync(path.join(s.program, "rolled-back.json")));
  assert.ok(!s.calls().some((call) => call.startsWith("systemctl stop")), "its service is not stopped for it");
});

test("cut short at each step, the next start goes on from where it stopped", async (t) => {
  await t.test("after the switch was asked for: the switch is made", (tt) => {
    const s = stand(tt);
    confirmedA(s);
    release(s, C);
    requestSwitch(s);
    fs.mkdirSync(path.join(s.program, "snapshot.partial"), { recursive: true });
    fs.writeFileSync(path.join(s.program, "snapshot.partial", "half"), "");
    s.run(["start", SERVICE]);
    assert.equal(s.current(), C);
    assert.ok(!fs.existsSync(path.join(s.program, "snapshot", "half")), "a copy cut short is not taken for the state");
  });
  await t.test("after the trial was written, before the link moved: the link moves", (tt) => {
    const s = stand(tt);
    confirmedA(s);
    release(s, C);
    fs.writeFileSync(path.join(s.program, "trial.json"), JSON.stringify({ release: C, digest: "digest-c", previousRelease: A, startedAt: T0, starts: 0 }));
    s.run(["start", SERVICE]);
    assert.equal(s.current(), C);
  });
  await t.test("after the swap back was written down, before it was made: it is made", (tt) => {
    const s = onTrial(tt);
    trialWrites(s);
    fs.writeFileSync(path.join(s.program, "rolled-back.json"), JSON.stringify({ release: C, digest: "digest-c", startedAt: T0, at: T0 + 50, reason: "It did not start." }));
    s.run(["start", SERVICE], { now: T0 + 60 });
    assertBackOnA(s);
    assert.equal(fs.readFileSync(path.join(s.program, "starts"), "utf8"), "1\n", "this start of the release swapped back to counts");
  });
  await t.test("a swap back written down for an earlier trial of the same release does not undo this one", (tt) => {
    const s = onTrial(tt);
    fs.writeFileSync(path.join(s.program, "rolled-back.json"), JSON.stringify({ release: C, digest: "digest-c", startedAt: T0 - 9000, at: T0 - 8000, reason: "old" }));
    s.run(["start", SERVICE], { now: T0 + 60 });
    assert.equal(s.current(), C);
  });
});

test("without room for the copy of its state the machine does not switch, and says why", (t) => {
  const s = stand(t);
  confirmedA(s);
  release(s, C);
  requestSwitch(s);
  s.run(["start", SERVICE], { env: { WD_DF_AVAIL_KB: "1000" } });
  assert.equal(s.current(), A);
  assert.ok(!fs.existsSync(path.join(s.program, "trial.json")));
  assert.ok(!fs.existsSync(path.join(s.program, "update.json")));
  const failed = readJson(path.join(s.program, "switch-failed.json"));
  assert.equal(failed.digest, "digest-c");
  assert.equal(failed.reason, "There is not enough free disk space to copy the machine's state first.");
});

test("a release whose files changed after it was checked is not switched to", (t) => {
  const s = stand(t);
  confirmedA(s);
  release(s, C);
  fs.appendFileSync(path.join(s.releases, C, "accordagents-machine.cjs"), "// changed\n");
  requestSwitch(s);
  s.run(["start", SERVICE]);
  assert.equal(s.current(), A);
  assert.equal(readJson(path.join(s.program, "switch-failed.json")).reason, "The release it downloaded is not whole.");
});

test("a process of the program still running holds the switch and the swap back", (t) => {
  const s = stand(t);
  confirmedA(s);
  release(s, C);
  requestSwitch(s);
  fs.mkdirSync(path.join(s.proc, "4242"));
  fs.writeFileSync(path.join(s.proc, "4242", "cmdline"), "bash\0-c\0work\0");
  fs.writeFileSync(path.join(s.proc, "4242", "environ"), `HOME=/home/tester\0ACCORDAGENTS_USER_DATA_DIR=${s.userData}\0`);
  s.run(["start", SERVICE]);
  assert.equal(s.current(), A);
  assert.ok(fs.existsSync(path.join(s.program, "update.json")), "asked again at the next start");
  fs.rmSync(path.join(s.proc, "4242"), { recursive: true });
  // A process that ended while it was read (its files gone) says nothing:
  // the service's log, which a swap back reports, is the program's own
  // (Lima QA, 2026-12-19: "line 99: /proc/951/environ: No such process").
  fs.mkdirSync(path.join(s.proc, "4545"));
  const started = s.run(["start", SERVICE]);
  assert.equal(started.stderr.includes("4545"), false, started.stderr);
  assert.equal(s.current(), C);

  fs.mkdirSync(path.join(s.proc, "4343"));
  fs.writeFileSync(path.join(s.proc, "4343", "cmdline"), `node\0${s.install}/current/accordagents-machine.cjs\0`);
  fs.writeFileSync(path.join(s.proc, "4343", "environ"), "");
  serverUpSince(s, T0 - 400);
  s.run(["tick"], { now: T0 + 700 });
  assert.equal(s.current(), C, "not swapped under a process of its own");
  assert.ok(!fs.existsSync(path.join(s.program, "rolled-back.json")));
  fs.rmSync(path.join(s.proc, "4343"), { recursive: true });
  s.run(["tick"], { now: T0 + 760 });
  assert.equal(s.current(), A);
});

test("a confirmed release that keeps failing is repaired: Node, then the release from its archive, never the one swapped back", (t) => {
  const s = onTrial(t);
  trialWrites(s);
  serverUpSince(s, T0 - 400);
  s.run(["tick"], { now: T0 + 700 });
  assert.equal(s.current(), A);
  // A no longer starts either: its program was damaged, and so is Node.
  fs.writeFileSync(path.join(s.releases, A, "accordagents-machine.cjs"), "garbage");
  s.flag("node-broken");
  fs.writeFileSync(path.join(s.program, "starts"), "3\n");
  s.clearCalls();
  const result = s.run(["tick"], { now: T0 + 800 });
  assert.match(result.stderr, /repaired/, result.stderr);
  const calls = s.calls();
  assert.ok(calls.some((call) => call.startsWith("apt-get install -y -qq --reinstall nodejs")), calls.join("\n"));
  assert.ok(calls.some((call) => call.startsWith("npm ci") && call.endsWith(path.join(s.releases, A))), calls.join("\n"));
  assert.equal(fs.readFileSync(path.join(s.releases, A, "accordagents-machine.cjs"), "utf8"), `// the program of ${A}\n`);
  assert.equal(s.current(), A, "the confirmed release, not the one that was swapped back");
  assert.ok(!fs.existsSync(path.join(s.program, "starts")));
  assert.ok(calls.includes(`systemctl --no-block restart ${SERVICE}.service`));
  assert.ok(fs.existsSync(path.join(s.program, "rolled-back.json")), "the release swapped back stays marked");
});

test("a confirmed release with no archive on the machine is fetched from its server to be repaired", (t) => {
  const s = stand(t);
  confirmedA(s);
  const archives = path.join(s.program, "archives");
  const [name] = fs.readdirSync(archives);
  fs.renameSync(path.join(archives, name), path.join(s.root, "from-server.tar.gz"));
  s.flag("fetch-from", path.join(s.root, "from-server.tar.gz"));
  s.flag("fetch-to", path.join(archives, name));
  fs.rmSync(path.join(s.releases, A, "node_modules"), { recursive: true });
  fs.writeFileSync(path.join(s.releases, A, "accordagents-machine.cjs"), "garbage");
  fs.writeFileSync(path.join(s.program, "starts"), "3\n");
  const result = s.run(["tick"], { now: T0 });
  assert.ok(s.calls().includes("node --fetch-release"), result.stderr);
  assert.equal(fs.readFileSync(path.join(s.releases, A, "accordagents-machine.cjs"), "utf8"), `// the program of ${A}\n`, result.stderr);
});

test("after a repair that did not help the machine restarts: under the host's lock, at most once in 6 hours", (t) => {
  const s = stand(t);
  confirmedA(s);
  fs.mkdirSync(path.join(s.state, SERVICE), { recursive: true });
  fs.writeFileSync(path.join(s.state, SERVICE, "repaired-at"), `${T0 - 60}\n`);
  fs.writeFileSync(path.join(s.program, "starts"), "3\n");

  s.flag("host-reboot-code", "3");
  let result = s.run(["tick"], { now: T0 });
  assert.match(result.stderr, /another environment on it is busy/);
  assert.ok(!s.calls().some((call) => call.startsWith("helper")), "deferred while another environment is busy");
  s.flag("host-reboot-code", "1");
  result = s.run(["tick"], { now: T0 });
  assert.match(result.stderr, /whether it is busy cannot be told/);
  assert.ok(!s.calls().some((call) => call.startsWith("helper")), "deferred while that cannot be told");

  s.flag("host-reboot-code", "0");
  s.run(["tick"], { now: T0 });
  assert.ok(s.calls().includes("helper v1 reboot"));
  s.clearCalls();
  // The next hour's repair did not help either.
  fs.writeFileSync(path.join(s.state, SERVICE, "repaired-at"), `${T0 + 3 * 3600 - 60}\n`);
  result = s.run(["tick"], { now: T0 + 3 * 3600 });
  assert.match(result.stderr, /not restarting the machine again so soon/);
  assert.deepEqual(s.calls().filter((call) => call.startsWith("helper") || call.includes("reboot")), []);
});

test("an encrypted VM restarts only while its server answers: it unlocks its disk through it", (t) => {
  const s = stand(t, { encrypted: true });
  confirmedA(s);
  fs.mkdirSync(path.join(s.state, SERVICE), { recursive: true });
  fs.writeFileSync(path.join(s.state, SERVICE, "repaired-at"), `${T0 - 60}\n`);
  fs.writeFileSync(path.join(s.program, "starts"), "3\n");
  const result = s.run(["tick"], { now: T0 });
  assert.match(result.stderr, /its server does not answer/);
  assert.ok(!s.calls().some((call) => call.startsWith("helper") || call === "node --host-reboot"));
  serverUpSince(s, T0 - 400);
  s.run(["tick"], { now: T0 });
  assert.ok(s.calls().includes("helper v1 reboot"));
});

test("a swap back leaves the disk's pass alone (encrypted VM)", (t) => {
  const s = onTrial(t, { encrypted: true });
  const identity = path.join(s.userData, "machine-identity.json");
  fs.writeFileSync(identity, "{\"key\":\"after the trial began\"}");
  trialWrites(s);
  serverUpSince(s, T0 - 400);
  s.run(["tick"], { now: T0 + 700 });
  assertBackOnA(s);
  assert.equal(fs.readFileSync(identity, "utf8"), "{\"key\":\"after the trial began\"}", "only the program's own state is copied back");
  const script = machineWatchdogScript();
  for (const place of [MACHINE_DISK_STATE_DIR, `${path.dirname(MACHINE_DISK_KEY_FILE)}/`, MACHINE_DISK_KEY_FILE, "/boot", "cryptsetup"]) {
    assert.ok(!script.includes(place), `the watchdog never touches ${place}`);
  }
});

test("the watchdog updates itself from a confirmed release, never while a release is on trial", (t) => {
  const s = onTrial(t);
  fs.writeFileSync(path.join(s.releases, A, "watchdog.sh"), "#!/bin/bash\n# accordagents-watchdog-version: 2\n");
  s.run(["tick"], { now: T0 + 10 });
  assert.ok(!fs.existsSync(path.join(s.root, "installed-watchdog")), "not during a trial");
  const state = readJson(path.join(s.install, "install-state.json"));
  fs.writeFileSync(path.join(s.install, "install-state.json"), JSON.stringify({ ...state, release: C, confirmedAt: "2026-12-19T00:02:00.000Z" }));
  s.run(["start", SERVICE], { now: T0 + 130 });
  fs.writeFileSync(path.join(s.releases, C, "watchdog.sh"), "#!/bin/bash\n# accordagents-watchdog-version: 1\n");
  s.run(["tick"], { now: T0 + 140 });
  assert.ok(!fs.existsSync(path.join(s.root, "installed-watchdog")), "not the same or an older one");
  fs.writeFileSync(path.join(s.releases, C, "watchdog.sh"), "#!/bin/bash\n# accordagents-watchdog-version: 2\n");
  s.run(["tick"], { now: T0 + 150 });
  assert.equal(fs.readFileSync(path.join(s.root, "installed-watchdog"), "utf8"), "#!/bin/bash\n# accordagents-watchdog-version: 2\n");
});

test("started with its service's environment, the watchdog does not take itself for the program", (t) => {
  const s = stand(t);
  confirmedA(s);
  release(s, C);
  requestSwitch(s);
  const linux = fs.existsSync("/proc/self/environ");
  const result = s.run(["start", SERVICE], { env: { ACCORDAGENTS_USER_DATA_DIR: s.userData, ...(linux ? { ACCORDAGENTS_WATCHDOG_PROC: "/proc" } : {}) } });
  assert.equal(s.current(), C, result.stderr);
  assert.ok(!s.calls().includes("runuser saw ACCORDAGENTS_USER_DATA_DIR"), "nothing it starts has the service's data folder in its environment");
});

test("where the program's user cannot run commands as root, the root helper and the watchdog stay as set up", (t) => {
  const s = stand(t);
  s.flag("user-restricted");
  confirmedA(s);
  release(s, C, { helperVersion: 2 });
  requestSwitch(s);
  const result = s.run(["start", SERVICE]);
  assert.equal(s.current(), C);
  assert.equal(fs.readFileSync(s.helper, "utf8"), helperScript(1), "a member could have written the release's helper");
  assert.match(result.stderr, /keeping the root helper installed at setup/);
  const state = readJson(path.join(s.install, "install-state.json"));
  fs.writeFileSync(path.join(s.install, "install-state.json"), JSON.stringify({ ...state, release: C, confirmedAt: "2026-12-19T00:02:00.000Z" }));
  s.run(["start", SERVICE], { now: T0 + 130 });
  fs.writeFileSync(path.join(s.releases, C, "watchdog.sh"), "#!/bin/bash\n# accordagents-watchdog-version: 9\n");
  s.run(["tick"], { now: T0 + 140 });
  assert.ok(!fs.existsSync(path.join(s.root, "installed-watchdog")));
});
