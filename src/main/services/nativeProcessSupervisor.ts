/** The provider's parent survives an app crash long enough to terminate and
 * verify its process tree. One bounded IPC channel carries each session's
 * stdio and ownership messages. This file is a separate executable. */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { Writable, type Duplex } from "node:stream";
import { isDatabaseVanished } from "./databaseFileGuard";
import { endLeaseProcesses } from "./nativeExecutorRecovery";
import { leaseProcesses, NativeProcessRegistry, openLeaseState, type NativeProcessLease } from "./nativeProcessRegistry";
import { openMachinePowerStore } from "./machinePowerStore";
import { nativeHostIdentity, verifiedNativeHostReboot, type NativeHostIdentity } from "./nativeHostIdentity";
import {
  captureProcessAndParent, capturePosixProcessIdentity, hasLiveCapturedPosixProcesses,
  readPosixProcessTableAsync, terminateCapturedPosixProcesses,
  type CapturedPosixProcess, type PosixProcessRow
} from "./processTermination";

export interface NativeSupervisorStart {
  type: "start";
  id: string;
  scope: string;
  dbPath: string;
  sqliteExecutable: string;
  command: string;
  args: string[];
  cwd?: string;
  electronRunAsNode?: string;
  endInputWithoutStopping?: boolean;
  maintenancePowerDbPath?: string;
  env: NodeJS.ProcessEnv;
}

interface SessionIO {
  stdout: Writable;
  stderr: Writable;
  stop: () => void;
  stopRequested: boolean;
  input?: (data: Buffer, sequence: number) => void;
  inputEnd?: () => void;
  resumeOutput(stream: string, sequence: number): void;
  report(message: object): Promise<void>;
}

export /** How long a guardian keeps trying to release its power hold after closure
 *  is already durable. Past this the hold is left for recovery to release,
 *  because a guardian that never exits is a machine that never sleeps. */
const MAINTENANCE_RELEASE_RETRY_MS = 30_000;
const PROVIDER_IDENTITY_ATTEMPTS = 5;
const PROVIDER_IDENTITY_RETRY_MS = 250;
/** The app waits 35 s for a session's "ready" (nativeProcess.ts), counted from
 *  before this guardian even starts. A provider identity retry begins only
 *  this long into the session's start, leaving its read (8 s at most,
 *  PROCESS_TABLE_MAX_MS), the receipt write and the gate room in that window. */
const PROVIDER_IDENTITY_DEADLINE_MS = 22_000;

/** The gate: a tiny shell waits for a private fixed line, then exec replaces
 *  it without changing pid/start identity. No provider can exit or spawn work
 *  before its identity is recorded.
 *
 *  Before the exec it leaves a watchdog in the provider's process group, the
 *  only process kept per session. It holds the gate open; the gate closes
 *  when this supervisor closes it once the provider has exited, or when this
 *  supervisor dies, however it dies: then the watchdog ends the provider's
 *  group, SIGTERM and SIGKILL 2 s later, so no CLI works on with nobody
 *  reading it. A process cannot act after its own SIGKILL, and macOS has no
 *  parent-death signal; the kernel's end of the gate is the one signal left.
 *  2026-12-07: macOS quit every instance of the app at once (Quit & Reopen
 *  after a privacy permission changed); the supervisors went without closing
 *  anything, and three Claude Code members edited files for minutes. */
const GATE_SCRIPT = [
  'IFS= read -r gate <&3 && [ "$gate" = accord-native-start ] || exit 1',
  '( trap "" TERM; exec </dev/null >/dev/null 2>&1',
  '  while IFS= read -r line <&3; do :; done',
  '  kill -0 $$ 2>/dev/null || exit 0',
  '  kill -TERM -$$ 2>/dev/null',
  '  n=0; while [ $n -lt 20 ] && kill -0 $$ 2>/dev/null; do sleep 0.1; n=$((n + 1)); done',
  '  kill -KILL -$$ 2>/dev/null ) &',
  'exec 3<&- && exec "$@"'
].join("\n");

async function supervise(config: NativeSupervisorStart, io: SessionIO): Promise<void> {
  const identityDeadline = Date.now() + PROVIDER_IDENTITY_DEADLINE_MS;
  const owner = await captureProcessAndParent(processTable);
  if (!owner || !process.connected) throw new Error("The native supervisor cannot establish its process owner.");
  const { self: supervisor, parent } = owner;
  const registry = new NativeProcessRegistry(config.dbPath, config.sqliteExecutable);
  await registry.makeFolder(0o700);
  await registry.init();
  // One unreadable sample must not refuse every later session of this guardian.
  const host = await hostIdentity ?? await (hostIdentity = nativeHostIdentity());
  if (!host) throw new Error("The OS host and boot identities are unavailable; native process ownership cannot be established.");
  await awaitPreviousSupervisor(registry, config.scope, host, parent);
  const acquired = await registry.acquire({ scope: config.scope, token: randomUUID(), supervisor, parent, host, launchGate: 1 });
  if (!acquired) throw new Error("This participant session already has a native executor.");
  let lease: NativeProcessLease = acquired;
  let stopping = !process.connected || io.stopRequested;
  let stoppedAt = stopping ? Date.now() : undefined;
  let child: ChildProcessWithoutNullStreams | undefined;
  let spawnError: Error | undefined;
  let gate: Duplex | undefined;
  let gateOpened = false;
  let stdinClosed = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  const power = config.maintenancePowerDbPath ? openMachinePowerStore(config.maintenancePowerDbPath, config.sqliteExecutable) : undefined;
  const stop = (): void => {
    io.stopRequested = true;
    if (!stopping) { stopping = true; stoppedAt = Date.now(); }
    if (!gateOpened) gate?.end();
    if (!process.connected && child) {
      child.stdout.unpipe(io.stdout); child.stdout.resume();
      child.stderr.unpipe(io.stderr); child.stderr.resume();
      io.stdout.destroy(); io.stderr.destroy();
    }
  };
  io.stop = stop;
  io.stdout.on("error", stop);
  io.stderr.on("error", stop);
  if (!process.connected || io.stopRequested) stop();
  if (!stopping) {
    try {
      // The guardian already owns a durable native receipt. Its power hold can
      // therefore never be left with an ambiguous "not launched yet" owner.
      // A stop that won the race refuses this hold before any shell is spawned.
      if (power && !await power.acquireGuardedMaintenance({ leaseId: config.scope, scope: config.scope,
        owner: supervisor, host, registryPath: config.dbPath })) {
        throw new Error("The machine is already stopping; maintenance was not started.");
      }
      if (!process.connected || io.stopRequested) throw new Error("The maintenance controller disconnected before admission.");
      const env = { ...config.env };
      if (config.electronRunAsNode === undefined) delete env.ELECTRON_RUN_AS_NODE;
      else env.ELECTRON_RUN_AS_NODE = config.electronRunAsNode;
      child = spawn("/bin/sh", ["-c", GATE_SCRIPT, "accord-native-gate", config.command, ...config.args],
        { cwd: config.cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe", "pipe"] }) as ChildProcessWithoutNullStreams;
      gate = child.stdio[3] as Duplex;
      gate.on("error", stop); gate.resume();
      child.on("error", (error) => { spawnError = error; void io.report({ type: "error", message: error.message }); stop(); });
      child.stdin.on("error", stop);
      // The provider is gone: its watchdog goes too (GATE_SCRIPT).
      child.once("exit", (code, signal) => { exitCode = code; exitSignal = signal; gate?.destroy(); stop(); });
      child.stdout.pipe(io.stdout, { end: false });
      child.stderr.pipe(io.stderr, { end: false });
      // A spawn that got no pid (missing cwd, EAGAIN) reports its cause on
      // Node's next tick; that cause, not a missing identity, is the error.
      if (!child.pid) throw (await once(child, "error"))[0] as Error;
      // No input can reach the provider before the ownership receipt commits.
      const provider = await captureProviderIdentity(child, () => stopping, identityDeadline);
      // Without an identity after a Stop (or the shell's exit, which stops),
      // nothing ran: the closure loop below reports the close.
      if (!provider && !stopping) {
        throw new Error("The provider process identity could not be recorded; no native input was sent.");
      }
      if (provider) {
        lease = { ...lease, phase: "running", provider };
        await registry.update(lease);
      }
      if (provider && !stopping) {
        gateOpened = true;
        // Written, not ended: the gate stays open while the provider runs.
        await new Promise<void>((resolve, reject) => gate!.write("accord-native-start\n", (error?: Error | null) => error ? reject(error) : resolve()));
        io.input = (data, sequence) => {
          if (!child || stopping) { void io.report({ type: "inputAck", sequence, error: "The native process is closing." }); return; }
          child.stdin.write(data, (error) => { void io.report({ type: "inputAck", sequence, ...(error ? { error: error.message } : {}) }); });
        };
        io.inputEnd = () => {
          if (!config.endInputWithoutStopping) return;
          stdinClosed = true;
          child?.stdin.end();
        };
        void io.report({ type: "ready", provider, generation: lease.generation });
      }
    } catch (error) {
      // Once acquired, every startup failure must pass through the same
      // verified closure loop. Before the gate opens, EOF admits no provider;
      // afterwards the recorded identity fences termination and retry.
      stop();
      // The error listener already reported a failed spawn.
      if (error !== spawnError) void io.report({ type: "error", message: text(error) });
    }
  }
  let lastError = "";
  // A failed ps / disk write is not proof of termination. Keep the guardian and
  // its exclusive lease alive until a fresh observation and receipt succeed.
  while (true) {
    // Only a sample begun after the stop is known to hold every process the
    // provider started before it; one in flight when the stop arrived may not.
    const sampledAfterStop = stopping;
    const currentRows = await processTable(stopping);
    if (!currentRows) { await delay(100); continue; }
    const captured = captureOwned(lease, currentRows);
    const next: NativeProcessLease = { ...lease, descendants: captured };
    try {
      const changed = JSON.stringify(next.descendants) !== JSON.stringify(lease.descendants);
      lease = next;
      if (changed) await registry.update(lease);
      const providerAlive = Boolean(child?.pid && child.exitCode === null && child.signalCode === null) ||
        Boolean(lease.provider && hasLiveCapturedPosixProcesses([lease.provider], () => currentRows));
      if (stopping) {
        const identities = [...(lease.provider ? [lease.provider] : []), ...captured];
        // Closing stdin can make Claude exit and reparent a detached helper.
        // Snapshot and store that helper's identity while its parent exists:
        // a sample taken before the stop can miss a helper started since, which
        // then escaped every later sample once its parent was gone.
        if (!stdinClosed) {
          if (!sampledAfterStop) continue;
          stdinClosed = true; child?.stdin.end();
        }
        if (!providerAlive && !hasLiveCapturedPosixProcesses(captured, () => currentRows)) {
          if (process.connected && child) {
            // Native exit can precede pipe drainage. Preserve a large final
            // provider record before publishing its close to the CLI parser.
            if ((!child.stdout.readableEnded && !child.stdout.destroyed) || (!child.stderr.readableEnded && !child.stderr.destroyed)) {
              await new Promise<void>((resolve) => child!.once("close", () => resolve()));
            }
            await Promise.all([flush(io.stdout), flush(io.stderr)]);
          }
          await registry.update({ ...lease, phase: "closed", shutdownReason: "processes-gone" }).catch((error: unknown) => {
            // The registry was deleted with the app's data (an uninstall, the
            // profile folder removed): no receipt can be kept there, and no
            // later start reads one. The processes are gone, so the guardian
            // ends instead of waiting for a disk that will not come back.
            if (!isDatabaseVanished(error)) throw error;
          });
          // Closure is durable first. A disk outage here keeps the power hold,
          // and retrying cleanup never re-executes work.
          //
          // The retry is bounded: the closure receipt is already stored, so a
          // store that stays unreadable is released by the next runtime's
          // maintenance recovery from that receipt. Retrying here forever
          // would leave a guardian process alive for the rest of the host's
          // life — an idle machine that can never be stopped again, which is
          // the opposite of what holding the lease is for.
          if (power) {
            const until = Date.now() + MAINTENANCE_RELEASE_RETRY_MS;
            for (;;) {
              try { await power.releaseMaintenance(config.scope, host.boot); break; }
              catch (error) {
                await io.report({ type: "error", message: text(error) });
                if (Date.now() >= until) {
                  await io.report({ type: "error", message: "The maintenance power hold could not be released; it stays held until this machine's next start recovers it from the stored closure." });
                  break;
                }
                await delay(500);
              }
            }
          }
          await io.report({ type: "closed", exitCode, signal: exitSignal });
          child?.stdout.unpipe(io.stdout);
          child?.stderr.unpipe(io.stderr);
          return;
        }
        const elapsed = Date.now() - (stoppedAt ?? Date.now());
        if (elapsed >= 300) terminateCapturedPosixProcesses(identities, elapsed >= 1800 ? "SIGKILL" : "SIGTERM", () => currentRows);
      }
      lastError = "";
    } catch (error) {
      stop();
      const message = text(error);
      if (message !== lastError) { void io.report({ type: "error", message }); lastError = message; }
      // Stop native work even when the disk is full; the old receipt remains
      // owned until the final close receipt can be committed.
      terminateCapturedPosixProcesses([...(lease.provider ? [lease.provider] : []), ...captured], "SIGKILL", () => currentRows);
    }
    await delay(stopping ? 50 : 250);
  }
}

async function awaitPreviousSupervisor(registry: NativeProcessRegistry, scope: string, host: NativeHostIdentity, owner: CapturedPosixProcess): Promise<void> {
  const previous = await registry.get(scope);
  if (!previous || previous.phase === "closed") return;
  if (verifiedNativeHostReboot(previous.host, host)) {
    // A new kernel boot on this same host proves no old native process can
    // survive. It does not prove what a command did before the reboot.
    await registry.update({ ...previous, phase: "closed", shutdownReason: "host-rebooted" });
    return;
  }
  if (previous.host && (previous.host.machine !== host.machine || previous.host.boot !== host.boot)) {
    throw new Error("The previous executor belongs to an unverified host/boot; its process ids cannot be used for recovery.");
  }
  const rows = await processTable(true);
  if (!rows) throw new Error("The previous native executor cannot be inspected.");
  const state = openLeaseState(previous, host, owner, rows);
  switch (state) {
    // processes-gone: the app and its supervisor were killed together before
    // a receipt could be written (a crashed runtime under systemd takes its
    // whole service with it), and nothing they recorded is still running.
    // That is the supervisor's own closure proof.
    case "never-started":
    case "processes-gone":
      await registry.update({ ...previous, phase: "closed", shutdownReason: state });
      return;
    case "other-instance":
      throw new Error("This participant session is owned by another running app instance.");
    case "own-executor":
      throw new Error("This participant session already has a native executor.");
    case "unverified":
      throw new Error("The previous native supervisor disappeared before confirming shutdown; a new executor cannot be started safely.");
    case "orphaned":
      return endOrphanedLease(registry, previous, host);
    case "closing":
      return awaitPreviousClosure(registry, previous);
    default: {
      const unknown: never = state;
      throw new Error(`Unknown native lease state: ${String(unknown)}`);
    }
  }
}

/** Its supervisor died without closing it and what it recorded still runs,
 *  with nobody reading it: those exact processes end before a new executor
 *  drives the same CLI session. */
async function endOrphanedLease(registry: NativeProcessRegistry, previous: NativeProcessLease, host: NativeHostIdentity): Promise<void> {
  const { gone } = await endLeaseProcesses(previous, host, () => processTable(true));
  if (!gone) throw new Error("The previous native supervisor disappeared and processes it started did not stop; a new executor cannot be started safely.");
  try {
    await registry.update({ ...previous, phase: "closed", shutdownReason: "orphans-terminated" });
  } catch (error) {
    // Another start closed it (or took the session) meanwhile.
    const current = await registry.get(previous.scope);
    if (current?.token === previous.token && current.phase !== "closed") throw error;
  }
}

async function awaitPreviousClosure(registry: NativeProcessRegistry, previous: NativeProcessLease): Promise<void> {
  // Signal this one supervisor, never its group or any unrelated process. It
  // remains responsible for its provider tree and the final durable receipt.
  process.kill(previous.supervisor.pid, "SIGTERM");
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const current = await registry.get(previous.scope);
    if (current?.token !== previous.token) throw new Error("Another app instance recovered this native executor.");
    if (current.phase === "closed") return;
    await delay(100);
  }
  throw new Error("The previous native executor has not confirmed shutdown yet.");
}

/** The gate shell can neither exit nor start work before its gate opens, so it
 *  is in every table read meanwhile. While many processes are being created
 *  (test suites, builds), `ps` can block in the kernel past the reader's
 *  silence deadline, and the sample comes back unreadable: one such sample
 *  refused a member's start. Sample again, fresh, a bounded number of times,
 *  as the owner capture does, and only inside the app's start window; a Stop
 *  ends it before the next attempt.
 *  A sample counts only while the shell is unreaped, so its pid cannot name
 *  a process that reused it. */
async function captureProviderIdentity(
  child: ChildProcessWithoutNullStreams, stopped: () => boolean, deadline: number
): Promise<CapturedPosixProcess | undefined> {
  const exited = (): boolean => child.exitCode !== null || child.signalCode !== null;
  for (let attempt = 0; attempt < PROVIDER_IDENTITY_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      const wait = PROVIDER_IDENTITY_RETRY_MS * attempt;
      if (Date.now() + wait >= deadline) return undefined;
      await delay(wait);
    }
    if (stopped() || exited()) return undefined;
    const rows = await processTable(true);
    if (exited()) return undefined;
    const provider = capturePosixProcessIdentity(child.pid, () => rows);
    if (provider) return provider;
  }
  return undefined;
}

/** What its provider started (leaseProcesses), followed through its process
 *  group after a shell exits before the next sample, reparenting its child. */
function captureOwned(lease: NativeProcessLease, rows: Map<number, PosixProcessRow>): CapturedPosixProcess[] {
  const provider = lease.provider;
  return leaseProcesses(lease, rows, true).owned.filter((item) => item.pid !== provider?.pid || item.startedAt !== provider.startedAt);
}

function text(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function delay(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }
function flush(stream: Writable): Promise<void> {
  return new Promise((resolve) => { if (stream.destroyed) resolve(); else stream.write("", () => resolve()); });
}

// All resident sessions share one guardian and one bounded ps sample. No
// per-token persistence and no additional Node process for each participant.
let cachedTable: Awaited<ReturnType<typeof readPosixProcessTableAsync>>;
let hostIdentity = nativeHostIdentity();
let tableAt = 0;
let readingTable: ReturnType<typeof readPosixProcessTableAsync> | undefined;
function processTable(fresh = false): ReturnType<typeof readPosixProcessTableAsync> {
  if (!fresh && cachedTable && Date.now() - tableAt < 200) return Promise.resolve(cachedTable);
  if (readingTable && !fresh) return readingTable;
  const reading = readPosixProcessTableAsync().then((rows) => { cachedTable = rows; tableAt = Date.now(); return rows; });
  readingTable = reading;
  void reading.finally(() => { if (readingTable === reading) readingTable = undefined; });
  return reading;
}

export function runNativeProcessSupervisor(): void {
  const sessions = new Map<string, SessionIO>();
  const send = (id: string, message: object): Promise<void> => new Promise((resolve, reject) => {
    if (!process.connected) { resolve(); return; }
    process.send?.({ id, ...message }, (error) => error ? reject(error) : resolve());
  });
  const stopAll = (): void => {
    for (const io of sessions.values()) io.stop();
    if (!process.connected && sessions.size === 0) process.exit(0);
  };
  process.on("disconnect", stopAll);
  process.on("SIGTERM", stopAll);
  process.on("SIGINT", stopAll);
  process.on("message", (message: NativeSupervisorStart & { stream?: string; sequence?: number; data?: Buffer }) => {
    const existing = sessions.get(message.id);
    if (message.type !== "start") {
      if ((message.type as string) === "stop") existing?.stop();
      else if ((message.type as string) === "inputEnd") existing?.inputEnd?.();
      else if ((message.type as string) === "input" && message.data && typeof message.sequence === "number") existing?.input?.(message.data, message.sequence);
      else if ((message.type as string) === "outputAck" && message.stream && typeof message.sequence === "number") existing?.resumeOutput(message.stream, message.sequence);
      return;
    }
    if (existing) return;
    const pending = new Map<string, (error?: Error | null) => void>();
    let sequence = 0;
    const output = (stream: string): Writable => new Writable({
      highWaterMark: 64 * 1024,
      write(data: Buffer, _encoding, callback) {
        const number = ++sequence;
        pending.set(`${stream}:${number}`, callback);
        void send(message.id, { type: "data", stream, sequence: number, data }).catch((error: Error) => {
          if (pending.delete(`${stream}:${number}`)) callback(error);
        });
      },
      destroy(error, callback) {
        for (const [key, done] of pending) if (key.startsWith(`${stream}:`)) { pending.delete(key); done(error ?? new Error("The app disconnected.")); }
        callback(error);
      }
    });
    const io: SessionIO = {
      stdout: output("stdout"), stderr: output("stderr"),
      stopRequested: false,
      stop: () => { io.stopRequested = true; },
      resumeOutput(stream, number) { const key = `${stream}:${number}`; const callback = pending.get(key); pending.delete(key); callback?.(); },
      report: (value) => send(message.id, value).catch(() => undefined)
    };
    sessions.set(message.id, io);
    void supervise(message, io).catch(async (error) => {
      await io.report({ type: "error", message: text(error) });
      await io.report({ type: "abandoned" });
    }).finally(() => {
      sessions.delete(message.id);
      io.stdout.destroy(); io.stderr.destroy();
      if (!process.connected && sessions.size === 0) process.exit(0);
    });
    // The async bootstrap installs its stop callback before it spawns. A
    // disconnect during its disk/identity reads must remain observable there.
  });
}

if (require.main === module) runNativeProcessSupervisor();
