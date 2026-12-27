import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  machineDiskConfirmInfo, machineDiskKeyConfirmText, machineDiskKeyRecordText, machineDiskWrapInfo, machineUnlockText, type MachineDiskKeyRecord
} from "../../shared/machineDiskKey";
import {
  MACHINE_DISK_INITRAMFS_NEEDS, MACHINE_DISK_KEY_FILE, MACHINE_DISK_PASS_KEPT_SECONDS, MACHINE_DISK_STATE_DIR, MACHINE_DISK_UNLOCK_STARTED, MACHINE_DISK_WATCHDOG_SECONDS,
  machineDiskLibScript, machineDiskPassFunctions, machineDiskUnlockScript, machineDiskWatchdogScript, machineDiskWatchdogStopScript
} from "./machineDiskScripts";
import { MACHINE_KERNEL_TRIED_PATH, machineRootHelperScript } from "./machineRootHelper";

/**
 * The disk's shell (agreement on disk encryption, §6, §7) against what the
 * server and the rest of the app compute in Node: the same derivations, the
 * same texts, the state on /boot surviving a bad copy, passes kept seven
 * days, and the unlock program against a server it has to trust.
 */

const openssl3 = (() => {
  try { return /^OpenSSL 3\./.test(execFileSync("openssl", ["version"], { encoding: "utf8" })); } catch { return false; }
})();
const skip = openssl3 ? false : "needs OpenSSL 3 as `openssl`";

const hex = () => randomBytes(32).toString("hex");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const hkdf = (pass: string, info: string) => Buffer.from(hkdfSync("sha256", Buffer.from(pass, "hex"), Buffer.alloc(0), info, 32)).toString("hex");
const hmac = (key: string, text: string) => createHmac("sha256", Buffer.from(key, "hex")).update(text).digest("hex");
const xorHex = (a: string, b: string) => Buffer.from(Buffer.from(a, "hex").map((byte, i) => byte ^ Buffer.from(b, "hex")[i]!)).toString("hex");

/** A record as the server keeps it, made in Node. */
function recordOf(pass: string, generation: number, key: string): MachineDiskKeyRecord {
  return { generation, confirmKey: hkdf(pass, machineDiskConfirmInfo(generation)), wrappedKey: xorHex(key, hkdf(pass, machineDiskWrapInfo(generation))) };
}

function sh(script: string, input?: string): { code: number; out: string; err: string } {
  const run = spawnSync("/bin/sh", ["-c", `${machineDiskLibScript()}\n${machineDiskPassFunctions()}\n${script}`], { input, encoding: "utf8" });
  return { code: run.status ?? -1, out: run.stdout, err: run.stderr };
}

const q = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

test("the shell derives, signs and wraps exactly as the server's side does", { skip }, () => {
  const pass = hex();
  const key = hex();
  const device = `device-${randomBytes(6).toString("hex")}`;
  assert.equal(sh(`aa_hkdf ${pass} ${q(machineDiskConfirmInfo(7))}`).out, hkdf(pass, machineDiskConfirmInfo(7)));
  const text = machineUnlockText(device, 7, "nonce-1", hex());
  assert.equal(sh(`aa_mac ${pass}`, text).out.trim(), hmac(pass, text));
  const other = hex();
  assert.equal(sh(`aa_xor ${key} ${other}`).out, xorHex(key, other));
  const record = recordOf(pass, 7, key);
  assert.equal(sh(`aa_record ${pass} 7 ${key}`).out.trim(), `${record.confirmKey} ${record.wrappedKey}`);
  assert.equal(sh(`aa_record_hash ${device} 7 ${record.confirmKey} ${record.wrappedKey}`).out.trim(), sha(machineDiskKeyRecordText(device, record)));
  // Only 64 lowercase hex characters are a key.
  assert.notEqual(sh(`aa_xor ${key.toUpperCase()} ${other}`).code, 0);
  assert.notEqual(sh(`aa_xor ${key.slice(2)} ${other}`).code, 0);
});

test("the state on /boot is read from whichever copy is whole, and the passes of both are kept", { skip }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "aa-disk-state-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [p1, p2] = [hex(), hex()];
  const head = "accordagents-disk 1\nhub https://hub.example\nhubid hub-1\nhubkey AAAA\ndevice device-1";
  assert.equal(sh(`printf '%s\\n' ${q(`${head}\npass 1 ${p1} 0`)} | aa_state_write ${q(dir)}`).code, 0);
  const read = () => sh(`aa_state_read ${q(dir)}`);
  assert.equal(read().out.trim(), `${head}\npass 1 ${p1} 0`);
  // A torn write: the first copy holds pass 2, the second does not yet.
  const one = `${head}\npass 1 ${p1} 0\npass 2 ${p2} 0`;
  await writeFile(path.join(dir, "state.1"), `${one}\nsum ${sha(`${one}\n`)}\n`);
  assert.equal(read().out.trim(), one, "both passes, once each");
  // A copy that does not match its sum is not read; the other one is.
  const broken = (await readFile(path.join(dir, "state.1"), "utf8")).replace(p2, hex());
  await writeFile(path.join(dir, "state.1"), broken);
  assert.equal(read().out.trim(), `${head}\npass 1 ${p1} 0`);
  await writeFile(path.join(dir, "state.2"), "accordagents-disk 1\ngarbage\n");
  assert.notEqual(read().code, 0, "no whole copy, no state");
});

test("a pass that ended is kept seven days, then forgotten; the current one never is", { skip }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "aa-disk-pass-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [p1, p2, p3] = [hex(), hex(), hex()];
  const head = "accordagents-disk 1\nhub https://hub.example\nhubid hub-1\nhubkey AAAA\ndevice device-1";
  sh(`printf '%s\\n' ${q(`${head}\npass 1 ${p1} 0\npass 2 ${p2} 0\npass 3 ${p3} 0`)} | aa_state_write ${q(dir)}`);
  const passes = () => sh(`aa_state_read ${q(dir)}`).out.trim().split("\n").filter((line) => line.startsWith("pass "));
  const now = 1_800_000_000;
  assert.equal(sh(`aa_pass_done ${q(dir)} 2 ${now}`).code, 0);
  assert.deepEqual(passes(), [`pass 1 ${p1} ${now}`, `pass 2 ${p2} 0`, `pass 3 ${p3} 0`], "ended now, kept");
  assert.equal(sh(`aa_pass_done ${q(dir)} 2 ${now + MACHINE_DISK_PASS_KEPT_SECONDS}`).code, 0);
  assert.equal(passes().length, 3, "seven days to the second: still kept");
  assert.equal(sh(`aa_pass_done ${q(dir)} 3 ${now + MACHINE_DISK_PASS_KEPT_SECONDS + 1}`).code, 0);
  assert.deepEqual(passes(), [`pass 2 ${p2} ${now + MACHINE_DISK_PASS_KEPT_SECONDS + 1}`, `pass 3 ${p3} 0`]);
  assert.equal(sh(`aa_pass_done ${q(dir)} 9 ${now}`).code, 4, "a generation this disk has no pass for");
});

test("a new pass is saved on /boot before its record leaves, and only a record that opens the key is confirmed", { skip }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "aa-disk-next-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = hex();
  const keyfile = path.join(dir, "disk.key");
  await writeFile(keyfile, key);
  const boot = path.join(dir, "boot");
  const first = sh(`aa_first_record ${q(boot)} ${q(keyfile)} https://hub.example hub-1 AAAA device-1`);
  assert.equal(first.code, 0, first.err);
  const p1 = sh(`aa_pass_of "$(aa_state_read ${q(boot)})" 1`).out.trim();
  assert.equal(first.out.trim(), `1 ${Object.values(recordOf(p1, 1, key)).slice(1).join(" ")}`);
  // The same machine asked again (a creation that resumed) files the same pass.
  assert.equal(sh(`aa_first_record ${q(boot)} ${q(keyfile)} https://hub.example hub-1 AAAA device-1`).out, first.out);

  const next = sh(`aa_pass_next ${q(boot)} ${q(keyfile)} 1`);
  assert.equal(next.code, 0, next.err);
  const p2 = sh(`aa_pass_of "$(aa_state_read ${q(boot)})" 2`).out.trim();
  const record = recordOf(p2, 2, key);
  assert.equal(next.out.trim(), `2 ${record.confirmKey} ${record.wrappedKey}`);
  assert.equal(sh(`aa_pass_next ${q(boot)} ${q(keyfile)} 1`).out, next.out, "asked again, the pass already on /boot");

  const yes = sh(`aa_pass_check ${q(boot)} ${q(keyfile)} 2 ${record.confirmKey} ${record.wrappedKey}`);
  assert.equal(yes.code, 0, yes.err);
  assert.equal(yes.out.trim(), hmac(record.confirmKey, machineDiskKeyConfirmText("device-1", 2, sha(machineDiskKeyRecordText("device-1", record)))));
  const bad = sh(`aa_pass_check ${q(boot)} ${q(keyfile)} 2 ${record.confirmKey} ${hex()}`);
  assert.equal(bad.code, 4);
  assert.equal(bad.out, "", "no yes for a record that does not open the key");
  assert.equal(sh(`aa_pass_check ${q(boot)} ${q(keyfile)} 3 ${record.confirmKey} ${record.wrappedKey}`).code, 4, "no pass for it");
  await rm(keyfile);
  assert.equal(sh(`aa_pass_next ${q(boot)} ${q(keyfile)} 2`).code, 3, "the key is not in memory");
});

/** A server as the unlock program sees one: it proves its key, gives a
 *  number, and answers the unlock as the test says. */
async function fakeServer(t: test.TestContext, answer: (body: Record<string, unknown>) => { status: number; body?: unknown }) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const hubKey = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const seen: Array<{ path: string; body: Record<string, unknown> }> = [];
  let signWith = privateKey;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://localhost");
      const body = raw ? JSON.parse(raw) as Record<string, unknown> : {};
      seen.push({ path: url.pathname, body });
      const send = (status: number, value: unknown) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
      if (url.pathname === "/v1/health") {
        const challenge = url.searchParams.get("proof") ?? "";
        const signature = sign(null, Buffer.from(`accord-hub-proof-v1\nhub-1\n${challenge}`), signWith).toString("base64");
        send(200, { ok: true, hubId: "hub-1", proof: { hubKey, signature } });
      } else if (url.pathname === "/v1/machine/unlock/nonce") {
        const said = answer({ ...body, step: "nonce" });
        send(said.status, said.body ?? { nonce: "n".repeat(43), generations: [1] });
      } else {
        const said = answer(body);
        send(said.status, said.body ?? {});
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hubKey, seen,
    forge: () => { signWith = generateKeyPairSync("ed25519").privateKey; }
  };
}

/** The unlock program with its console in a file, run until it ends or a
 *  line the test waits for. */
async function unlock(t: test.TestContext, server: { url: string; hubKey: string }, pass: string, options: { creating?: boolean; until?: RegExp } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "aa-disk-unlock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const consoleFile = path.join(dir, "console");
  await writeFile(consoleFile, "");
  const state = path.join(dir, "state");
  sh(`mkdir -p ${q(state)} && printf '%s\\n' ${q(`accordagents-disk 1\nhub ${server.url}\nhubid hub-1\nhubkey ${server.hubKey}\ndevice device-1\npass 1 ${pass} 0`)} | aa_state_write ${q(state)}`);
  const program = path.join(dir, "disk-unlock");
  // Its console, as lines added to a file.
  await writeFile(program, machineDiskUnlockScript().replaceAll("> /dev/hvc0", `>> ${consoleFile}`), { mode: 0o755 });
  const child = spawn("/bin/sh", [program, state, "", ...(options.creating ? ["creating"] : [])]);
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  const ended = new Promise<number>((resolve) => child.on("exit", (code) => resolve(code ?? -1)));
  t.after(() => { child.kill("SIGKILL"); });
  const deadline = Date.now() + 15_000;
  for (;;) {
    const said = await readFile(consoleFile, "utf8");
    if (options.until?.test(said)) { child.kill("SIGKILL"); return { code: undefined, out, said }; }
    const code = await Promise.race([ended, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 100))]);
    if (code !== undefined) return { code, out, said: await readFile(consoleFile, "utf8") };
    assert.ok(Date.now() < deadline, `the unlock program said only: ${said}`);
  }
}

test("the unlock program gives the key only from a server that proves its key, once its owner confirmed this start", { skip }, async (t) => {
  const pass = hex();
  const key = hex();
  const record = recordOf(pass, 1, key);
  let confirmed = false;
  const server = await fakeServer(t, (body) => {
    if (body.step === "nonce") return { status: 200 };
    // The machine proves its pass for this very start.
    if (body.mac !== hmac(record.confirmKey, machineUnlockText("device-1", 1, "n".repeat(43), sha(String(body.start))))) return { status: 401 };
    if (!confirmed) { confirmed = true; return { status: 200, body: { ok: true, state: "waiting-owner" } }; }
    return { status: 200, body: { ok: true, state: "released", generation: 1, wrappedKey: record.wrappedKey } };
  });
  const released = await unlock(t, server, pass);
  assert.equal(released.code, 0);
  assert.equal(released.out, key, "K on stdout, nothing else");
  assert.match(released.said, /accordagents-state waiting-start\n[\s\S]*accordagents-state unlocked/);
  assert.ok(!released.said.includes(key) && !released.said.includes(pass), "no secret on the console");
  const nonces = server.seen.filter((item) => item.path === "/v1/machine/unlock/nonce");
  assert.equal(new Set(nonces.map((item) => item.body.startHash)).size, 1, "one start, one hash, as long as it waits");

  // A server that cannot prove the key /boot names is asked nothing.
  const forged = await fakeServer(t, () => ({ status: 200 }));
  forged.forge();
  const waited = await unlock(t, forged, pass, { until: /waiting-server/ });
  assert.equal(waited.out, "");
  assert.deepEqual(forged.seen.map((item) => item.path), ["/v1/health"]);
});

test("an old copy, a removed machine and a copy of a running one each say so and wait; a machine being made starts anew", { skip }, async (t) => {
  const pass = hex();
  const old = await fakeServer(t, (body) => body.step === "nonce" ? { status: 200, body: { nonce: "n".repeat(43), generations: [4, 5] } } : { status: 200 });
  assert.match((await unlock(t, old, pass, { until: /old-copy/ })).said, /accordagents-state old-copy/);
  assert.ok(!old.seen.some((item) => item.path === "/v1/machine/unlock"), "no guess without a pass for the server's generation");

  const removed = await fakeServer(t, () => ({ status: 410, body: { error: "removed" } }));
  assert.match((await unlock(t, removed, pass, { until: /removed/ })).said, /accordagents-state removed/);
  const making = await unlock(t, removed, pass, { creating: true });
  assert.equal(making.code, 3, "no record while it is made: the disk is made anew");
  assert.equal(making.out, "");

  const running = await fakeServer(t, (body) => body.step === "nonce" ? { status: 200 } : { status: 409, body: { error: "running" } });
  assert.match((await unlock(t, running, pass, { until: /accordagents-state running/ })).said, /accordagents-state running/);

  // A key that does not unwrap to 64 hex characters is never given out.
  const wrong = await fakeServer(t, (body) => body.step === "nonce" ? { status: 200 } : { status: 200, body: { state: "released", generation: 2, wrappedKey: hex() } });
  const refused = await unlock(t, wrong, pass, { until: /disk-failed/ });
  assert.equal(refused.out, "");
});

test("a disk that cannot be finished after its unlock says so on its console, so its machine is not shown ready", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-disk-boot-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const consoleFile = path.join(dir, "console");
  const keyFile = path.join(dir, "disk.key");
  await writeFile(keyFile, hex(), { mode: 0o600 });
  // Its root is an encryption whose partition the kernel does not name (no such device here).
  await writeFile(path.join(dir, "findmnt"), "#!/bin/sh\necho /dev/mapper/aa-root-qa-none\n", { mode: 0o755 });
  await writeFile(path.join(dir, "lsblk"), "#!/bin/sh\necho crypt\n", { mode: 0o755 });
  const helper = machineRootHelperScript()
    .replaceAll("> /dev/hvc0", `>> ${consoleFile}`)
    .replace(`KEY_FILE=${MACHINE_DISK_KEY_FILE}`, `KEY_FILE=${keyFile}`)
    .replace(`STATE_DIR=${MACHINE_DISK_STATE_DIR}`, `STATE_DIR=${dir}`);
  const run = spawnSync("bash", ["-c", helper, "helper", "disk-boot"], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /The partition under \/dev\/mapper\/aa-root-qa-none is not known/);
  assert.match(await readFile(consoleFile, "utf8"), /^accordagents-state disk-failed Its encrypted disk could not be finished\.$/m);
});

/** The root helper's kernel actions over a /boot of fakes: GRUB's tools write what they were asked. */
async function kernelStand(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-kernel-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const boot = path.join(dir, "boot");
  execFileSync("mkdir", ["-p", path.join(boot, "grub"), path.join(dir, "bin"), path.join(dir, "state")]);
  const entry = (version: string) => `gnulinux-${version}-advanced-0f4c`;
  const fake = (name: string, body: string) => writeFile(path.join(dir, "bin", name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  await fake("uname", `cat ${q(path.join(dir, "running"))}`);
  await fake("lsinitramfs", `f=${q(dir)}/listing-$(basename "$1"); [ -f "$f" ] && cat "$f"`);
  await fake("grub-reboot", `echo "next $1" >> ${q(path.join(dir, "calls"))}`);
  await fake("grub-set-default", `echo "default $1" >> ${q(path.join(dir, "calls"))}; echo "$1" > ${q(path.join(dir, "saved"))}`);
  await fake("grub-editenv", `echo "saved_entry=$(cat ${q(path.join(dir, "saved"))})"`);
  const kernel = async (version: string, listing: string[] | undefined) => {
    await writeFile(path.join(boot, `vmlinuz-${version}`), "kernel");
    await writeFile(path.join(boot, `initrd.img-${version}`), "initramfs");
    if (listing) await writeFile(path.join(dir, `listing-initrd.img-${version}`), listing.join("\n"));
    const menu = (await readFile(path.join(boot, "grub", "grub.cfg"), "utf8").catch(() => ""));
    await writeFile(path.join(boot, "grub", "grub.cfg"),
      `${menu}menuentry 'Ubuntu, with Linux ${version}' --class ubuntu $menuentry_id_option '${entry(version)}' {\n\tlinux /vmlinuz-${version} root=UUID=0f4c ro panic=10\n}\n`);
  };
  const helper = machineRootHelperScript()
    .replace("BOOT=/boot", `BOOT=${q(boot)}`)
    .replace(`KERNEL_TRIED=${MACHINE_KERNEL_TRIED_PATH}`, `KERNEL_TRIED=${q(path.join(dir, "kernel-tried"))}`)
    .replace(`STATE_DIR=${MACHINE_DISK_STATE_DIR}`, `STATE_DIR=${q(path.join(dir, "state"))}`);
  const action = async (name: string, running: string) => {
    await writeFile(path.join(dir, "running"), running);
    return spawnSync("bash", ["-c", helper, "helper", name], { encoding: "utf8", env: { ...process.env, PATH: `${path.join(dir, "bin")}:${process.env.PATH}` } });
  };
  const calls = async () => (await readFile(path.join(dir, "calls"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
  await writeFile(path.join(dir, "saved"), entry("6.8.0-147-generic"));
  return { kernel, action, calls, entry, dir };
}

const SOUND = MACHINE_DISK_INITRAMFS_NEEDS.map((needed) => `usr/${needed}`);

test("a newer kernel boots once on trial and is the one that boots only once the machine started on it", async (t) => {
  const stand = await kernelStand(t);
  await stand.kernel("6.8.0-147-generic", SOUND);
  await stand.kernel("6.8.0-155-generic", SOUND);
  let run = await stand.action("kernel-trial", "6.8.0-147-generic");
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(await stand.calls(), [`next ${stand.entry("6.8.0-155-generic")}`]);
  // A trial is given once: the start it was given to went back to the kernel before (a panic, no unlock, a hang).
  run = await stand.action("kernel-trial", "6.8.0-147-generic");
  run = await stand.action("kernel-confirm", "6.8.0-147-generic");
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(await stand.calls(), [`next ${stand.entry("6.8.0-155-generic")}`], "no second trial, and the kernel before stays the default");
  // A start on it that reached its server: it is the default from now on.
  run = await stand.action("kernel-confirm", "6.8.0-155-generic");
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual((await stand.calls()).slice(1), [`default ${stand.entry("6.8.0-155-generic")}`]);
});

test("a kernel whose initramfs lacks the unlock, or cannot be read, never boots", async (t) => {
  const stand = await kernelStand(t);
  await stand.kernel("6.8.0-147-generic", SOUND);
  await stand.kernel("6.8.0-160-generic", SOUND.filter((line) => !line.endsWith("disk-keyscript")));
  let run = await stand.action("kernel-trial", "6.8.0-147-generic");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /6\.8\.0-160-generic does not boot: its initramfs has no usr\/local\/lib\/accordagents\/disk-keyscript\./);
  await stand.kernel("6.8.0-161-generic", undefined);
  run = await stand.action("kernel-trial", "6.8.0-147-generic");
  assert.match(run.stderr, /6\.8\.0-161-generic does not boot: its initramfs cannot be read\./);
  assert.deepEqual(await stand.calls(), []);
  assert.equal(await readFile(path.join(stand.dir, "kernel-tried"), "utf8"), "6.8.0-160-generic\n6.8.0-161-generic\n");
});

test("a start that does not reach its unlock in time restarts; one that does is left alone", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-watchdog-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "reboot"), `#!/bin/sh\necho "$@" > ${q(path.join(dir, "rebooted"))}\n`, { mode: 0o755 });
  const fast = (script: string) => script.replaceAll("/run/", `${dir}/`).replace(`-lt ${MACHINE_DISK_WATCHDOG_SECONDS}`, "-lt 6").replace("sleep 2", "sleep 0.1");
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));
  spawnSync("sh", ["-c", fast(machineDiskWatchdogScript())], { env });
  // Its loop runs on its own: waited for, however busy this computer is.
  for (let waited = 0; waited < 20_000 && !existsSync(path.join(dir, "rebooted")); waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await readFile(path.join(dir, "rebooted"), "utf8")).trim(), "-f");
  await rm(path.join(dir, "rebooted"));
  await writeFile(path.join(dir, path.basename(MACHINE_DISK_UNLOCK_STARTED)), "");
  spawnSync("sh", ["-c", fast(machineDiskWatchdogScript())], { env });
  await settle();
  await rm(path.join(dir, path.basename(MACHINE_DISK_UNLOCK_STARTED)));
  spawnSync("sh", ["-c", fast(machineDiskWatchdogScript())], { env });
  spawnSync("sh", ["-c", fast(machineDiskWatchdogStopScript())], { env });
  await settle();
  await assert.rejects(readFile(path.join(dir, "rebooted")), "no restart once the unlock began, or once the system took over");
});

test("a removed machine erases its disk's key slots and forgets its key; without its key it erases nothing", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-retire-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const keyFile = path.join(dir, "disk.key");
  const calls = path.join(dir, "calls");
  await writeFile(keyFile, hex(), { mode: 0o600 });
  await writeFile(path.join(dir, "findmnt"), "#!/bin/sh\necho /dev/mapper/aa-root\n", { mode: 0o755 });
  await writeFile(path.join(dir, "lsblk"), "#!/bin/sh\necho crypt\n", { mode: 0o755 });
  await writeFile(path.join(dir, "cryptsetup"), `#!/bin/sh\necho "$@" >> ${q(calls)}\n`, { mode: 0o755 });
  // The kernel names the partition under the encrypted root (/sys, not here).
  const helper = machineRootHelperScript()
    .replace(`KEY_FILE=${MACHINE_DISK_KEY_FILE}`, `KEY_FILE=${q(keyFile)}`)
    .replace(`STATE_DIR=${MACHINE_DISK_STATE_DIR}`, `STATE_DIR=${q(dir)}`)
    .replace("crypt_part() {", "crypt_part() { echo /dev/vda2; }\ncrypt_part_of_the_kernel() {");
  const run = () => spawnSync("bash", ["-c", helper, "helper", "disk-retire"], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  let done = run();
  assert.equal(done.status, 0, done.stderr);
  assert.equal((await readFile(calls, "utf8")).trim(), "luksErase -q /dev/vda2");
  await assert.rejects(readFile(keyFile), "its key is gone from /run");
  done = run();
  assert.equal(done.status, 3);
  assert.match(done.stderr, /not encrypted/);
  assert.equal((await readFile(calls, "utf8")).trim(), "luksErase -q /dev/vda2", "nothing erased a second time");
});

test("a machine whose server moved names the new one in both copies on /boot and keeps its passes; nothing else is taken for a server", { skip }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-server-move-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const keyFile = path.join(dir, "disk.key");
  await writeFile(keyFile, hex(), { mode: 0o600 });
  const [p1, p2] = [hex(), hex()];
  const head = (hub: string, id: string, key: string) => `accordagents-disk 1\nhub ${hub}\nhubid ${id}\nhubkey ${key}\ndevice device-1`;
  const passes = `pass 1 ${p1} 1800000000\npass 2 ${p2} 0`;
  sh(`printf '%s\\n' ${q(`${head("https://old.example", "hub-old", "b2xk")}\n${passes}`)} | aa_state_write ${q(dir)}`);
  const helper = machineRootHelperScript()
    .replace(`KEY_FILE=${MACHINE_DISK_KEY_FILE}`, `KEY_FILE=${q(keyFile)}`)
    .replace(`STATE_DIR=${MACHINE_DISK_STATE_DIR}`, `STATE_DIR=${q(dir)}`);
  const run = (...args: string[]) => spawnSync("bash", ["-c", helper, "helper", "disk-server", ...args], { encoding: "utf8" });
  const moved = `${head("https://new.example:8443", "hub-new", "bmV3+/w==")}\n${passes}`;
  let done = run("https://new.example:8443", "hub-new", "bmV3+/w==");
  assert.equal(done.status, 0, done.stderr);
  assert.equal(sh(`aa_state_read ${q(dir)}`).out.trim(), moved);
  for (const copy of ["state.1", "state.2"]) assert.match(await readFile(path.join(dir, copy), "utf8"), /^hub https:\/\/new\.example:8443$/m, copy);
  for (const args of [["https://x.example;reboot", "hub-x", "eA=="], ["file:///etc", "hub-x", "eA=="], ["https://x.example", "hub x", "eA=="], ["https://x.example", "hub-x", ""]]) {
    done = run(...args);
    assert.equal(done.status, 2, args.join(" "));
  }
  assert.equal(sh(`aa_state_read ${q(dir)}`).out.trim(), moved, "a refused server changed nothing");
  // Its second copy cannot be written: /boot may name either server now.
  await mkdir(path.join(dir, "state.2.new"));
  done = run("https://other.example", "hub-other", "b3Ro");
  assert.equal(done.status, 5, done.stderr);
  await rm(path.join(dir, "state.2.new"), { recursive: true });
  // Tried again, its first copy already naming it: both copies do now.
  done = run("https://other.example", "hub-other", "b3Ro");
  assert.equal(done.status, 0, done.stderr);
  for (const copy of ["state.1", "state.2"]) assert.match(await readFile(path.join(dir, copy), "utf8"), /^hub https:\/\/other\.example$/m, copy);
  await rm(keyFile);
  assert.equal(run("https://x.example", "hub-x", "eA==").status, 3, "a disk that is not encrypted has no server on /boot");
});
