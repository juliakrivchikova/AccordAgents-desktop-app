import { confirmNativeProcessClosed, isSupervisedNativeProcess, nativeProcessIdentity, nativeProcessLostSupervisor } from "../../nativeProcess";
import {
  capturePosixDescendants, capturePosixDescendantsFromTable, capturePosixProcessIdentity, hasLiveCapturedPosixProcesses,
  readPosixProcessTableAsync, readPosixProcessTableSync, terminateCapturedPosixProcesses, terminateProcessTreeIfRunning,
  type CapturedPosixProcess
} from "../../processTermination";
import type { WarmAgentEntry } from "../types";
import { processExited, waitForProcessClose } from "./warmKeys";
import type { CliModules } from "../modules";

const WARM_AGENT_KILL_GRACE_MS = 1500;
const WINDOWS_WARM_AGENT_KILL_GRACE_MS = 750;
const CLAUDE_BACKGROUND_PROCESS_CAPTURE_INTERVAL_MS = 100;

// Background work now outlives the reply that started it and can run for hours
// (a dev server, a watcher). Descendants appear while a step runs or right
// after a task event; between those, a slower sample keeps the captured tree
// current without spawning `ps` ten times a second.
const CLAUDE_BACKGROUND_PROCESS_IDLE_CAPTURE_INTERVAL_MS = 2_000;

const CLAUDE_BACKGROUND_CLOSE_GRACE_MS = 3_000;

/** How long a killed member's process close is waited on for its bookkeeping. */
const KILLED_CLOSE_WAIT_MS = 5_000;

/** How often the close of a process whose supervisor was lost is tried again
 *  while it has no proof: its chat admits no new process meanwhile. */
const LOST_SUPERVISOR_CLOSE_RETRY_MS = 5_000;

/** Closes a member's CLI process and everything it started. */
export class WarmAgentClose {
  readonly closingWarmAgents = new Map<WarmAgentEntry, Promise<void>>();
  private claudeBackgroundCaptureTimer?: NodeJS.Timeout;
  private claudeBackgroundCaptureRunning = false;
  /** Overridable in tests so sampler shutdown can be observed without polling OS state. */
  private readClaudeBackgroundProcessTable = readPosixProcessTableAsync;
  /** Overridable in tests so stale root PID handling can be verified safely. */
  readPosixProcessTableForTermination = readPosixProcessTableSync;
  private claudeBackgroundCaptureLastAt = 0;
  /** Overridable in tests; see CLAUDE_BACKGROUND_CLOSE_GRACE_MS. */
  private claudeBackgroundCloseGraceMs = CLAUDE_BACKGROUND_CLOSE_GRACE_MS;
  readonly failedWarmClosures = new Set<WarmAgentEntry>();
  private readonly closeRetries = new Map<WarmAgentEntry, NodeJS.Timeout>();

  constructor(private readonly cli: Pick<CliModules, "cliRuns" | "warmAgents">) {}

  closeWarmAgent(entry: WarmAgentEntry, reason: string): Promise<void> {
    const existingClose = this.closingWarmAgents.get(entry);
    if (existingClose) {
      return existingClose;
    }
    if (entry.closed && !this.failedWarmClosures.has(entry)) {
      return Promise.resolve();
    }
    entry.closed = true;
    if (this.cli.warmAgents.entries.get(entry.key) === entry) this.cli.warmAgents.entries.delete(entry.key);
    this.cli.warmAgents.clearWarmIdleTimer(entry);
    this.maybeStopClaudeBackgroundProcessCapture();
    void this.cli.cliRuns.writeDebugLog("cli-agent-warm-closed", {
      providerKind: entry.providerKind,
      reason
    });
    const close = this.closeWarmAgentProcess(entry).then(() => {
      this.failedWarmClosures.delete(entry);
      entry.readRecords?.();
    }, error => {
      // closed prevents reuse; it is not a successful process-closure receipt.
      // Keep the entry so retries and the idle gate cannot forget its children.
      this.failedWarmClosures.add(entry);
      this.retryLostSupervisorClose(entry);
      throw error;
    }).finally(() => {
      this.closingWarmAgents.delete(entry);
    });
    this.closingWarmAgents.set(entry, close);
    return close;
  }

  /** A process whose supervisor was lost has no receipt to wait for, only
   *  proof that nothing of it runs (a process still ending, a table that
   *  could not be read): its close is tried again until that proof comes,
   *  so its chat is not held until the app restarts. */
  private retryLostSupervisorClose(entry: WarmAgentEntry): void {
    if (this.closeRetries.has(entry) || !isSupervisedNativeProcess(entry.process) || !nativeProcessLostSupervisor(entry.process)) return;
    const timer = setTimeout(() => {
      this.closeRetries.delete(entry);
      if (this.failedWarmClosures.has(entry)) void this.closeWarmAgent(entry, "lost-supervisor-retry").catch(() => undefined);
    }, LOST_SUPERVISOR_CLOSE_RETRY_MS);
    timer.unref();
    this.closeRetries.set(entry, timer);
  }

  private async closeWarmAgentProcess(entry: WarmAgentEntry): Promise<void> {
    if (isSupervisedNativeProcess(entry.process)) {
      const exitedOnItsOwn = processExited(entry.process);
      await confirmNativeProcessClosed(entry.process);
      if (exitedOnItsOwn && entry.hasLiveBackgroundWork?.()) {
        // The provider died with background work running; its supervisor saw
        // it go and cannot clean up after it. Finish what was captured live.
        terminateCapturedPosixProcesses(
          this.capturedWarmAgentDescendants(entry),
          "SIGKILL",
          this.readPosixProcessTableForTermination
        );
      }
      return;
    }
    if (entry.providerKind === "codex-cli" && process.platform !== "win32") {
      await this.closeCodexProcessTree(entry);
      return;
    }
    if (entry.process.exitCode !== null || entry.process.signalCode !== null) {
      // A detached Claude process can exit while provider-owned background work
      // remains in its process group. With no live group leader left to close
      // stdin gracefully, terminate that recorded work immediately.
      if (entry.hasLiveBackgroundWork?.()) {
        terminateCapturedPosixProcesses(
          this.capturedWarmAgentDescendants(entry),
          "SIGKILL",
          this.readPosixProcessTableForTermination
        );
        this.terminateWarmAgentRoot(entry, "SIGKILL");
      }
      return;
    }
    if (process.platform === "win32") {
      // taskkill must enumerate the tree while its root still exists; waiting
      // for stdin EOF can reparent a helper first. This synchronous forced tree
      // kill also completes before an updater-driven app exit can return.
      if (entry.hasLiveBackgroundWork?.()) {
        this.terminateWarmAgentRoot(entry, "SIGKILL");
        return;
      }
      try {
        entry.process.stdin.end();
      } catch {
        // The provider may have already closed stdin; escalation remains below.
      }
    } else if (entry.hasLiveBackgroundWork?.()) {
      // Claude kills its own background tasks when stdin closes; SIGTERM alone
      // may leave their shells running in separate process groups. Snapshot the
      // provider-owned tree before EOF reparents any survivors, then escalate
      // those exact process identities if Claude does not clean them up.
      const capturedBackgroundProcesses = this.capturedWarmAgentDescendants(entry);
      try {
        entry.process.stdin.end();
      } catch {
        // Already closed; escalation below still applies.
      }
      await waitForProcessClose(entry.process, this.claudeBackgroundCloseGraceMs);
      if (entry.process.exitCode !== null || entry.process.signalCode !== null) {
        // The provider may exit on stdin EOF without cleaning up a task that
        // ignores its own graceful shutdown. Finish every process identity
        // captured before EOF, including tasks in a separate process group.
        if (entry.hasLiveBackgroundWork?.()) {
          terminateCapturedPosixProcesses(
            capturedBackgroundProcesses,
            "SIGKILL",
            this.readPosixProcessTableForTermination
          );
          this.terminateWarmAgentRoot(entry, "SIGKILL");
        }
        return;
      }
      terminateCapturedPosixProcesses(
        capturedBackgroundProcesses,
        "SIGTERM",
        this.readPosixProcessTableForTermination
      );
      this.terminateWarmAgentRoot(entry, "SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          terminateCapturedPosixProcesses(
            capturedBackgroundProcesses,
            "SIGKILL",
            this.readPosixProcessTableForTermination
          );
          this.terminateWarmAgentRoot(entry, "SIGKILL");
          resolve();
        }, WARM_AGENT_KILL_GRACE_MS);
        timer.unref();
        entry.process.once("close", () => {
          if (hasLiveCapturedPosixProcesses(
            capturedBackgroundProcesses,
            this.readPosixProcessTableForTermination
          )) {
            return;
          }
          clearTimeout(timer);
          resolve();
        });
      });
      return;
    } else {
      // Preserve the established macOS/POSIX shutdown behavior exactly.
      this.terminateWarmAgentRoot(entry, "SIGTERM");
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (entry.process.exitCode === null && entry.process.signalCode === null) {
          this.terminateWarmAgentRoot(entry, "SIGKILL");
        }
        resolve();
      }, process.platform === "win32" ? WINDOWS_WARM_AGENT_KILL_GRACE_MS : WARM_AGENT_KILL_GRACE_MS);
      timer.unref();
      entry.process.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /**
   * The chat's main session's force stop of a member (app_chat_stop_participant;
   * the User, 2026-11-30: "just kill"): its process and every process under
   * it, by the identities the process table holds now (pid and start time,
   * never a name or a pattern), SIGTERM, then SIGKILL to what is left, then
   * closed as any process of a member is. Says how many it signalled and how
   * many are still alive after SIGKILL.
   */
  async killWarmAgent(entry: WarmAgentEntry, reason: string): Promise<{ signalled: number; survivors: number }> {
    let signalled = 0;
    let survivors = 0;
    if (process.platform === "win32") {
      if (entry.process.exitCode === null && entry.process.signalCode === null) {
        terminateProcessTreeIfRunning(entry.process, "SIGKILL");
        signalled = 1;
      }
    } else {
      const rows = await readPosixProcessTableAsync();
      const rootAlive = !processExited(entry.process);
      // An exited process's pid may already name another process: only an
      // identity recorded while it ran (its supervisor's, or captured then)
      // names it, and only what still descends from that is its own.
      const recorded = entry.processIdentity?.() ?? nativeProcessIdentity(entry.process);
      const root = recorded ?? (rootAlive && rows && entry.process.pid ? capturePosixProcessIdentity(entry.process.pid, () => rows) : undefined);
      const tree = rows
        ? capturePosixDescendantsFromTable(root?.pid, rows, entry.capturedBackgroundProcesses?.() ?? [], root)
        : this.capturedWarmAgentDescendants(entry);
      const all = [...(root && rootAlive ? [root] : []), ...tree];
      signalled = all.length;
      // No identity for its own process (the process table could not be
      // read): it is still this app's child, signalled through its handle.
      if (!root && rootAlive) {
        terminateProcessTreeIfRunning(entry.process, "SIGKILL");
        signalled += 1;
      }
      if (all.length > 0) {
        terminateCapturedPosixProcesses(all, "SIGTERM", this.readPosixProcessTableForTermination);
        if (!await this.goneWithin(all, WARM_AGENT_KILL_GRACE_MS)) {
          void this.cli.cliRuns.writeDebugLog("cli-agent-kill.escalating", { providerKind: entry.providerKind, processes: all.length });
          terminateCapturedPosixProcesses(all, "SIGKILL", this.readPosixProcessTableForTermination);
          await this.goneWithin(all, WARM_AGENT_KILL_GRACE_MS);
        }
        const after = await readPosixProcessTableAsync();
        survivors = after ? all.filter((identity) => {
          const row = after.get(identity.pid);
          return row?.startedAt === identity.startedAt && !row.state?.startsWith("Z");
        }).length : 0;
      }
    }
    void this.cli.cliRuns.writeDebugLog("cli-agent-killed", { providerKind: entry.providerKind, reason, signalled, survivors });
    // Its bookkeeping, as any member process's close does; its process is gone
    // (or nothing more can be done to it), so this is not waited on for long.
    await Promise.race([
      this.closeWarmAgent(entry, reason).catch(() => undefined),
      new Promise<void>((resolve) => { setTimeout(resolve, KILLED_CLOSE_WAIT_MS).unref(); })
    ]);
    return { signalled, survivors };
  }

  private async goneWithin(processes: CapturedPosixProcess[], timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const rows = await readPosixProcessTableAsync();
      if (rows && !hasLiveCapturedPosixProcesses(processes, () => rows)) return true;
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  capturedWarmAgentDescendants(entry: WarmAgentEntry): CapturedPosixProcess[] {
    const rootIdentity = entry.processIdentity?.();
    return capturePosixDescendants(
      rootIdentity?.pid,
      entry.capturedBackgroundProcesses?.() ?? [],
      rootIdentity,
      this.readPosixProcessTableForTermination
    );
  }

  private async closeCodexProcessTree(entry: WarmAgentEntry): Promise<void> {
    let captured = this.capturedWarmAgentDescendants(entry);
    let root = entry.processIdentity?.();
    const startedAt = Date.now();
    let escalated = false;
    let signaled = false;
    // A root close event is insufficient: detached children may still be alive.
    // Keep the turn pending until their identities disappear, including after
    // SIGKILL; never acknowledge Stop merely because a signal was sent.
    while (true) {
      const rows = await readPosixProcessTableAsync();
      if (rows) {
        const rootAlive = entry.process.exitCode === null && entry.process.signalCode === null;
        if (rootAlive) root ??= capturePosixProcessIdentity(entry.process.pid, () => rows);
        captured = capturePosixDescendantsFromTable(root?.pid, rows, captured, root);
        if (!rootAlive && !hasLiveCapturedPosixProcesses(captured, () => rows)) {
          return;
        }
        if (!signaled) {
          signaled = true;
          terminateCapturedPosixProcesses(captured, "SIGTERM", () => rows);
          this.terminateWarmAgentRoot(entry, "SIGTERM");
        }
        if (Date.now() - startedAt >= WARM_AGENT_KILL_GRACE_MS) {
          if (!escalated) {
            escalated = true;
            void this.cli.cliRuns.writeDebugLog("cli.codex-stop.escalating", { capturedProcessCount: captured.length });
          }
          terminateCapturedPosixProcesses(captured, "SIGKILL", () => rows);
          this.terminateWarmAgentRoot(entry, "SIGKILL");
        }
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
  }

  terminateWarmAgentRoot(entry: WarmAgentEntry, signal: NodeJS.Signals): void {
    if (process.platform === "win32") {
      terminateProcessTreeIfRunning(entry.process, signal);
      return;
    }
    const identity = entry.processIdentity?.();
    if (identity) {
      terminateCapturedPosixProcesses([identity], signal, this.readPosixProcessTableForTermination);
      return;
    }
    if (entry.process.exitCode === null && entry.process.signalCode === null) {
      entry.process.kill(signal);
    }
  }

  ensureClaudeBackgroundProcessCapture(): void {
    if (this.claudeBackgroundCaptureTimer) {
      return;
    }
    const capture = (): void => {
      if (this.claudeBackgroundCaptureRunning) {
        return;
      }
      const entries = Array.from(this.cli.warmAgents.entries.values()).filter((entry) => (
        !entry.closed && entry.hasLiveBackgroundWork?.() && entry.refreshCapturedBackgroundProcesses
      ));
      if (entries.length === 0) {
        this.stopClaudeBackgroundProcessCapture();
        return;
      }
      const now = Date.now();
      if (!entries.some((entry) => entry.captureUrgent?.() !== false)
        && now - this.claudeBackgroundCaptureLastAt < CLAUDE_BACKGROUND_PROCESS_IDLE_CAPTURE_INTERVAL_MS) {
        return;
      }
      this.claudeBackgroundCaptureLastAt = now;
      this.claudeBackgroundCaptureRunning = true;
      void this.readClaudeBackgroundProcessTable()
        .then((rows) => {
          if (!rows) {
            return;
          }
          for (const entry of entries) {
            if (!entry.closed && entry.hasLiveBackgroundWork?.()) {
              entry.refreshCapturedBackgroundProcesses?.(rows);
            }
          }
        })
        .finally(() => {
          this.claudeBackgroundCaptureRunning = false;
        });
    };
    capture();
    this.claudeBackgroundCaptureTimer = setInterval(capture, CLAUDE_BACKGROUND_PROCESS_CAPTURE_INTERVAL_MS);
    this.claudeBackgroundCaptureTimer.unref();
  }

  maybeStopClaudeBackgroundProcessCapture(): void {
    const hasLiveBackgroundWork = Array.from(this.cli.warmAgents.entries.values()).some((entry) => (
      !entry.closed && entry.hasLiveBackgroundWork?.()
    ));
    if (!hasLiveBackgroundWork) {
      this.stopClaudeBackgroundProcessCapture();
    }
  }

  stopClaudeBackgroundProcessCapture(): void {
    if (this.claudeBackgroundCaptureTimer) {
      clearInterval(this.claudeBackgroundCaptureTimer);
      this.claudeBackgroundCaptureTimer = undefined;
    }
  }
}
