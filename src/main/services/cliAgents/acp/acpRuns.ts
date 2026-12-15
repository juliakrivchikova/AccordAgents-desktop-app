import { randomUUID } from "node:crypto";
import type { AgentContextUsage, ConversationKind, ParticipantConfig } from "../../../../shared/types";
import { commandEnvironment, ensureLoginShellEnvPrimed } from "../../command";
import type { ParticipantRunResult } from "../../providers";
import { errorText, failedCompact } from "../runs/outputText";
import { agentRunEnv, withAppMcpClientStatus } from "../runs/runEnvironment";
import type { CliAgentCompactResult, CliAgentRunOptions, WarmAgentEntry } from "../types";
import { processExited, warmAgentKey, warmAgentScopeKey, withoutWarm } from "../warm/warmKeys";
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
    // A request delivered now goes into the turn that runs, for a CLI that
    // takes a message mid-turn (WarmAgentEntry.steer).
    let steering = options.steerIntoRunningTurn;
    const busyOther = steering && [...this.cli.warmAgents.entries.values()]
      .find((item) => item.scopeKey === scopeKey && item.key !== key && !item.closed && (item.activeRuns ?? 0) > 0);
    if (busyOther && steering) {
      // The turn runs on a process started with other settings: it is not
      // taken there, it is cut (the caller does), and this one starts after it.
      void this.deps.debugLogs?.write("cli-agent-steer-other-process", {
        providerKind: participant.kind, participantId: participant.id, conversationId: warm.conversationId, differs: differingKeyFields(busyOther.key, key)
      });
      steering("not-steered");
      steering = undefined;
      await busyOther.queue.catch(() => undefined);
    }
    let entry: WarmAgentEntry;
    try {
      entry = await this.liveEntry(key, scopeKey, participant, repoPath, kind, options);
    } catch (error) {
      void this.deps.debugLogs?.write("cli-agent-warm-start-failed", {
        providerKind: participant.kind, participantId: participant.id, conversationId: warm.conversationId, runtime: this.provider.runtime, error: errorText(error)
      });
      return this.cli.cliRuns.failed(participant, error);
    }
    const live = entry;
    const runNow = async (): Promise<ParticipantRunResult> => {
      live.setTurnOptions?.(options);
      // Its member's skills changed since it read them (Grok): loaded first.
      await this.cli.warmAgents.loadPlugins(live, signal, options.memberSkillsDir);
      return live.run(prompt, signal, options.onOutput, options.onSessionId, options.timeoutMs, undefined, options.onCodexServerRequest, undefined, options.images?.items);
    };
    // Into the turn that runs, not behind it; with nothing to take it, it
    // runs as soon as that turn ends.
    const earlier = live.queue;
    const reply = async (): Promise<ParticipantRunResult> => {
      if (!steering) return runNow();
      const taken = await live.steer?.(prompt, signal, options.onOutput, options.onSessionId, options.timeoutMs, options.onCodexServerRequest, options.images?.items, options.onPromptSent)
        .catch(() => undefined);
      const steered = taken === "after-turn" ? undefined : taken;
      // Stopped meanwhile: nothing is cut for it.
      if (!signal?.aborted || steered) steering(steered ? "steered" : taken === "after-turn" ? "after-turn" : "not-steered");
      if (steered) return steered.reply;
      await earlier.catch(() => undefined);
      return runNow();
    };
    const task = async (): Promise<ParticipantRunResult> => {
      this.cli.warmAgents.clearWarmIdleTimer(live);
      try {
        const result = withAppMcpClientStatus(await reply(), participant, options);
        if (live.unusable || result.appMcpClientFailed) {
          await this.cli.warmAgents.retireWarmAgent(key, live, live.unusable ? "unusable" : "app-mcp-unavailable");
          return result;
        }
        this.cli.warmAgents.scheduleWarmIdleTimer(live, warm.idleTimeoutMs);
        return result;
      } catch (error) {
        // A message stopped with the turn it joined is a stop too.
        const stopped = Boolean(signal?.aborted) || (error as { stoppedWithTurn?: unknown } | undefined)?.stoppedWithTurn === true;
        if (live.unusable || processExited(live.process) || !stopped) {
          await this.cli.warmAgents.retireWarmAgent(key, live, signal?.aborted ? "aborted" : "failed");
        } else {
          // Stopped, and the CLI said so: the process keeps the session for the next message.
          this.cli.warmAgents.scheduleWarmIdleTimer(live, warm.idleTimeoutMs);
        }
        return this.cli.cliRuns.failed(participant, error);
      }
    };
    return steering
      ? this.cli.warmAgents.trackWarmRun(live, task, Promise.resolve())
      : this.cli.warmAgents.enqueueWarmRun(live, task);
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
        if (warm && key) {
          if (entry.unusable) await this.cli.warmAgents.retireWarmAgent(key, entry, "unusable");
          else this.cli.warmAgents.scheduleWarmIdleTimer(entry, warm.idleTimeoutMs);
        } else {
          await this.cli.warmAgentClose.closeWarmAgent(entry, "compact-complete");
        }
        return result;
      } catch (error) {
        if (key) this.cli.warmAgents.entries.delete(key);
        await this.cli.warmAgentClose.closeWarmAgent(entry, signal?.aborted ? "aborted" : "failed");
        // A compaction that did not finish though the CLI had shrunk its
        // context (AcpAgentProcess.compactionOutcome).
        const shrunk = error as { contextCompacted?: unknown; contextUsage?: AgentContextUsage };
        return {
          ...failedCompact(participant, error),
          ...(shrunk?.contextCompacted === true ? { contextCompacted: true, ...(shrunk.contextUsage ? { contextUsage: shrunk.contextUsage } : {}) } : {})
        };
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
    // One being retired still serves a joined reply: the next starts after
    // it (waited for before preparing, which a quit waits for).
    const retiring = this.cli.warmAgents.entries.get(key)?.retiring;
    if (retiring) {
      await retiring;
      if (this.cli.cliRuns.nativeAdmissionsFenced || this.cli.warmAgents.warmShutdown || (options.warm && this.cli.warmAgents.conversationClosing(options.warm.conversationId))) {
        throw new Error("Native sessions are shutting down; this command did not start.");
      }
    }
    const finishPreparation = this.cli.warmAgents.beginWarmPreparation(key);
    try {
      await this.cli.warmAgents.closeStaleWarmAgents(scopeKey, key);
      const existing = this.cli.warmAgents.entries.get(key);
      if (existing && !existing.closed && !existing.unusable && !existing.retiring && !processExited(existing.process)) return existing;
      if (existing) {
        this.cli.warmAgents.entries.delete(key);
        await this.cli.warmAgentClose.closeWarmAgent(existing, existing.unusable ? "unusable" : "stale");
      }
      const entry = await this.cli.warmAgents.createTrackedWarmAgent(key, () => this.spawn(key, scopeKey, participant, repoPath, kind, options), options.agentEnvGeneration,
        options.memberSkillsDir);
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
    const entry = this.provider.create({
      cli: this.cli, debugLogs: this.deps.debugLogs, child, key, scopeKey, participant, repoPath, kind, options: { ...options, images: undefined }
    }).start();
    // Nothing of ours runs on it again: retired now, as a Claude member's is,
    // so the member's next message starts a new process.
    child.once("close", () => {
      if (!entry.closed) void this.cli.warmAgentClose.closeWarmAgent(entry, "exited").catch(() => undefined);
    });
    return entry;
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

/** The fields two process keys differ in (both JSON objects; nested values
 *  compared as written): what started the running turn's process otherwise. */
function differingKeyFields(a: string, b: string): string[] {
  const parse = (key: string): Record<string, unknown> => {
    try {
      const value = JSON.parse(key) as unknown;
      return value && typeof value === "object" ? value as Record<string, unknown> : {};
    } catch {
      return {};
    }
  };
  const left = parse(a);
  const right = parse(b);
  const fields = new Set([...Object.keys(left), ...Object.keys(right)]);
  const nested = (field: string): string[] => {
    if (typeof left[field] !== "string" || typeof right[field] !== "string") return [field];
    const inner = differingKeyFields(left[field] as string, right[field] as string);
    return inner.length > 0 ? inner.map((name) => `${field}.${name}`) : [field];
  };
  return [...fields].filter((field) => JSON.stringify(left[field]) !== JSON.stringify(right[field])).flatMap(nested);
}
