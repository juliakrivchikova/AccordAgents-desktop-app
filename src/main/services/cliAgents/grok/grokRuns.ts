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
import { GrokAcpProcess } from "./grokAcpProcess";
import { grokLaunchArgs, grokLaunchKey } from "./grokLaunch";

/** Grok Build turns and compactions: each member keeps one live `grok agent
 *  stdio` process per chat (as Codex keeps its app-server), started with the
 *  member's mode and rights and replaced, resuming the same session, when
 *  they change. A run outside a chat gets a process of its own. */
export class GrokRuns {
  constructor(
    private readonly cli: Pick<CliModules, "cliRuns" | "warmAgentClose" | "warmAgents">,
    private readonly deps: Pick<CliDependencies, "debugLogs">
  ) {}

  async runGrok(
    participant: ParticipantConfig,
    prompt: string,
    repoPath: string | undefined,
    kind: ConversationKind,
    signal?: AbortSignal,
    options: CliAgentRunOptions = {}
  ): Promise<ParticipantRunResult> {
    if (options.nativeGoal) {
      return this.cli.cliRuns.failed(participant, new Error("Grok's /goal is not available from the app yet."));
    }
    if (options.forkFromSessionId) {
      return { ...this.cli.cliRuns.failed(participant, new Error("Grok sessions cannot be copied from the app yet.")), forkCopyFailed: true };
    }
    const warm = options.warm;
    if (!warm || kind !== "chat") {
      return this.runOnce(participant, prompt, repoPath, kind, signal, options);
    }
    const key = grokWarmKey(participant, repoPath, kind, options);
    const scopeKey = warmAgentScopeKey(warm);
    let entry: WarmAgentEntry;
    try {
      entry = await this.liveEntry(key, scopeKey, participant, repoPath, kind, options);
    } catch (error) {
      void this.deps.debugLogs?.write("cli-agent-warm-start-failed", {
        providerKind: participant.kind, participantId: participant.id, conversationId: warm.conversationId, runtime: "grok-acp", error: errorText(error)
      });
      return this.cli.cliRuns.failed(participant, error);
    }
    return this.cli.warmAgents.enqueueWarmRun(entry, async () => {
      this.cli.warmAgents.clearWarmIdleTimer(entry);
      try {
        const result = withAppMcpClientStatus(
          await entry.run(prompt, signal, options.onOutput, options.onSessionId, options.timeoutMs, undefined, options.onCodexServerRequest, undefined, options.images?.items),
          participant,
          options
        );
        if (entry.unusable || result.appMcpClientFailed) {
          this.cli.warmAgents.entries.delete(key);
          await this.cli.warmAgentClose.closeWarmAgent(entry, entry.unusable ? "unusable" : "app-mcp-unavailable");
          return result;
        }
        this.cli.warmAgents.scheduleWarmIdleTimer(entry, warm.idleTimeoutMs);
        return result;
      } catch (error) {
        if (entry.unusable || entry.process.exitCode !== null || !signal?.aborted) {
          this.cli.warmAgents.entries.delete(key);
          await this.cli.warmAgentClose.closeWarmAgent(entry, signal?.aborted ? "aborted" : "failed");
        } else {
          // Stopped, and Grok said so: the process keeps the session for the next message.
          this.cli.warmAgents.scheduleWarmIdleTimer(entry, warm.idleTimeoutMs);
        }
        return this.cli.cliRuns.failed(participant, error);
      }
    });
  }

  async compactGrokSession(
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
        key = grokWarmKey(participant, repoPath, kind, options);
        entry = await this.liveEntry(key, warmAgentScopeKey(warm), participant, repoPath, kind, options);
      } else {
        entry = await this.spawn(`compact:${randomUUID()}`, `compact:${options.sessionId ?? participant.id}`, participant, repoPath, kind, withoutWarm(options));
      }
    } catch (error) {
      return failedCompact(participant, error);
    }
    const compact = entry.compact;
    if (!compact) return failedCompact(participant, new Error("Grok compaction is not available."));
    return this.cli.warmAgents.enqueueWarmRun(entry, async () => {
      this.cli.warmAgents.clearWarmIdleTimer(entry);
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
        providerKind: participant.kind, participantId: participant.id, conversationId: options.warm?.conversationId, runtime: "grok-acp"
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
    const executable = await this.cli.cliRuns.providerExecutableForRun("grok", options);
    const child = await this.cli.warmAgents.spawnResidentProcess(scopeKey, executable, grokLaunchArgs(kind, options), {
      cwd: repoPath,
      env: commandEnvironment(agentRunEnv(options)),
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"]
    });
    return new GrokAcpProcess({
      cli: this.cli, debugLogs: this.deps.debugLogs, child, key, scopeKey, participant, repoPath, kind, options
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

/** A member's process key: its warm key plus the launch flags its mode and
 *  rights give, which Grok reads only when it starts. */
function grokWarmKey(participant: ParticipantConfig, repoPath: string | undefined, kind: ConversationKind, options: CliAgentRunOptions): string {
  const base = JSON.parse(warmAgentKey(participant, repoPath, kind, options)) as Record<string, unknown>;
  return JSON.stringify({ ...base, grokLaunch: grokLaunchKey(kind, options) });
}
