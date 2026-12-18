import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ChatReasoningEffort, ConversationKind, GitDiffMode, ParticipantConfig } from "../../../../shared/types";
import { CLI_DIAGNOSTIC_TAIL_CHARS, ensureLoginShellEnvPrimed, runCommand } from "../../command";
import {
  buildCodexExecInvocation, createCodexLineHandler, emitCodexLiveOutput as emitCodexExecLiveOutput,
  extractCodexSessionId as extractCodexExecSessionId, readCodexExecText
} from "../../codexExec";
import type { ParticipantRunResult } from "../../providers";
import { CodexAppServerRunError } from "./appServerErrors";
import { codexReasoningEffort, codexRunAccess, isCodexDeveloperInstructionsUnsupported } from "./appServerParams";
import { errorText, failedCompact, isResumeMiss, reportSessionId, keptOptions, rerunOneShot, withWarnings } from "../runs/outputText";
import { readOptionalFile } from "../runs/records";
import { agentRunEnv, withAppMcpClientStatus } from "../runs/runEnvironment";
import type { CliAgentCompactResult, CliAgentRunOptions, CliAgentWarmOptions, CliCompaction, CliRun, WarmAgentEntry } from "../types";
import { processExited, warmAgentKey, warmAgentScopeKey, withoutWarm } from "../warm/warmKeys";
import type { CliModules } from "../modules";
import { NATIVE_SESSIONS_SHUTTING_DOWN } from "../warm/warmAgents";

const CODEX_APP_SERVER_DISABLED_ENV = "ACCORD_AGENTS_CODEX_APP_SERVER";

/** Codex turns, goals and compactions. */
export class CodexRuns {
  constructor(
    private readonly cli: Pick<
      CliModules,
      | "cliRuns" | "codexAppServer" | "modelCatalogs" | "sessionLogs" | "warmAgentClose" | "warmAgents"
    >
  ) {}

  async runCodex(run: CliRun): Promise<ParticipantRunResult> {
    const { participant, prompt, repoPath, diffMode, kind, signal, options } = run;
    if (options.nativeGoal) {
      if (kind !== "chat") {
        return {
          participant,
          ok: false,
          content: "",
          error: "Native /goal is available only in Chat."
        };
      }
      if (!options.warm) {
        return this.runCodexNativeGoalOneOff({ participant, prompt, repoPath, diffMode, kind, signal, options });
      }
      return this.runCodexAppServerWarmOrOneShot({ participant, prompt, repoPath, diffMode, kind, signal, options });
    }
    if (options.warm && kind === "chat") {
      return this.runCodexAppServerWarmOrOneShot({ participant, prompt, repoPath, diffMode, kind, signal, options });
    }
    return this.runCodexOneShot({ participant, prompt, repoPath, diffMode, kind, signal, options });
  }

  private async runCodexNativeGoalOneOff(run: CliRun): Promise<ParticipantRunResult> {
    const { participant, prompt, repoPath, diffMode, kind, signal, options } = run;
    if (process.env[CODEX_APP_SERVER_DISABLED_ENV] === "0") {
      return this.cli.cliRuns.failed(participant, new Error("Native /goal requires the Codex app-server transport; it is disabled."));
    }
    return this.withOneOffAppServer(`native-goal:${randomUUID()}`, `native-goal:${participant.id}`, participant, repoPath, diffMode, kind, options,
      "native-goal-complete", async (entry) => withAppMcpClientStatus(await this.runOn(entry, prompt, signal, options), participant, options),
      (error) => this.cli.cliRuns.failed(participant, error));
  }

  /** A codex app-server of its own for one command (a goal outside a chat,
   *  a compaction no live process of the member holds), closed after `use`. */
  private async withOneOffAppServer<T>(
    key: string,
    scopeKey: string,
    participant: ParticipantConfig,
    repoPath: string | undefined,
    diffMode: GitDiffMode | undefined,
    kind: ConversationKind,
    options: CliAgentRunOptions,
    closeReason: string,
    use: (entry: WarmAgentEntry) => Promise<T>,
    failed: (error: unknown) => T
  ): Promise<T> {
    const finishPreparation = this.cli.warmAgents.beginWarmPreparation(scopeKey);
    try {
      const entry = await this.startAppServer(key, scopeKey, participant, repoPath, diffMode, kind, withoutWarm(options));
      finishPreparation();
      try {
        return await use(entry);
      } finally {
        await this.cli.warmAgentClose.closeWarmAgent(entry, closeReason);
      }
    } catch (error) {
      return failed(error);
    } finally { finishPreparation(); }
  }

  /** The member's codex app-server, started with these settings. */
  private async startAppServer(
    key: string,
    scopeKey: string,
    participant: ParticipantConfig,
    repoPath: string | undefined,
    diffMode: GitDiffMode | undefined,
    kind: ConversationKind,
    options: CliAgentRunOptions
  ): Promise<WarmAgentEntry> {
    await ensureLoginShellEnvPrimed();
    const codexExecutable = await this.cli.cliRuns.codexExecutableForRun(options);
    return this.cli.codexAppServer.createCodexAppServerWarmAgent(key, scopeKey, participant, repoPath, diffMode, kind, options, codexExecutable);
  }

  /** A message on the member's app-server, with its run's callbacks. */
  private runOn(entry: WarmAgentEntry, prompt: string, signal: AbortSignal | undefined, options: CliAgentRunOptions): Promise<ParticipantRunResult> {
    return entry.run(prompt, signal, options.onOutput, options.onSessionId, options.timeoutMs, options.nativeGoal, options.onCodexServerRequest,
      { onMessageWritten: options.onPromptSent }, options.images?.items);
  }

  async compactCodexSession(run: CliCompaction): Promise<CliAgentCompactResult> {
    const { participant, repoPath, diffMode, kind, signal, options } = run;
    if (this.cli.warmAgents.admissionClosed(options.warm?.conversationId)) {
      return failedCompact(participant, new Error(NATIVE_SESSIONS_SHUTTING_DOWN));
    }
    const compactWithEntry = async (entry: WarmAgentEntry, warm?: CliAgentWarmOptions): Promise<CliAgentCompactResult> => {
      if (!entry.compact) {
        return { participant, ok: false, error: "Codex app-server compact is not available." };
      }
      return this.cli.warmAgents.enqueueWarmRun(entry, async () => {
        this.cli.warmAgents.clearWarmIdleTimer(entry);
        try {
          const result = await entry.compact!(options.compactInstructions, signal, options.onSessionId);
          if (warm) {
            this.cli.warmAgents.scheduleWarmIdleTimer(entry, warm.idleTimeoutMs);
          }
          return result;
        } catch (error) {
          this.cli.warmAgents.entries.delete(entry.key);
          await this.cli.warmAgentClose.closeWarmAgent(entry, signal?.aborted ? "aborted" : "failed");
          return failedCompact(participant, error);
        }
      });
    };

    const warm = options.warm;
    if (warm && kind === "chat" && process.env[CODEX_APP_SERVER_DISABLED_ENV] !== "0") {
      const key = warmAgentKey(participant, repoPath, kind, options);
      const scopeKey = warmAgentScopeKey(warm);
      let entry: WarmAgentEntry | undefined;
      const finishPreparation = this.cli.warmAgents.beginWarmPreparation(key);
      try {
        await this.cli.warmAgents.closeStaleWarmAgents(scopeKey, key);
        // One being retired takes the compaction after its turn.
        entry = await this.cli.warmAgents.keptEntry(key, true);
        if (!entry) {
          try {
            entry = await this.startAppServer(key, scopeKey, participant, repoPath, diffMode, kind, options);
          } catch (error) {
            return failedCompact(participant, error);
          }
        }
      } finally { finishPreparation(); }
      return compactWithEntry(entry, warm);
    }

    return this.withOneOffAppServer(`compact:${options.sessionId}:${randomUUID()}`, `compact:${options.sessionId}`, participant, repoPath, diffMode, kind,
      options, "compact-complete", (entry) => compactWithEntry(entry), (error) => failedCompact(participant, error));
  }

  private async runCodexAppServerWarmOrOneShot(run: CliRun): Promise<ParticipantRunResult> {
    const { participant, prompt, repoPath, diffMode, kind, signal, options } = run;
    if (this.cli.warmAgents.admissionClosed(options.warm?.conversationId)) {
      return this.cli.cliRuns.failed(participant, new Error(NATIVE_SESSIONS_SHUTTING_DOWN));
    }
    const warm = options.warm;
    if (!warm || process.env[CODEX_APP_SERVER_DISABLED_ENV] === "0") {
      if (options.nativeGoal) {
        return this.cli.cliRuns.failed(participant, new Error(
          process.env[CODEX_APP_SERVER_DISABLED_ENV] === "0"
            ? "Native /goal requires the Codex app-server transport; it is disabled."
            : "Native /goal requires a Codex app-server session."
        ));
      }
      return this.cli.cliRuns.failed(participant, new Error("A resident Codex app-server session is required; the command was not replayed."));
    }
    const key = warmAgentKey(participant, repoPath, kind, options);
    const scopeKey = warmAgentScopeKey(warm);
    let entry: WarmAgentEntry | undefined;
    // A request delivered now goes into the turn that runs (Codex's steer).
    let steering = options.steerIntoRunningTurn;
    const busyOther = steering && this.cli.warmAgents.runningOtherProcess(scopeKey, key);
    if (busyOther && steering) {
      // The turn runs on a process started with other settings: it is not
      // steered, it is cut (the caller does), and this one starts after it.
      steering("not-steered");
      steering = undefined;
      await busyOther.queue.catch(() => undefined);
    }
    // One being retired still serves a joined reply: the next starts after
    // it (waited for before preparing, which a quit waits for).
    // Only then: the preparation below is otherwise begun at once, so a quit
    // that starts meanwhile waits for it.
    const retiring = this.cli.warmAgents.entries.get(key)?.retiring;
    if (retiring) {
      await retiring;
      if (this.cli.warmAgents.admissionClosed(warm.conversationId)) {
        return this.cli.cliRuns.failed(participant, new Error(NATIVE_SESSIONS_SHUTTING_DOWN));
      }
    }
    const finishPreparation = this.cli.warmAgents.beginWarmPreparation(key);
    try {
      await this.cli.warmAgents.closeStaleWarmAgents(scopeKey, key);
      entry = await this.cli.warmAgents.keptEntry(key);
      if (!entry) {
        try {
          entry = await this.startAppServer(key, scopeKey, participant, repoPath, diffMode, kind, options);
          this.cli.cliRuns.logWarm("started", participant, warm.conversationId, { runtime: "codex-app-server" });
        } catch (error) {
          this.cli.cliRuns.logWarm("start-failed", participant, warm.conversationId, { runtime: "codex-app-server", error: errorText(error) });
          return this.cli.cliRuns.failed(participant, error);
        }
      }
    } finally { finishPreparation(); }

    const runNow = async (target: WarmAgentEntry): Promise<ParticipantRunResult> => {
      // Plugins installed or removed since its app-server read them: taken first.
      await this.cli.warmAgents.loadPlugins(target, signal);
      return this.runOn(target, prompt, signal, options);
    };
    // Steered into the turn that runs, not behind it; with nothing to steer
    // it runs as soon as that turn ends.
    const earlier = entry.queue;
    const reply = async (target: WarmAgentEntry): Promise<ParticipantRunResult> => {
      if (!steering) return runNow(target);
      const steered = await this.cli.warmAgents.steerIntoTurn(target, steering, prompt, signal, options, earlier);
      if (steered) return steered;
      if (signal?.aborted) return this.cli.cliRuns.failed(participant, new Error("Codex turn was cancelled."));
      if (target.closed || processExited(target.process)) {
        return this.runCodexAppServerWarmOrOneShot({ participant, prompt, repoPath, diffMode, kind, signal, options: { ...options, steerIntoRunningTurn: undefined } });
      }
      // The preceding turn may have armed its idle timer while this one waited.
      this.cli.warmAgents.clearWarmIdleTimer(target);
      return runNow(target);
    };
    return this.cli.warmAgents.admitWarmRun(entry, async () => {
      this.cli.warmAgents.clearWarmIdleTimer(entry as WarmAgentEntry);
      try {
        const result = withAppMcpClientStatus(
          await reply(entry as WarmAgentEntry),
          participant,
          options
        );
        if (this.cli.warmAgents.entries.get(key) !== entry) return result;
        if (result.appMcpClientFailed) {
          await this.cli.warmAgents.retireWarmAgent(key, entry as WarmAgentEntry, "app-mcp-unavailable");
          return result;
        }
        if (!result.turnContinues) this.cli.warmAgents.scheduleWarmIdleTimer(entry as WarmAgentEntry, warm.idleTimeoutMs);
        return result;
      } catch (error) {
        await this.cli.warmAgents.retireWarmAgent(key, entry as WarmAgentEntry, signal?.aborted ? "aborted" : "failed");
        // A fork this turn made whole although it was to end earlier says
        // so even when the turn itself failed.
        const forkCutMissed = (error as { forkCutMissed?: unknown } | undefined)?.forkCutMissed;
        // A fork whose copy Codex did not make (thread/fork failed).
        const forkCopyFailed = (error as { forkCopyFailed?: unknown } | undefined)?.forkCopyFailed === true && !signal?.aborted;
        const failed = (): ParticipantRunResult => ({
          ...this.cli.cliRuns.failed(participant, error),
          ...(typeof forkCutMissed === "string" ? { forkCutMissed } : {}),
          ...(forkCopyFailed ? { forkCopyFailed: true } : {})
        });
        if (signal?.aborted) {
          return failed();
        }
        const accepted = error instanceof CodexAppServerRunError && error.turnAccepted;
        this.cli.cliRuns.logWarm(accepted ? "terminal-after-turn-accepted" : "failed-without-replay", participant, warm.conversationId,
          { runtime: "codex-app-server", error: errorText(error) });
        return failed();
      }
    }, steering);
  }

  /** Codex's collaboration mode for a chat turn: its Plan mode when the
   *  member has it on, else its Default mode, said on every turn because a
   *  thread stays in the last one it was given (Codex 0.155.1). Plan takes
   *  Codex's own effort for it, as its terminal does ("Model changed to …
   *  medium for Plan mode"); Default keeps the member's. Needs the model the
   *  thread runs on; none known, nothing is said. */
  codexCollaborationMode(
    participant: ParticipantConfig,
    kind: ConversationKind,
    options: CliAgentRunOptions,
    threadModel: string | undefined,
    threadEffort?: ChatReasoningEffort
  ): { mode: "plan" | "default"; settings: Record<string, unknown> } | undefined {
    const model = participant.model ?? threadModel;
    if (kind !== "chat" || !model) return undefined;
    const { plan } = codexRunAccess(kind, options);
    // Her config's effort goes with her config's model only (a model of the
    // member's own, or an added provider's, takes the thread's: Codex's own
    // choice for it).
    const runsConfigModel = !participant.model && !(participant.codexConfigOverrides?.length);
    return {
      mode: plan ? "plan" : "default",
      settings: {
        model,
        // Default keeps the member's effort, else her config.toml's (what her
        // terminal's Default runs at, also after a turn in Plan mode), else
        // the thread's: a null here would reset it to the model's own.
        reasoning_effort: plan ? null : codexReasoningEffort(participant.reasoningEffort) ??
          (runsConfigModel ? this.cli.modelCatalogs.codexConfigEffort() : undefined) ?? threadEffort ?? null,
        developer_instructions: null
      }
    };
  }

  private async runCodexOneShot(run: CliRun): Promise<ParticipantRunResult> {
    const { participant, prompt, repoPath, diffMode, kind, signal, options } = run;
    const startedAt = Date.now();
    const nonInteractiveApprovalWarning = "Codex is using non-interactive exec mode, so protected actions that require approval are refused. Run this member locally in Chat for an interactive approval card.";
    let outputDir: string | undefined;
    try {
      outputDir = await mkdtemp(path.join(tmpdir(), "accordagents-codex-"));
      const outputPath = path.join(outputDir, "last-message.txt");
      const invocation = buildCodexExecInvocation({
        participant,
        prompt,
        outputPath,
        repoPath,
        diffMode,
        kind,
        options: {
          ...options,
          extraEnv: agentRunEnv(options)
        }
      });
      const codexDeltaAccumulator = { value: "" };
      let firstSession: string | undefined;
      const stdoutLines = createCodexLineHandler(line => emitCodexExecLiveOutput(line, options.onOutput, codexDeltaAccumulator, id => {
        firstSession ??= id;
        options.onSessionId?.(id);
      }));
      const outputLog = path.join(outputDir, "output.jsonl");
      const codexExecutable = await this.cli.cliRuns.codexExecutableForRun(options);
      const result = await runCommand(codexExecutable, invocation.args, {
        cwd: repoPath,
        input: invocation.input,
        timeoutMs: options.timeoutMs ?? this.cli.cliRuns.runTimeoutMs,
        env: invocation.env,
        killProcessGroup: true,
        signal,
        maxOutputChars: CLI_DIAGNOSTIC_TAIL_CHARS, stdoutFile: outputLog,
        onStdout: stdoutLines
      });
      stdoutLines("\n");
      const lastMessage = await readOptionalFile(outputPath);
      const sessionId = firstSession ?? extractCodexExecSessionId(result.stdout) ?? options.sessionId;
      reportSessionId(options.onSessionId, sessionId);
      return withAppMcpClientStatus({
        participant,
        ok: true,
        content: lastMessage.trim() || await readCodexExecText(outputLog),
        durationMs: Date.now() - startedAt,
        sessionId,
        roleRuntime: options.role ? "codex-developer-instructions" : undefined,
        // `codex exec --json` reports no context (its turn.completed usage
        // sums the turn's calls): the rollout's token counts do.
        contextUsage: await this.cli.sessionLogs.extractCodexSessionLogContextUsageWithRetry(sessionId, participant),
        warnings: [nonInteractiveApprovalWarning]
      }, participant, options);
    } catch (error) {
      const again = keptOptions(options, ["persistSession", "extraReadableDirs", "agentMode", "permissions", "appMcp", "agentEnv", "agentEnvKey", "onSessionId"]);
      const rerun = await rerunOneShot(run, error, again, (next) => this.runCodexOneShot(next), {
        cli: "Codex",
        roleRefused: isCodexDeveloperInstructionsUnsupported(error),
        roleWarning: "Codex rejected developer_instructions config; used prompt fallback for role instructions.",
        roleKeeps: { sessionId: options.sessionId },
        sessionLost: Boolean(options.sessionId) && isResumeMiss(error)
      });
      if (rerun) return rerun;
      return withWarnings(this.cli.cliRuns.failed(participant, error, Date.now() - startedAt), [nonInteractiveApprovalWarning]);
    } finally {
      if (outputDir) {
        await rm(outputDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
}
