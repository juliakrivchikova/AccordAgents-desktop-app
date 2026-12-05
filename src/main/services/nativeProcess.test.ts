import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseVanishedError } from "./databaseFileGuard";
import { nativeHostIdentity, verifiedNativeHostReboot } from "./nativeHostIdentity";
import { confirmNativeProcessClosed, spawnNativeProcess } from "./nativeProcess";
import { leaseProcessesGone, NativeProcessRegistry } from "./nativeProcessRegistry";
import { hasLiveCapturedPosixProcesses, readPosixProcessTableAsync, terminateCapturedPosixProcesses } from "./processTermination";

test("independent controllers initialize one process registry while admitting different sessions", { skip: process.platform === "win32" }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accord-native-registry-race-"));
  const dbPath = path.join(directory, "processes.sqlite");
  const registryModule = path.join(__dirname, "nativeProcessRegistry.js");
  try {
    await Promise.all(Array.from({ length: 8 }, (_, index) => new Promise<void>((resolve, reject) => {
      const script = `const {NativeProcessRegistry}=require(${JSON.stringify(registryModule)});
        const r=new NativeProcessRegistry(${JSON.stringify(dbPath)});
        r.init().then(()=>r.acquire({scope:'session-${index}',token:'token-${index}',
          supervisor:{pid:process.pid,startedAt:'fixture'},parent:{pid:process.ppid,startedAt:'fixture'}}))
          .then(lease=>{if(!lease)throw new Error('lost admission')}).catch(e=>{console.error(e);process.exitCode=1});`;
      execFile(process.execPath, ["-e", script], (error) => error ? reject(error) : resolve());
    })));
    const registry = new NativeProcessRegistry(dbPath);
    const leases = await registry.openLeases();
    assert.equal(leases.length, 8);
    assert.ok(leases.every(lease => lease.generation === 1 && lease.phase === "launching"));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a registry SQL error aborts the batch before any later statement can commit", async () => {
  const f = await fixture();
  try {
    const registry = f.registry as unknown as { query(sql: string): Promise<unknown[]> };
    await assert.rejects(registry.query("begin immediate; select * from deliberately_missing_table; create table must_not_commit(value); commit;"), /deliberately_missing_table/);
    const rows = await registry.query("select name from sqlite_master where name='must_not_commit';");
    assert.deepEqual(rows, []);
  } finally { await f.close(); }
});

test("resident execution owns one process generation, preserves stdio, and records verified closure", { skip: process.platform === "win32" }, async () => {
  const f = await fixture();
  try {
    const child = await spawnNativeProcess(f.options);
    let output = "";
    child.stdout.on("data", (data) => { output += data.toString(); });
    child.on("error", () => undefined);
    const receipt = (await f.registry.get("chat:member"))!;
    assert.equal(receipt.phase, "running");
    assert.equal(receipt.provider?.pid, child.pid);
    assert.notEqual(receipt.supervisor.pid, child.pid);
    child.stdin.write("HELLO_NATIVE\n");
    await eventually(() => output.includes("HELLO_NATIVE"));
    await assert.rejects(spawnNativeProcess(f.options), /already has|owned by another/);
    await confirmNativeProcessClosed(child);
    assert.equal((await f.registry.get("chat:member"))?.phase, "closed");
    const next = await spawnNativeProcess(f.options);
    assert.equal((await f.registry.get("chat:member"))?.generation, receipt.generation + 1);
    await confirmNativeProcessClosed(next);
  } finally { await f.close(); }
});

test("an app crash leaves the guardian alive to close detached provider work before a replacement starts", { skip: process.platform === "win32", timeout: 20_000 }, async () => {
  const f = await fixture();
  const modulePath = path.join(__dirname, "nativeProcess.js");
  const pidPath = path.join(f.directory, "background.pid");
  const provider = `const {spawn}=require('node:child_process'); const {writeFileSync}=require('node:fs');
    const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});
    writeFileSync(${JSON.stringify(pidPath)},String(child.pid)); process.stdin.resume(); setInterval(()=>{},1000);`;
  const script = path.join(f.directory, "controller.cjs");
  await writeFile(script, `require(${JSON.stringify(modulePath)}).spawnNativeProcess(${JSON.stringify({ ...f.options, args: ["-e", provider] })}).then(()=>process.send('ready'),e=>{process.send({error:e.message});process.exit(1)});`);
  const parent = spawn(process.execPath, [script], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  try {
    await new Promise<void>((resolve, reject) => {
      parent.once("message", (message) => { if (message === "ready") resolve(); else reject(new Error(JSON.stringify(message))); });
      parent.once("exit", (code) => reject(new Error(`Controller exited: ${code}`)));
    });
    const receipt = (await f.registry.get("chat:member"))!;
    await eventually(async () => Boolean((await f.registry.get("chat:member"))?.descendants.length));
    const childPid = Number(await readFile(pidPath, "utf8"));
    parent.kill("SIGKILL");
    // A replacement may arrive while its predecessor's guardian is still
    // terminating descendants. It must wait for that receipt, not a TTL.
    const replacement = await spawnNativeProcess(f.options);
    const rows = await readPosixProcessTableAsync();
    assert.ok(rows);
    assert.equal(rows.get(childPid)?.state?.startsWith("Z") ?? !rows.has(childPid), true);
    assert.equal(hasLiveCapturedPosixProcesses([receipt.provider!], () => rows), false);
    assert.equal((await f.registry.get("chat:member"))?.generation, receipt.generation + 1);
    await confirmNativeProcessClosed(replacement);
  } finally { parent.kill("SIGKILL"); await f.close(); }
});

test("failed ownership writes admit no provider input and a later recovery cannot steal a newer generation", { skip: process.platform === "win32" }, async () => {
  const f = await fixture();
  try {
    await sql(f.options.dbPath, "create trigger disk_full before insert on native_provider_processes begin select raise(abort,'SQLITE_FULL'); end;");
    await assert.rejects(spawnNativeProcess(f.options), /SQLITE_FULL/);
    assert.equal(await f.registry.get("chat:member"), undefined);
    await sql(f.options.dbPath, "drop trigger disk_full;");
    const child = await spawnNativeProcess(f.options);
    const original = (await f.registry.get("chat:member"))!;
    await confirmNativeProcessClosed(child);
    const next = await spawnNativeProcess(f.options);
    await assert.rejects(f.registry.update({ ...original, phase: "closed" }), /lease changed/);
    assert.equal((await f.registry.get("chat:member"))?.phase, "running");
    await confirmNativeProcessClosed(next);
  } finally { await f.close(); }
});

test("a registry deleted with the app's data is never made again, and the guardian still closes its provider and its session", { skip: process.platform === "win32", timeout: 20_000 }, async () => {
  const f = await fixture();
  let supervisorPid = 0;
  try {
    const child = await spawnNativeProcess(f.options);
    child.on("error", () => undefined);
    const receipt = (await f.registry.get("chat:member"))!;
    supervisorPid = receipt.supervisor.pid;
    const providerPid = receipt.provider!.pid;
    await rm(f.directory, { recursive: true });
    // Before: the closing receipt could never be stored, and the session
    // retried for ever (a guardian left running after an uninstall).
    await confirmNativeProcessClosed(child);
    assert.equal(processExists(providerPid), false, "the provider is stopped");
    assert.equal(existsSync(f.options.dbPath), false, "no empty registry is made where it was");
    await assert.rejects(f.registry.get("chat:member"), DatabaseVanishedError);
  } finally {
    if (supervisorPid && processExists(supervisorPid)) process.kill(supervisorPid, "SIGKILL");
    await rm(f.directory, { recursive: true, force: true });
  }
});

test("a lost guardian cannot be mistaken for confirmed termination or silently replaced", { skip: process.platform === "win32" }, async () => {
  const f = await fixture();
  try {
    const child = await spawnNativeProcess(f.options);
    child.on("error", () => undefined);
    const receipt = (await f.registry.get("chat:member"))!;
    process.kill(receipt.supervisor.pid, "SIGKILL");
    await assert.rejects(confirmNativeProcessClosed(child), /without a stored shutdown receipt/);
    await assert.rejects(spawnNativeProcess(f.options), /owned by another|before confirming shutdown/);
    assert.equal((await f.registry.get("chat:member"))?.generation, receipt.generation);
  } finally { await f.close(); }
});

test("a session whose app and guardian were killed together starts again once nothing they recorded runs", { skip: process.platform === "win32" }, async () => {
  // A crashed runtime under systemd takes its guardians with it: no receipt is
  // written. Without this the member could not start again until a reboot.
  const f = await fixture();
  try {
    const host = (await nativeHostIdentity())!;
    const gone = (name: string) => ({ pid: 999_990 + name.length, startedAt: `synthetic-${name}` });
    const lease = (await f.registry.acquire({ scope: "chat:member", token: "crashed", host, parent: gone("app"), supervisor: gone("guardian") }))!;
    await f.registry.update({ ...lease, phase: "running", provider: gone("provider"), descendants: [gone("tool")] });
    const child = await spawnNativeProcess(f.options);
    child.on("error", () => undefined);
    const receipt = (await f.registry.get("chat:member"))!;
    assert.equal(receipt.generation, lease.generation + 1, "the session started again");
    await confirmNativeProcessClosed(child);
  } finally { await f.close(); }
});

test("a killed session with an agent still running is not taken over", { skip: process.platform === "win32" }, async () => {
  const f = await fixture();
  // An agent the killed session left behind, still running.
  const orphan = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    const host = (await nativeHostIdentity())!;
    let row: { pid: number; startedAt: string } | undefined;
    await eventually(async () => Boolean(row = (await readPosixProcessTableAsync())?.get(orphan.pid!)));
    const gone = (name: string) => ({ pid: 999_980 + name.length, startedAt: `synthetic-${name}` });
    const lease = (await f.registry.acquire({ scope: "chat:member", token: "crashed", host, parent: gone("app"), supervisor: gone("guardian") }))!;
    await f.registry.update({ ...lease, phase: "running", provider: gone("provider"), descendants: [{ pid: row!.pid, startedAt: row!.startedAt }] });
    await assert.rejects(spawnNativeProcess(f.options), /before confirming shutdown/);
    assert.equal((await f.registry.get("chat:member"))?.generation, lease.generation);
  } finally { orphan.kill("SIGKILL"); await f.close(); }
});

test("a detached helper started while the guardian's process sample is in flight is captured before stdin closes, and does not survive", { skip: process.platform !== "darwin", timeout: 30_000 }, async () => {
  // The provider starts a helper in its own process group, then exits on
  // stdin EOF without stopping it, which reparents the helper. The guardian's
  // sample that was already running when the stop arrived does not hold the
  // helper: closing stdin on it let the helper escape every later sample.
  // Holding that sample (its ps) stopped makes the race certain.
  const provider = [
    "const { spawn } = require('node:child_process');",
    "process.stdin.setEncoding('utf8');",
    "process.stdin.once('data', () => {",
    "  const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });",
    "  process.stdout.write('helper ' + helper.pid + '\\n');",
    "});",
    "process.stdin.on('end', () => process.exit(0));"
  ].join("\n");
  const f = await fixture();
  let helper: number | undefined;
  let heldSample: number | undefined;
  try {
    const child = await spawnNativeProcess({ ...f.options, args: ["-e", provider] });
    let output = "";
    child.stdout.on("data", (data) => { output += data.toString(); });
    child.on("error", () => undefined);
    const guardian = (await f.registry.get("chat:member"))!.supervisor.pid;
    heldSample = await holdNextChildPs(guardian);
    child.stdin.write("start\n");
    await eventually(() => /helper \d+/.test(output));
    helper = Number(/helper (\d+)/.exec(output)![1]);
    const closed = confirmNativeProcessClosed(child);
    await new Promise((resolve) => setTimeout(resolve, 100));
    process.kill(heldSample, "SIGCONT");
    heldSample = undefined;
    await closed;
    await eventually(() => !processExists(helper!), 3000).catch(() => undefined);
    assert.equal(processExists(helper), false, "the helper was stopped with its provider");
  } finally {
    if (heldSample) process.kill(heldSample, "SIGCONT");
    if (helper && processExists(helper)) process.kill(helper, "SIGKILL");
    await f.close();
  }
});

/** Stops the guardian's next process sample (its ps) while it runs; the
 *  sample it returns once continued was taken before anything started since. */
async function holdNextChildPs(guardian: number): Promise<number> {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    const found = await new Promise<string>((resolve) => execFile("/usr/bin/pgrep", ["-P", String(guardian), "-x", "ps"], (_error, stdout) => resolve(stdout.trim())));
    const pid = Number(found.split(/\s+/)[0]);
    if (pid) {
      try { process.kill(pid, "SIGSTOP"); } catch { continue; }
      const state = await new Promise<string>((resolve) => execFile("/bin/ps", ["-o", "stat=", "-p", String(pid)], (_error, stdout) => resolve(stdout.trim())));
      if (state.startsWith("T")) return pid;
      try { process.kill(pid, "SIGCONT"); } catch { /* already gone */ }
    }
  }
  assert.fail("The guardian's process sample could not be held.");
}

test("a provider's process group counts as its own: a member started after the last capture keeps the lease", () => {
  const host = { machine: "a".repeat(64), boot: "a".repeat(32) };
  const lease = { scope: "s", generation: 1, token: "t", host, phase: "running" as const, descendants: [],
    supervisor: { pid: 10, startedAt: "s" }, parent: { pid: 9, startedAt: "p" }, provider: { pid: 20, startedAt: "x" } };
  const row = (pid: number, pgid: number, startedAt = `t${pid}`) => [pid, { pid, ppid: 1, pgid, startedAt, state: "S" }] as const;
  assert.equal(leaseProcessesGone(lease, host, new Map([row(21, 20)])), false, "a group member outlives its leader");
  assert.equal(leaseProcessesGone(lease, host, new Map([row(20, 20, "reused"), row(21, 20)])), true, "a reused leader's group is not followed");
  assert.equal(leaseProcessesGone(lease, host, new Map([row(22, 22)])), true);
  assert.equal(leaseProcessesGone(lease, { ...host, boot: "b".repeat(32) }, new Map()), false, "pids from another boot prove nothing");
});

test("a large final provider record drains before close and disk failure retains process ownership", { skip: process.platform === "win32" }, async () => {
  const f = await fixture();
  try {
    const bytes = 5 * 1024 * 1024;
    const child = await spawnNativeProcess({ ...f.options, args: ["-e", `process.stdin.once('data',()=>process.stdout.write('x'.repeat(${bytes}),()=>process.exit(0)))`] });
    let seen = 0;
    child.stdout.on("data", (data) => { seen += data.length; });
    child.stdin.write("go");
    await new Promise((resolve) => child.once("close", resolve));
    assert.equal(seen, bytes);
    const next = await spawnNativeProcess(f.options);
    next.on("error", () => undefined);
    await sql(f.options.dbPath, "create trigger close_full before update on native_provider_processes when new.phase='closed' begin select raise(abort,'SQLITE_FULL'); end;");
    let confirmed = false;
    const closing = confirmNativeProcessClosed(next).then(() => { confirmed = true; });
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(confirmed, false);
    assert.notEqual((await f.registry.get("chat:member"))?.phase, "closed");
    await assert.rejects(spawnNativeProcess(f.options), /owned by another/);
    await sql(f.options.dbPath, "drop trigger close_full;");
    await closing;
    assert.equal((await f.registry.get("chat:member"))?.phase, "closed");
  } finally { await f.close(); }
});

test("several sessions share a guardian while output backpressure and Stop stay scoped to one provider", { skip: process.platform === "win32" }, async () => {
  const f = await fixture();
  const children = [];
  try {
    const slow = await spawnNativeProcess({ ...f.options, scope: "slow", args: ["-e", "process.stdin.once('data',()=>process.stdout.write('x'.repeat(5*1024*1024)));process.stdin.resume()"] });
    children.push(slow);
    const live = await spawnNativeProcess({ ...f.options, scope: "live" });
    children.push(live);
    assert.equal((await f.registry.get("slow"))?.supervisor.pid, (await f.registry.get("live"))?.supervisor.pid);
    slow.stdin.write("go"); // Intentionally do not consume its large output yet.
    let received = "";
    live.stdout.on("data", (data) => { received += data.toString(); });
    live.stdin.write("INDEPENDENT_SESSION\n");
    await eventually(() => received.includes("INDEPENDENT_SESSION"));
    slow.stdout.resume();
    await confirmNativeProcessClosed(slow);
    live.stdin.write("STILL_ALIVE\n");
    await eventually(() => received.includes("STILL_ALIVE"));
    assert.equal((await f.registry.get("live"))?.phase, "running");
  } finally { await Promise.all(children.map(confirmNativeProcessClosed)); await f.close(); }
});

test("a 41 MB native input crosses bounded stdin chunks without entering the process registry", { skip: process.platform === "win32" }, async () => {
  const f = await fixture();
  let child;
  try {
    child = await spawnNativeProcess({ ...f.options, args: ["-e", "const h=require('node:crypto').createHash('sha256');process.stdin.on('data',d=>h.update(d));process.stdin.on('end',()=>process.stdout.write(h.digest('hex')))"] });
    const input = Buffer.alloc(42_047_781, 120);
    let output = "";
    child.stdout.on("data", (data) => { output += data.toString(); });
    const exited = new Promise((resolve) => child!.once("close", resolve));
    child.stdin.end(input);
    await exited;
    assert.equal(output, createHash("sha256").update(input).digest("hex"));
    assert.ok(Buffer.byteLength(JSON.stringify(await f.registry.get("chat:member"))) < 2048);
  } finally { if (child) await confirmNativeProcessClosed(child); await f.close(); }
});

test("only a different kernel boot on the same OS host proves a previous process cannot survive", async () => {
  const current = await nativeHostIdentity();
  if (process.platform === "darwin" || process.platform === "linux") assert.ok(current, "the supported native host exposes a stable OS identity");
  const previous = { machine: "a".repeat(64), boot: "11111111-1111-1111-1111-111111111111" };
  assert.equal(verifiedNativeHostReboot(previous, { ...previous }), false);
  assert.equal(verifiedNativeHostReboot(previous, { ...previous, boot: "22222222-2222-2222-2222-222222222222" }), true);
  assert.equal(verifiedNativeHostReboot(previous, { machine: "b".repeat(64), boot: "22222222-2222-2222-2222-222222222222" }), false);
  assert.equal(verifiedNativeHostReboot(previous, undefined), false);
});

test("the provider cannot start before its receipt commits, and a fast startup failure releases its session", { skip: process.platform === "win32" }, async () => {
  const f = await fixture();
  try {
    const marker = path.join(f.directory, "provider-started");
    await sql(f.options.dbPath, "create trigger admission_full before update on native_provider_processes when new.phase='running' begin select raise(abort,'SQLITE_FULL'); end;");
    await assert.rejects(spawnNativeProcess({ ...f.options, args: ["-e", `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`] }), /SQLITE_FULL/);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
    await sql(f.options.dbPath, "drop trigger admission_full;");
    await eventually(async () => (await f.registry.get("chat:member"))?.phase === "closed");
    const failed = await spawnNativeProcess({ ...f.options, command: "/bin/false", args: [] });
    await confirmNativeProcessClosed(failed);
    const next = await spawnNativeProcess(f.options);
    await confirmNativeProcessClosed(next);
    assert.equal((await f.registry.get("chat:member"))?.phase, "closed");
  } finally { await f.close(); }
});

test("synchronous and asynchronous spawn rejections close the acquired lease before another attempt", { skip: process.platform === "win32" }, async () => {
  const f = await fixture();
  try {
    for (const cwd of ["invalid\u0000directory", path.join(f.directory, "missing-directory")]) {
      await assert.rejects(spawnNativeProcess({ ...f.options, cwd }), /null bytes|ENOENT/);
      await eventually(async () => (await f.registry.get("chat:member"))?.phase === "closed");
      const next = await spawnNativeProcess(f.options);
      await confirmNativeProcessClosed(next);
    }
    assert.equal((await f.registry.get("chat:member"))?.generation, 4);
  } finally { await f.close(); }
});

test("an unreadable process sample right after the provider spawns does not refuse its start; a lasting one refuses it before any input", { skip: process.platform !== "darwin", timeout: 30_000 }, async () => {
  // While many processes are being created, `ps` can block in the kernel past
  // the reader's silence deadline; the guardian then sees no table. The hook
  // replaces the guardian's next `ps` runs after it spawns a provider gate
  // (macOS: Linux reads /proc, not `ps`).
  const f = await fixture();
  const faults = path.join(f.directory, "ps-faults.json");
  const hook = path.join(f.directory, "ps-fault-hook.js");
  await writeFile(hook, `const cp=require("node:child_process"),fs=require("node:fs");const spawn=cp.spawn;let left=0,mode="silent";
    cp.spawn=function(command,args,options){
      if(command==="/bin/sh"&&Array.isArray(args)&&args.includes("accord-native-gate")){const c=JSON.parse(fs.readFileSync(${JSON.stringify(faults)},"utf8"));left=c.count;mode=c.mode;}
      else if(command==="/bin/ps"&&left>0){left-=1;return mode==="silent"?spawn.call(this,"/bin/sleep",["30"],options):spawn.call(this,"/usr/bin/false",[],options);}
      return spawn.apply(this,arguments);};`);
  const previous = process.env.NODE_OPTIONS;
  try {
    await writeFile(faults, JSON.stringify({ mode: "silent", count: 1 }));
    process.env.NODE_OPTIONS = `--require ${JSON.stringify(hook)}`;
    const starting = spawnNativeProcess(f.options);
    if (previous === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = previous;
    const child = await starting;
    let output = "";
    child.stdout.on("data", (data) => { output += data.toString(); });
    assert.equal((await f.registry.get("chat:member"))?.provider?.pid, child.pid);
    child.stdin.write("AFTER_UNREADABLE_SAMPLE\n");
    await eventually(() => output.includes("AFTER_UNREADABLE_SAMPLE"));
    await confirmNativeProcessClosed(child);

    const marker = path.join(f.directory, "provider-started");
    await writeFile(faults, JSON.stringify({ mode: "fail", count: 10 }));
    await assert.rejects(spawnNativeProcess({ ...f.options, args: ["-e", `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`] }),
      /provider process identity could not be recorded; no native input was sent/);
    await eventually(async () => (await f.registry.get("chat:member"))?.phase === "closed", 15_000);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
    await writeFile(faults, JSON.stringify({ mode: "fail", count: 0 }));
    const next = await spawnNativeProcess(f.options);
    await confirmNativeProcessClosed(next);
  } finally {
    if (previous === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = previous;
    await f.close();
  }
});

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "accord-native-process-"));
  const dbPath = path.join(directory, "native-processes.sqlite3");
  const registry = new NativeProcessRegistry(dbPath);
  await registry.init();
  return {
    directory, registry,
    options: { scope: "chat:member", dbPath, command: process.execPath, args: ["-e", "process.stdin.pipe(process.stdout)"], env: { PATH: process.env.PATH } },
    close: async () => {
      const receipt = await registry.get("chat:member");
      if (receipt && receipt.phase !== "closed") {
        const rows = await readPosixProcessTableAsync();
        if (rows) terminateCapturedPosixProcesses([...(receipt.provider ? [receipt.provider] : []), ...receipt.descendants, receipt.supervisor], "SIGKILL", () => rows);
      }
      await rm(directory, { recursive: true, force: true });
    }
  };
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function eventually(check: () => boolean | Promise<boolean>, timeoutMs = 6000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 30)); }
  assert.fail("Condition did not become true before timeout.");
}

function sql(dbPath: string, input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile("sqlite3", ["-cmd", ".timeout 5000", dbPath], (error) => error ? reject(error) : resolve());
    child.stdin!.end(input);
  });
}

test("the host identity is read across an event-loop stall longer than its command deadline", { skip: process.platform !== "darwin" }, async () => {
  // The guardian reads it while Electron's startup holds the loop.
  const reading = nativeHostIdentity();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_500);
  const identity = await reading;
  assert.match(identity?.machine ?? "", /^[a-f0-9]{64}$/);
  assert.match(identity?.boot ?? "", /^[a-f0-9-]{32,36}$/);
});
