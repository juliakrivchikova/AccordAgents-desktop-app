import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

// A member's command on a machine must not reach its browser past the site
// cards: none of these ways needs sudo beyond the helper it may always start.
// On a Linux machine with systemd, passwordless sudo and a browser (a test VM,
// a machine of AWS), after `npm run build:main`:
//   ACCORDAGENTS_TEST_MACHINE=1 node --test scripts/machine-browser-closed.test.mjs
// It makes a service of its own, with sign-ins of its own, and removes both.

const dist = path.resolve(import.meta.dirname, "../dist/main");
/** As long as the names on AWS: Chrome must start under such a one too. */
const SERVICE = "accordagents-env-closed-test-000000000000";
const WATCHED = `/etc/accordagents/watchdog.d/${SERVICE}.env`;
const UNIT = `/etc/systemd/system/${SERVICE}.service`;
const HELPER = "/usr/local/libexec/accordagents-helper";
const NOT_ASKED = 2;
/** The program has its page. */
const OPEN = path.join(os.tmpdir(), `${SERVICE}-open`);
const skip = process.env.ACCORDAGENTS_TEST_MACHINE === "1" && process.platform === "linux" ? false : "only on a Linux machine for tests";

const root = (script, input) => execFileSync("sudo", ["-n", "bash", "-euc", script], { input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }).trim();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what, ms = 30_000) => {
  for (const end = Date.now() + ms; ;) {
    const found = what();
    if (found) return found;
    assert.ok(Date.now() < end, `never: ${what}`);
    await wait(200);
  }
};
/** The browser itself, without the processes it makes. */
const browsers = () => readdirSync("/proc").filter((name) => /^\d+$/.test(name)).filter((pid) => {
  try {
    const line = readFileSync(`/proc/${pid}/cmdline`, "utf8");
    return line.includes(`--user-data-dir=/var/lib/accordagents-browser/${SERVICE}/`) && !line.includes("--type=");
  } catch {
    return false;
  }
}).map(Number);
/** Ports somebody listens on, with whose they are. */
const listening = () => ["/proc/net/tcp", "/proc/net/tcp6"].filter(existsSync).flatMap((file) => readFileSync(file, "utf8").trim().split("\n").slice(1))
  .map((line) => line.trim().split(/\s+/)).filter((fields) => fields[3] === "0A").map((fields) => ({ port: parseInt(fields[1].split(":")[1], 16), uid: Number(fields[7]) }));
const helper = (args, stdio) => new Promise((resolve) => spawn("sudo", ["-n", HELPER, ...args], { stdio }).once("exit", resolve));
const python = (script, ...args) => JSON.parse(execFileSync("python3", ["-c", script, ...args.map(String)], { encoding: "utf8" }));

let program = 0;
let browser = 0;

before(async () => {
  if (skip) return;
  const { machineRootHelperScript } = await import(path.join(dist, "main/services/machineRootHelper.js"));
  if (!existsSync(HELPER)) root(`install -D -m 0755 /dev/stdin ${HELPER}`, machineRootHelperScript());
  const main = `require(${JSON.stringify(path.join(dist, "machine/noInspector.js"))});
    require(${JSON.stringify(path.join(dist, "main/services/machineBrowser/chrome.js"))}).Chrome.start({ profile: "fresh", timeZone: "UTC", languages: "en-US" })
      .then((chrome) => chrome.send("Target.createTarget", { url: "about:blank" })).then(() => require("node:fs").writeFileSync(${JSON.stringify(OPEN)}, ""), (error) => { console.error(error.message); process.exit(1); });
    setInterval(() => undefined, 1000);`;
  root(`mkdir -p /etc/accordagents/watchdog.d; echo SERVICE=${SERVICE} > ${WATCHED}; cat > ${UNIT}; systemctl daemon-reload; systemctl start ${SERVICE}`,
    `[Service]\nUser=${os.userInfo().username}\nEnvironment=HOME=${os.homedir()}\nExecStart=${process.execPath} -e ${JSON.stringify(main.replace(/\s*\n\s*/g, " "))}\n`);
  program = Number(execFileSync("systemctl", ["show", "-p", "MainPID", "--value", SERVICE], { encoding: "utf8" }));
  await until(() => existsSync(OPEN));
  [browser] = browsers();
});

after(() => {
  if (!skip) root(`systemctl stop ${SERVICE} || true; rm -f ${UNIT} ${WATCHED}; systemctl daemon-reload; rm -rf /var/lib/accordagents-browser/${SERVICE}* ${OPEN}`);
});

test("the helper gives a member's command no browser and clears none", { skip }, async () => {
  assert.equal(await helper(["browser", "kept", "UTC", "en-US"], ["ignore", "ignore", "ignore"]), NOT_ASKED);
  assert.equal(await helper(["browser", "kept", "UTC", "en-US"], ["pipe", "pipe", "ignore"]), NOT_ASKED);
  assert.equal(await helper(["browser-clear"], ["pipe", "pipe", "ignore"]), NOT_ASKED);
});

test("the pipe cannot be taken from the program or from the browser", { skip }, () => {
  const sockets = readdirSync(`/proc/${program}/fd`).map((fd) => `/proc/${program}/fd/${fd}`).filter((fd) => {
    try { return readlinkSync(fd).startsWith("socket:"); } catch { return false; }
  });
  assert.ok(sockets.length > 0);
  // Of 0 to 63 in each: what tracing, copying a descriptor and writing into the memory gave.
  const got = python(`
import ctypes, json, sys
libc = ctypes.CDLL(None, use_errno=True)
got = []
for path in sys.argv[3:]:
    try: open(path, "r+b", buffering=0); got.append(path)
    except OSError: pass
for pid in map(int, sys.argv[1:3]):
    if libc.ptrace(16, pid, 0, 0) == 0: got.append("ptrace %d" % pid); libc.ptrace(17, pid, 0, 0)
    handle = libc.syscall(434, pid, 0)
    got += ["descriptor %d of %d" % (fd, pid) for fd in range(64) if libc.syscall(438, handle, fd, 0) >= 0]
    for name in ("mem", "environ") if pid == int(sys.argv[2]) else ("mem",):
        try: open("/proc/%d/%s" % (pid, name), "rb").read(1) if name == "environ" else open("/proc/%d/mem" % pid, "r+b"); got.append("%s of %d" % (name, pid))
        except OSError: pass
print(json.dumps(got))`, program, browser, ...sockets, ...[0, 1, 3, 4].map((fd) => `/proc/${browser}/fd/${fd}`));
  assert.deepEqual(got, []);
});

test("the sign-ins cannot be read", { skip }, () => {
  assert.throws(() => readdirSync(`/var/lib/accordagents-browser/${SERVICE}`), { code: "EACCES" });
});

test("no port drives the browser or the program, not even after a signal for a debugger", { skip }, async () => {
  const browserUser = Number(execFileSync("id", ["-u", "accordagents-browser"], { encoding: "utf8" }));
  const before = listening().map(({ port }) => port);
  process.kill(program, "SIGUSR1");
  await wait(1_000);
  assert.deepEqual(listening().filter(({ port, uid }) => uid === browserUser || !before.includes(port)), []);
  assert.doesNotThrow(() => process.kill(program, 0));
});

test("the browser ends with the program", { skip }, async () => {
  process.kill(program, "SIGKILL");
  await until(() => browsers().length === 0, 10_000);
});
