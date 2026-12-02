import { randomUUID } from "node:crypto";
import type { ConversationKind, ParticipantConfig } from "../../../../shared/types";
import { commandEnvironment, ensureLoginShellEnvPrimed } from "../../command";
import type { ParticipantRunResult } from "../../providers";
import { errorText, failedCompact } from "../runs/outputText";
import { agentRunEnv, withAppMcpClientStatus } from "../runs/runEnvironment";
import type { CliAgentCompactResult, CliAgentRunOptions, WarmAgentEntry } from "../types";
import { warmAgentKey, warmAgentScopeKey, withoutWarm } from "../warm/warmKeys";
import type { CliModules } from "../modules";
import type { CliDependencies } from "../dependencies";
import type { AcpAgentProcess, AcpProcessLaunch } from "./acpAgentProcess";

/** What one ACP CLI brings to its runs. */
export interface AcpRunsProvider {
  /** The runtime name in debug logs: "grok-acp". */
  readonly runtime: string;
  readonly executable: "grok" | "agy";
  /** The CLI as the User reads it. */
  readonly display: string;
  launchArgs(repoPath: string | undefined, kind: ConversationKind, options: CliAgentRunOptions): string[];
  /** What decides how the member's process runs (part of its warm key): a
   *  change starts a new process that resumes the session. */
  launchKey(kind: ConversationKind, options: CliAgentRunOptions): string;
  /** Environment the CLI needs besides the member's own. */
  launchEnv?(options: CliAgentRunOptions): NodeJS.ProcessEnv | undefined;
  create(launch: AcpProcessLaunch): AcpAgentProcess;
}

/** Turns and compactions of an ACP CLI: each member keeps one live process
 *  per chat (as Codex keeps its app-server), started with the member's mode
 *  and rights and replaced, resuming the same session, when they change. A
 *  run outside a chat gets a process of its own. */
export class AcpRuns {
  constructor(
    private readonly cli: Pick<CliModules, "cliRuns" | "warmAgentClose" | "warmAgents">,
    private readonly deps: Pick<CliDependencies, "debugLogs">,
    private readonly provider: AcpRunsProvider
  ) {}

  async run(
    participant: ParticipantConfig,
    prompt: string,
    repoPath: string | undefined,
    kind: ConversationKind,
    signal: AbortSignal | undefined,
    options: CliAgentRunOptions
  ): Promise<ParticipantRunResult> {
    const warm = options.warm;
    if (!warm || kind !== "chat") {
      return this.runOnce(participant, prompt, repoPath, kind, signal, options);
    }
    const key = this.warmKey(participant, repoPath, kind, options);
    const scopeKey = warmAgentScopeKey(warm);
    // A request delivered now or User Send now steers into the running turn
    // when the ACP CLI supports it (Antigravity ACP).
    let steering = options.steerIntoRunningTurn;
    const busyOther = steering && [...this.cli.warmAgents.entries.values()]
      .find((item) => item.scopeKey === scopeKey && item.key !== key && !item.closed && (item.activeRuns ?? 0) > 0);
    if (busyOther && steering) {
      // The turn runs on a process started with other settings: not steered,
      // cut by the caller, and this one starts after it.
      steering("not-steered");
      steering = undefined;
      await busyOther.queue.catch(() => undefined);
    }
    let entry: WarmAgentEntry;
    try {
      entry = await this.liveEntry(key, scopeKey, participant, repoPath, kind, options);
    } catch (error) {
      if (steering && !signal?.aborted) steering("not-steered");
      void this.deps.debugLogs?.write("cli-agent-warm-start-failed", {
        providerKind: participant.kind, participantId: participant.id, conversationId: warm.conversationId, runtime: this.provider.runtime, error: errorText(error)
      });
      return this.cli.cliRuns.failed(participant, error);
    }
    const runNow = (target: WarmAgentEntry): Promise<ParticipantRunResult> => {
      target.setTurnOptions?.(options);
      return target.run(prompt, signal, options.onOutput, options.onSessionId, options.timeoutMs, undefined, options.onCodexServerRequest, undefined, options.images?.items);
    };
    const earlier = entry.queue;
    const admit = <T>(task: () => Promise<T>): Promise<T> => steering
      ? this.cli.warmAgents.trackWarmRun(entry, task, Promise.resolve())
      : this.cli.warmAgents.enqueueWarmRun(entry, task);
    return admit(async () => {
      this.cli.warmAgents.clearWarmIdleTimer(entry);
      const execute = async (): Promise<{ result: ParticipantRunResult; respawned: boolean }> => {
        if (!steering) return { result: await runNow(entry), respawned: false };
        const taken = await entry.steerAcp?.(prompt, signal, options.onOutput, options.onSessionId, options.timeoutMs, options.onCodexServerRequest, options.images?.items)
          .catch(() => undefined);
        const steered = taken && taken !== "after-turn" ? taken.reply : undefined;
        if (steered) {
          entry.setTurnOptions?.(options);
          options.onPromptSent?.();
        }
        if (!signal?.aborted || steered) steering(steered ? "steered" : taken === "after-turn" ? "after-turn" : "not-steered");
        if (steered) return { result: await steered, respawned: false };
        await earlier.catch(() => undefined);
        if (signal?.aborted) throw new Error(`${this.provider.executable} turn was cancelled`);
        if (entry.closed || entry.unusable || entry.process.exitCode !== null) {
          // The process closed while the earlier turn wound down: run on a
          // fresh live process (without re-steering).
          return {
            result: await this.run(participant, prompt, repoPath, kind, signal, { ...options, steerIntoRunningTurn: undefined }),
            respawned: true
          };
        }
        return { result: await runNow(entry), respawned: false };
      };
      try {
        const executed = await execute();
        if (executed.respawned) return executed.result;
        const result = withAppMcpClientStatus(executed.result, participant, options);
        if (entry.unusable || result.appMcpClientFailed) {
          if (this.cli.warmAgents.entries.get(key) === entry) this.cli.warmAgents.entries.delete(key);
          await this.cli.warmAgentClose.closeWarmAgent(entry, entry.unusable ? "unusable" : "app-mcp-unavailable");
          return result;
        }
        // A steered-out turn hands the live process to the steering run, which
        // arms the idle timer when the turn truly ends.
        if (!result.turnContinues && (entry.activeRuns ?? 0) <= 1) {
          this.cli.warmAgents.scheduleWarmIdleTimer(entry, warm.idleTimeoutMs);
        }
        return result;
      } catch (error) {
        if (entry.unusable || entry.process.exitCode !== null || (!signal?.aborted && (entry.activeRuns ?? 0) <= 1)) {
          if (this.cli.warmAgents.entries.get(key) === entry) this.cli.warmAgents.entries.delete(key);
          await this.cli.warmAgentClose.closeWarmAgent(entry, signal?.aborted ? "aborted" : "failed");
        } else if ((entry.activeRuns ?? 0) <= 1) {
          // Stopped, and the CLI said so: the process keeps the session for the next message.
          this.cli.warmAgents.scheduleWarmIdleTimer(entry, warm.idleTimeoutMs);
        }
        return this.cli.cliRuns.failed(participant, error);
      }
    });
  }

  async compact(
    participant: ParticipantConfig,
    repoPath: string | undefined,
    kind: ConversationKind,
    signal: AbortSignal | undefined,
    options: CliAgentRunOptions
  ): Promise<CliAgentCompactResult> {
    const warm = options.warm;
    let entry: WarmAgentEntry;
    let key: string | undefined;
    try {
      if (warm && kind === "chat") {
        key = this.warmKey(participant, repoPath, kind, options);
        entry = await this.liveEntry(key, warmAgentScopeKey(warm), participant, repoPath, kind, options);
      } else {
        entry = await this.spawn(`compact:${randomUUID()}`, `compact:${options.sessionId ?? participant.id}`, participant, repoPath, kind, withoutWarm(options));
      }
    } catch (error) {
      return failedCompact(participant, error);
    }
    const compact = entry.compact;
    if (!compact) return failedCompact(participant, new Error(`${this.provider.display} compaction is not available.`));
    return this.cli.warmAgents.enqueueWarmRun(entry, async () => {
      this.cli.warmAgents.clearWarmIdleTimer(entry);
      entry.setTurnOptions?.(options);
      try {
        const result = await compact(options.compactInstructions, signal, options.onSessionId);
        if (warm && key) this.cli.warmAgents.scheduleWarmIdleTimer(entry, warm.idleTimeoutMs);
        else await this.cli.warmAgentClose.closeWarmAgent(entry, "compact-complete");
        return result;
      } catch (error) {
        if (key) this.cli.warmAgents.entries.delete(key);
        await this.cli.warmAgentClose.closeWarmAgent(entry, signal?.aborted ? "aborted" : "failed");
        return failedCompact(participant, error);
      }
    });
  }

  /** The member's process key: its warm key plus the launch the CLI reads
   *  only when it starts. */
  private warmKey(participant: ParticipantConfig, repoPath: string | undefined, kind: ConversationKind, options: CliAgentRunOptions): string {
    const base = JSON.parse(warmAgentKey(participant, repoPath, kind, options)) as Record<string, unknown>;
    return JSON.stringify({ ...base, acpLaunch: this.provider.launchKey(kind, options) });
  }

  /** The member's live process for these settings: the one running, or a new
   *  one once any other process of the member has closed. */
  private async liveEntry(
    key: string,
    scopeKey: string,
    participant: ParticipantConfig,
    repoPath: string | undefined,
    kind: ConversationKind,
    options: CliAgentRunOptions
  ): Promise<WarmAgentEntry> {
    if (this.cli.cliRuns.nativeAdmissionsFenced || this.cli.warmAgents.warmShutdown || (options.warm && this.cli.warmAgents.conversationClosing(options.warm.conversationId))) {
      throw new Error("Native sessions are shutting down; this command did not start.");
    }
    const finishPreparation = this.cli.warmAgents.beginWarmPreparation(key);
    try {
      await this.cli.warmAgents.closeStaleWarmAgents(scopeKey, key);
      const existing = this.cli.warmAgents.entries.get(key);
      if (existing && !existing.closed && !existing.unusable && existing.process.exitCode === null) return existing;
      if (existing) {
        this.cli.warmAgents.entries.delete(key);
        await this.cli.warmAgentClose.closeWarmAgent(existing, existing.unusable ? "unusable" : "stale");
      }
      const entry = await this.cli.warmAgents.createTrackedWarmAgent(key, () => this.spawn(key, scopeKey, participant, repoPath, kind, options), options.agentEnvGeneration);
      void this.deps.debugLogs?.write("cli-agent-warm-started", {
        providerKind: participant.kind, participantId: participant.id, conversationId: options.warm?.conversationId, runtime: this.provider.runtime
      });
      return entry;
    } finally {
      finishPreparation();
    }
  }

  private async spawn(
    key: string,
    scopeKey: string,
    participant: ParticipantConfig,
    repoPath: string | undefined,
    kind: ConversationKind,
    options: CliAgentRunOptions
  ): Promise<WarmAgentEntry> {
    await ensureLoginShellEnvPrimed();
    const executable = await this.cli.cliRuns.providerExecutableForRun(this.provider.executable, options);
    const child = await this.cli.warmAgents.spawnResidentProcess(scopeKey, executable, this.provider.launchArgs(repoPath, kind, options), {
      cwd: repoPath,
      env: commandEnvironment({ ...agentRunEnv(options), ...this.provider.launchEnv?.(options) }),
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"]
    });
    // A turn's pictures go with that turn (entry.run): the process does not keep them.
    return this.provider.create({
      cli: this.cli, debugLogs: this.deps.debugLogs, child, key, scopeKey, participant, repoPath, kind, options: { ...options, images: undefined }
    }).start();
  }

  /** A run outside a chat (a legacy review): one process for the one turn. */
  private async runOnce(
    participant: ParticipantConfig,
    prompt: string,
    repoPath: string | undefined,
    kind: ConversationKind,
    signal: AbortSignal | undefined,
    options: CliAgentRunOptions
  ): Promise<ParticipantRunResult> {
    let entry: WarmAgentEntry | undefined;
    try {
      entry = await this.spawn(`once:${randomUUID()}`, `once:${participant.id}`, participant, repoPath, kind, withoutWarm(options));
      return withAppMcpClientStatus(
        await entry.run(prompt, signal, options.onOutput, options.onSessionId, options.timeoutMs, undefined, options.onCodexServerRequest, undefined, options.images?.items),
        participant,
        options
      );
    } catch (error) {
      return this.cli.cliRuns.failed(participant, error);
    } finally {
      if (entry) await this.cli.warmAgentClose.closeWarmAgent(entry, "one-shot-complete");
    }
  }
}
