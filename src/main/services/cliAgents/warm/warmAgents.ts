import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { CliTranscriptMark, ParticipantConfig } from "../../../../shared/types";
import { spawnCommand } from "../../command";
import { endOrphanedNativeSession, type OrphanedSessionEnd } from "../../nativeExecutorRecovery";
import { spawnNativeProcess } from "../../nativeProcess";
import { usesNativeProcessRegistry } from "../../nativeProcessRegistry";
import { type ClaudePermissionMode, isClaudePermissionMode } from "../claude/permissionModes";
import type { ParticipantRunResult } from "../../providers";
import type { CliAgentOutputCallback, CliAgentRunOptions, CodexMcpSignIn, MemberMcpServers, MemberRunArgs, WarmAgentEntry, WarmSteer } from "../types";
import { ClaudeMcpServers } from "../claude/claudeMcpServers";
import { canTakeTurns, claudeBypassKey, processExited, warmAgentKey, warmAgentScopeKey, warmConversationId, warmKeyAgentEnvKey } from "./warmKeys";
import { WarmEnvironment } from "./warmEnvironment";
import type { CliModules } from "../modules";
import type { CliDependencies } from "../dependencies";
import { emitStatusRow } from "../runs/outputText";
import { memberSkillsGeneration } from "../../memberSkills";

const NATIVE_GOAL_IDLE_WARNING_MS = 5 * 60_000;
/** What a member's run or compaction that may not start says (WarmAgents.admissionClosed). */
export const NATIVE_SESSIONS_SHUTTING_DOWN = "Native sessions are shutting down; this command did not start.";
/** How long a live CLI may take to load its plugins again before a turn. */
const PLUGINS_RELOAD_TIMEOUT_MS = 30_000;

/** clearWarmIdleTimer Members' CLI processes kept alive between turns. */
/** The CLIs whose live process reads its member's skills folder only when told to. */
const RELOADS_MEMBER_SKILLS: ReadonlySet<string> = new Set(["claude-code", "grok-cli"]);

export class WarmAgents {
  readonly entries = new Map<string, WarmAgentEntry>();
  /** Compactions each member's live CLI process ran (its own, and /compact), by warm scope key, not yet taken
   *  (takeMemberCompactions). */
  readonly memberCompactionsUnreported = new Map<string, number>();
  readonly warmAgentCreations = new Map<string, Promise<WarmAgentEntry>>();
  private readonly conversationShutdowns = new Map<string, Promise<void>>();
  private readonly conversationOperations = new Map<string, number>();
  warmShutdown?: Promise<void>;
  warmOperations = 0;
  readonly warmPreparations = new Set<{ key: string; done: Promise<void> }>();
  /** Member processes started with environment values members no longer
   *  get, replaced once they hold no work. */
  readonly environment: WarmEnvironment;
  /** Counts changes of this device's plugins (pluginsChanged). */
  private pluginsGeneration = 0;

  constructor(
    private readonly cli: Pick<CliModules, "claudeSettings" | "cliRuns" | "warmAgentClose">,
    private readonly deps: Pick<CliDependencies, "nativeProcessDbPath" | "manualReadinessEnvironment">
  ) {
    this.environment = new WarmEnvironment({
      entries: this.entries,
      warmPreparations: this.warmPreparations,
      closingWarmAgents: () => this.cli.warmAgentClose.closingWarmAgents,
      readVersion: async () => (await this.deps.manualReadinessEnvironment?.())?.version,
      close: (entry, reason) => this.cli.warmAgentClose.closeWarmAgent(entry, reason),
      log: (event, payload) => { void this.cli.cliRuns.writeDebugLog(event, payload); }
    });
  }

  shutdownWarmAgents(): Promise<void> {
    if (this.warmShutdown) return this.warmShutdown;
    this.cli.cliRuns.nativeShutdownGeneration++;
    const closing = (async () => {
      // An in-flight supervisor handshake must finish before shutdown can
      // declare its process set empty. New handshakes are refused meanwhile.
      await Promise.allSettled([...this.warmPreparations].map(value => value.done));
      await Promise.allSettled([...this.warmAgentCreations.values()]);
      const entries = [...new Set([...this.entries.values(), ...this.cli.warmAgentClose.failedWarmClosures])];
      const alreadyClosing = Array.from(this.cli.warmAgentClose.closingWarmAgents.values());
      this.entries.clear();
      this.cli.warmAgentClose.stopClaudeBackgroundProcessCapture();
      await Promise.all([...alreadyClosing, ...entries.map((entry) => this.cli.warmAgentClose.closeWarmAgent(entry, "shutdown"))]);
    })();
    this.warmShutdown = closing.finally(() => { this.warmShutdown = undefined; });
    return this.warmShutdown;
  }

  /** The environment members get changed (a save on the computer, the
   *  imported settings on a machine): see WarmEnvironment. */
  environmentChanged(): Promise<void> {
    return this.environment.changed();
  }

  /** Archive/delete closes resident processes, while leaving provider session
   * files intact for a later unarchive. Other chats continue running. */
  closeConversationSessions(conversationId: string): Promise<void> {
    const pending = this.conversationShutdowns.get(conversationId);
    if (pending) return pending;
    if ((this.conversationOperations.get(conversationId) ?? 0) > 0) {
      return Promise.reject(new Error("Chat cannot be closed while native work is running."));
    }
    const belongs = (key: string): boolean => warmConversationId(key) === conversationId;
    // Install the admission barrier synchronously, before waiting on startup or
    // native shutdown. A second archive shares the exact same closure proof.
    const closing = Promise.resolve().then(async () => {
      await Promise.allSettled([...this.warmPreparations].filter(value => belongs(value.key)).map(value => value.done));
      await Promise.allSettled([...this.warmAgentCreations].filter(([key]) => belongs(key)).map(([, value]) => value));
      const entries = new Set([...this.entries.values(), ...this.cli.warmAgentClose.closingWarmAgents.keys(), ...this.cli.warmAgentClose.failedWarmClosures]);
      await Promise.all([...entries].filter(entry => belongs(entry.key)).map(entry => this.cli.warmAgentClose.closeWarmAgent(entry, "conversation-closed")));
    }).finally(() => this.conversationShutdowns.delete(conversationId));
    this.conversationShutdowns.set(conversationId, closing);
    return closing;
  }

  trackConversationOperation(conversationId: string | undefined, delta: number): void {
    if (!conversationId) return;
    const count = (this.conversationOperations.get(conversationId) ?? 0) + delta;
    if (count > 0) this.conversationOperations.set(conversationId, count);
    else this.conversationOperations.delete(conversationId);
  }

  conversationClosing(conversationId: string): boolean {
    return this.conversationShutdowns.has(conversationId) || [...this.cli.warmAgentClose.failedWarmClosures].some(entry => warmConversationId(entry.key) === conversationId);
  }

  /** No new native work starts: the machine stops after idle, the app quits,
   *  or the chat (when given) closes. */
  admissionClosed(conversationId?: string): boolean {
    return this.cli.cliRuns.nativeAdmissionsFenced || Boolean(this.warmShutdown) || (conversationId !== undefined && this.conversationClosing(conversationId));
  }

  terminateWarmAgentsImmediately(reason = "immediate shutdown"): void {
    const entries = new Set([
      ...this.entries.values(),
      ...this.cli.warmAgentClose.closingWarmAgents.keys(),
      ...this.cli.warmAgentClose.failedWarmClosures
    ]);
    this.entries.clear();
    this.cli.warmAgentClose.stopClaudeBackgroundProcessCapture();
    for (const entry of entries) {
      if (!entry.closed) {
        entry.closed = true;
        void this.cli.cliRuns.writeDebugLog("cli-agent-warm-closed", {
          providerKind: entry.providerKind,
          reason
        });
      }
      this.clearWarmIdleTimer(entry);
      this.cli.warmAgentClose.terminateWarmAgentTree(entry, this.cli.warmAgentClose.capturedWarmAgentDescendants(entry), "SIGKILL");
    }
  }

  scheduleWarmIdleTimerIfLive(entry: WarmAgentEntry, idleTimeoutMs: number): void {
    if (!entry.closed && !processExited(entry.process)) {
      this.scheduleWarmIdleTimer(entry, idleTimeoutMs);
    }
  }

  /** Track preparation from before its first await, including login-shell
   * readiness. Shutdown cannot finish while that work could still spawn. */
  beginWarmPreparation(key: string): () => void {
    if (this.admissionClosed(warmConversationId(key))) {
      throw new Error(NATIVE_SESSIONS_SHUTTING_DOWN);
    }
    let finish!: () => void;
    const entry = { key, done: new Promise<void>(resolve => { finish = resolve; }) };
    this.warmPreparations.add(entry);
    return () => { this.warmPreparations.delete(entry); finish(); };
  }

  enqueueWarmRun<T>(entry: WarmAgentEntry, task: () => Promise<T>): Promise<T> {
    return this.trackWarmRun(entry, task, entry.queue);
  }

  /** Admits one run on a warm entry. With `after`, the run waits for it (the
   *  entry's previous run); Claude passes none because its CLI queues
   *  messages itself and hands a message sent mid-step to the running step. */
  trackWarmRun<T>(entry: WarmAgentEntry, task: () => Promise<T>, after?: Promise<void>): Promise<T> {
    if (this.cli.cliRuns.nativeAdmissionsFenced) return Promise.reject(new Error("The machine is stopping after idle; this native command did not start."));
    this.warmOperations++;
    entry.activeRuns = (entry.activeRuns ?? 0) + 1;
    const run = (after ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const refusal = await this.cli.cliRuns.hostRefusal("this native command");
      if (refusal || this.cli.cliRuns.nativeAdmissionsFenced || this.warmShutdown || entry.closed) throw new Error(refusal ?? "Native admission is fenced.");
      return task();
    }).finally(() => {
      this.warmOperations--;
      entry.activeRuns = (entry.activeRuns ?? 1) - 1;
      // Its turn is over: a process holding outdated environment values is
      // replaced soon rather than on the member's next message.
      this.environment.mayBeFree(entry);
    });
    if (after) {
      entry.queue = run.then(() => undefined, () => undefined);
    }
    return run;
  }

  /** A message's run on a member's process: into the turn running there
   *  when it steers (steerIntoTurn), else after the process's previous run. */
  admitWarmRun<T>(entry: WarmAgentEntry, task: () => Promise<T>, steering: CliAgentRunOptions["steerIntoRunningTurn"]): Promise<T> {
    return steering ? this.trackWarmRun(entry, task, Promise.resolve()) : this.enqueueWarmRun(entry, task);
  }

  /** The member's other process (started with other settings than `key`)
   *  whose turn runs: a message for the running turn is not taken there. */
  runningOtherProcess(scopeKey: string, key: string): WarmAgentEntry | undefined {
    return [...this.entries.values()].find((item) => item.scopeKey === scopeKey && item.key !== key && !item.closed && (item.activeRuns ?? 0) > 0);
  }

  /** When the member's turn runs on another process (started with different settings),
   *  signals `not-steered` and returns a promise waiting for that turn to finish. */
  waitForOtherRunningProcess(
    scopeKey: string,
    key: string,
    steering: CliAgentRunOptions["steerIntoRunningTurn"],
    onOther?: (other: WarmAgentEntry) => void
  ): Promise<void> | undefined {
    const busyOther = steering && this.runningOtherProcess(scopeKey, key);
    if (!busyOther || !steering) return undefined;
    onOther?.(busyOther);
    steering("not-steered");
    return busyOther.queue.catch(() => undefined);
  }

  /** Takes a message into the turn running on `entry` (WarmAgentEntry.steer),
   *  as the CLI's own message typed mid-turn: its reply; undefined, once
   *  `earlier` (that turn) is over, when the turn took none. */
  async steerIntoTurn(
    entry: WarmAgentEntry,
    steering: NonNullable<CliAgentRunOptions["steerIntoRunningTurn"]>,
    prompt: string,
    signal: AbortSignal | undefined,
    options: CliAgentRunOptions,
    earlier: Promise<void>
  ): Promise<ParticipantRunResult | undefined> {
    const steer = async (): ReturnType<WarmSteer> => entry.steer?.(prompt, signal, options.onOutput, options.onSessionId, options.timeoutMs,
      options.onCodexServerRequest, options.images?.items, options.onPromptSent).catch(() => undefined);
    let taken = await steer();
    while (taken === "after-turn" && entry.turnFreed && !signal?.aborted) {
      const freed = entry.turnFreed().then(() => true);
      steering("after-turn");
      if (!await Promise.race([freed, earlier.then(() => false, () => false)])) return undefined;
      taken = signal?.aborted ? undefined : await steer();
    }
    const steered = taken === "after-turn" ? undefined : taken;
    // Stopped meanwhile: nothing is cut for it.
    if (!signal?.aborted || steered) steering(steered ? "steered" : taken === "after-turn" ? "after-turn" : "not-steered");
    if (steered) return steered.reply;
    await earlier.catch(() => undefined);
    return undefined;
  }

  createTrackedWarmAgent(key: string, construct: () => Promise<WarmAgentEntry>, agentEnvGeneration?: number, memberSkillsDir?: string): Promise<WarmAgentEntry> {
    if (this.cli.cliRuns.nativeAdmissionsFenced) return Promise.reject(new Error("The machine is stopping after idle; this native session did not start."));
    if (this.warmShutdown) return Promise.reject(new Error("The native sessions are shutting down; this command did not start."));
    if (this.conversationClosing(warmConversationId(key) ?? "")) return Promise.reject(new Error("This chat's native sessions are closing; this command did not start."));
    const existing = this.warmAgentCreations.get(key);
    if (existing) return existing;
    // The changes told before its environment was read (its turn says when
    // that was); without that, before this point.
    const environmentGeneration = agentEnvGeneration ?? this.environment.currentGeneration();
    // A process reads its plugins as it starts: a change after this point
    // is loaded before its next turn.
    const pluginsGeneration = this.pluginsGeneration;
    // As it reads its account.
    const signInGeneration = this.environment.currentSignInGeneration();
    const memberSkills = memberSkillsDir ? memberSkillsGeneration(memberSkillsDir) : undefined;
    const creating = (async () => {
      const refusal = await this.cli.cliRuns.hostRefusal("this native session");
      if (refusal || this.cli.cliRuns.nativeAdmissionsFenced || this.warmShutdown || this.conversationClosing(warmConversationId(key) ?? "")) {
        throw new Error(refusal ?? "The native session is shutting down.");
      }
      return construct();
    })().then(async (entry) => {
      if (this.warmShutdown || this.conversationShutdowns.has(warmConversationId(key) ?? "")) {
        await this.cli.warmAgentClose.closeWarmAgent(entry, "shutdown-during-start");
        throw new Error("The native session shut down before this command started.");
      }
      entry.environmentGeneration = environmentGeneration;
      entry.pluginsGeneration = pluginsGeneration;
      entry.signInGeneration = signInGeneration;
      entry.memberSkillsGeneration = memberSkills;
      this.entries.set(key, entry);
      return entry;
    }).finally(() => this.warmAgentCreations.delete(key));
    this.warmAgentCreations.set(key, creating);
    return creating;
  }

  /** This device's plugins were installed or removed (Settings → Plugins,
   *  or a machine following its computer). */
  pluginsChanged(): void {
    this.pluginsGeneration += 1;
  }

  /**
   * Before a turn of a live member process that has not loaded the plugins
   * as they are now, or its member's skills folder (MemberSkills; Claude
   * Code and Grok only: Codex and Antigravity see a change by themselves):
   * its CLI loads them again with its own request (Claude Code
   * `reload_plugins`, as `/reload-plugins` does; Codex `plugin/reconcile`;
   * Grok `_x.ai/plugins/reload`, as `/plugins reload` does), keeping its
   * session and background work. A CLI that cannot is told once and runs
   * on; its next process starts with them.
   */
  async loadPlugins(entry: WarmAgentEntry, signal?: AbortSignal, memberSkillsDir?: string): Promise<void> {
    const generation = this.pluginsGeneration;
    const skills = memberSkillsDir && RELOADS_MEMBER_SKILLS.has(entry.providerKind) ? memberSkillsGeneration(memberSkillsDir) : undefined;
    const pluginsStale = entry.pluginsGeneration !== undefined && entry.pluginsGeneration < generation;
    const skillsStale = skills !== undefined && entry.memberSkillsGeneration !== undefined && entry.memberSkillsGeneration < skills;
    if (!pluginsStale && !skillsStale) return;
    const control = entry.control;
    const reload = entry.providerKind === "claude-code" && control
      ? () => control({ subtype: "reload_plugins" }, PLUGINS_RELOAD_TIMEOUT_MS, signal).then(() => undefined)
      : entry.reloadPlugins;
    // Not reloadable yet (a Codex thread not started): asked again next turn.
    if (!reload) return;
    entry.pluginsGeneration = generation;
    if (skills !== undefined) entry.memberSkillsGeneration = skills;
    try {
      await reload(signal);
      void this.cli.cliRuns.writeDebugLog("cli.plugins.reloaded", { providerKind: entry.providerKind, key: entry.key });
    } catch (error) {
      void this.cli.cliRuns.writeDebugLog("cli.plugins.reload-failed", { providerKind: entry.providerKind, key: entry.key, message: error instanceof Error ? error.message : String(error) });
    }
  }

  async spawnResidentProcess(scope: string, command: string, args: string[], options: {
    cwd?: string; env: NodeJS.ProcessEnv; detached: boolean; stdio: ["pipe", "pipe", "pipe"];
  }): Promise<ChildProcessWithoutNullStreams> {
    // windowsHide: on Windows a console program started from the app gets a
    // console window of its own, and closing it would kill the member.
    if (!this.deps.nativeProcessDbPath || !usesNativeProcessRegistry()) return spawnCommand(command, args, { ...options, windowsHide: true });
    return spawnNativeProcess({ scope, command, args, cwd: options.cwd, env: options.env, dbPath: this.deps.nativeProcessDbPath });
  }

  /** Whether a live process of this member is answering, or about to start a
   *  reply on its own (Claude: a background task finished and the CLI answers
   *  it), before the chat has registered that reply as a run. */
  memberProcessAnswering(conversationId: string, participantId: string): boolean {
    const scopeKey = warmAgentScopeKey({ conversationId, participantId, contextKey: "", idleTimeoutMs: 0 });
    return Array.from(this.entries.values()).some((entry) => entry.scopeKey === scopeKey && !entry.closed && entry.isReplyIdle?.() === false);
  }

  /** Told of each compaction as its CLI reports it (onMemberCompaction). */
  private readonly compactionListeners = new Set<(scopeKey: string) => void>();

  /** Records a compaction its CLI reported in a member's live process (its
   *  own when the context filled, and /compact): counted for the member's
   *  turn (takeMemberCompactions), and told to the listeners at once, so it
   *  is saved before the turn ends. */
  noteMemberCompaction(scopeKey: string): void {
    this.memberCompactionsUnreported.set(scopeKey, (this.memberCompactionsUnreported.get(scopeKey) ?? 0) + 1);
    for (const listener of this.compactionListeners) {
      try {
        listener(scopeKey);
      } catch {
        // A listener's failure is its own: the count above stands.
      }
    }
  }

  /** Calls `listener` with the member's warm scope key for each compaction its CLI reports; returns its removal. */
  onMemberCompaction(listener: (scopeKey: string) => void): () => void {
    this.compactionListeners.add(listener);
    return () => this.compactionListeners.delete(listener);
  }

  /** Whether compactions of the member's live CLI process wait to be taken (takeMemberCompactions). */
  hasMemberCompactions(conversationId: string, participantId: string): boolean {
    const scopeKey = warmAgentScopeKey({ conversationId, participantId, contextKey: "", idleTimeoutMs: 0 });
    return (this.memberCompactionsUnreported.get(scopeKey) ?? 0) > 0;
  }

  /** How many compactions the member's live CLI process ran since this was last asked, each told once. */
  takeMemberCompactions(conversationId: string, participantId: string): number {
    const scopeKey = warmAgentScopeKey({ conversationId, participantId, contextKey: "", idleTimeoutMs: 0 });
    const count = this.memberCompactionsUnreported.get(scopeKey) ?? 0;
    this.memberCompactionsUnreported.delete(scopeKey);
    return count;
  }

  /** Where the chat read a member's CLI record to with no process of it alive, for the one started next. */
  private readonly recordsMarks = new Map<string, CliTranscriptMark>();

  /** Reads what the member's CLI recorded since last read, its compactions counted, before a message is made: by its
   *  live process (Antigravity's), else by `readSaved` from the session's mark, kept for the process started next
   *  (takeRecordsMark). Returns how far it read. */
  readMemberRecords(conversationId: string, participantId: string, readSaved?: (held?: CliTranscriptMark) => { mark: CliTranscriptMark | undefined; compactions: number }): CliTranscriptMark | undefined {
    const scopeKey = warmAgentScopeKey({ conversationId, participantId, contextKey: "", idleTimeoutMs: 0 });
    const live = Array.from(this.entries.values()).filter((entry) => entry.scopeKey === scopeKey && !entry.closed);
    const own = live.reduce<CliTranscriptMark | undefined>((mark, entry) => entry.readRecords?.() ?? mark, undefined);
    // A live process that has read none yet takes the one read here at its next turn (takeRecordsMark).
    if (own || live.some((entry) => !entry.readRecords)) return own;
    // Read on from where it was read here last (a newer place than an older copy of the session's): none counted twice.
    const read = readSaved?.(this.recordsMarks.get(scopeKey));
    if (!read?.mark) return undefined;
    this.recordsMarks.set(scopeKey, read.mark);
    for (let left = read.compactions; left > 0; left -= 1) this.noteMemberCompaction(scopeKey);
    return read.mark;
  }

  takeRecordsMark(scopeKey: string): CliTranscriptMark | undefined {
    const mark = this.recordsMarks.get(scopeKey);
    this.recordsMarks.delete(scopeKey);
    return mark;
  }

  /** Whether the member's live Claude Code process ran in auto mode (the CLI
   *  said so itself): the account has Claude Code's auto mode. */
  memberClaudeAutoModeAvailable(conversationId: string, participantId: string): boolean {
    const scopeKey = warmAgentScopeKey({ conversationId, participantId, contextKey: "", idleTimeoutMs: 0 });
    return Array.from(this.entries.values())
      .some((entry) => entry.scopeKey === scopeKey && !entry.closed && entry.autoModeSeen?.() === true);
  }

  /** The permission mode the member's live Claude Code process is in (the one
   *  memberClaudeControl talks to), as far as the app knows; undefined with
   *  none live here. */
  memberClaudePermissionMode(conversationId: string, participantId: string): ClaudePermissionMode | undefined {
    const mode = this.liveClaude(conversationId, participantId)?.permissionMode?.();
    return mode && isClaudePermissionMode(mode) ? mode : undefined;
  }

  /** Whether a live Claude Code process of the member was started in Bypass
   *  permissions (its key, warmAgentKey): one where Plan runs without asking. */
  memberClaudeBypassLaunched(conversationId: string, participantId: string): boolean {
    const scopeKey = warmAgentScopeKey({ conversationId, participantId, contextKey: "", idleTimeoutMs: 0 });
    return Array.from(this.entries.values()).some((entry) => entry.scopeKey === scopeKey && !entry.closed &&
      !processExited(entry.process) && claudeBypassKey(entry.key));
  }

  /** One of the CLI's own control requests, sent to the member's live Claude
   *  Code process: the one answering now, else any still open. Undefined when
   *  the member has no live Claude Code process on this device. */
  async memberClaudeControl(
    conversationId: string,
    participantId: string,
    request: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<Record<string, unknown> | undefined> {
    return this.liveClaude(conversationId, participantId)?.control?.(request, timeoutMs, signal);
  }

  /** The MCP servers of the member's live Claude Code process, for adding one
   *  (claude/claudeMcpServers.ts); undefined with none live on this device. */
  memberClaudeMcp(conversationId: string, participantId: string): MemberMcpServers | undefined {
    const entry = this.liveClaude(conversationId, participantId);
    if (!entry) return undefined;
    entry.claudeMcp ??= new ClaudeMcpServers(entry, (...command) => this.cli.claudeSettings.runClaude(...command));
    return entry.claudeMcp;
  }

  private liveClaude(conversationId: string, participantId: string): WarmAgentEntry | undefined {
    const scopeKey = warmAgentScopeKey({ conversationId, participantId, contextKey: "", idleTimeoutMs: 0 });
    const live = Array.from(this.entries.values())
      .filter((entry) => entry.scopeKey === scopeKey && !entry.closed && !processExited(entry.process) && entry.control);
    return live.find((item) => item.isReplyIdle?.() === false) ?? live[0];
  }

  /** The member's live Codex app-server, for signing its thread in to an MCP
   *  server: the one whose reply is in progress (an older process may still
   *  finish one), as memberClaudeControl picks. Undefined when the member has
   *  no live Codex process on this device, or its thread has not started yet. */
  memberCodexMcp(conversationId: string, participantId: string): CodexMcpSignIn | undefined {
    const scopeKey = warmAgentScopeKey({ conversationId, participantId, contextKey: "", idleTimeoutMs: 0 });
    const live = Array.from(this.entries.values())
      .filter((entry) => entry.scopeKey === scopeKey && !entry.closed && !processExited(entry.process) && entry.codexMcp);
    return (live.find((entry) => entry.codexReplying?.() === true) ?? live[0])?.codexMcp;
  }

  /** A changed agent environment waits for a busy member process (answering,
   *  or carrying background tasks) the way a Chrome switch does: the member's
   *  messages keep going into the session already running, which keeps the
   *  values it started with, as in the dedicated CLI, and nothing waits. Its
   *  first turn once that process is idle starts with the new values. A run
   *  that would not use that process anyway (a goal, or other settings changed
   *  too) gets the environment as it is now. The turn holds that process
   *  until `release` (called once the turn is over), so it is not replaced
   *  under the turn before the turn reaches it. */
  withBusyMemberEnvironment(...[participant, repoPath, kind, options]: MemberRunArgs): { options: CliAgentRunOptions; release: () => void } {
    const unchanged = { options, release: (): void => undefined };
    if (!options.warm || options.nativeGoal || kind !== "chat") return unchanged;
    const scopeKey = warmAgentScopeKey(options.warm);
    const busy = Array.from(this.entries.values()).find((entry) => entry.scopeKey === scopeKey && !entry.closed && entry.isIdle?.() === false);
    const running = busy ? warmKeyAgentEnvKey(busy.key) : undefined;
    if (!busy || running === undefined || running === (options.agentEnvKey ?? "") ||
      busy.key !== warmAgentKey(participant, repoPath, kind, { ...options, agentEnvKey: running })) {
      return unchanged;
    }
    void this.cli.cliRuns.writeDebugLog("cli.agent-environment-change-deferred", { participantId: options.warm.participantId });
    // A process started with these options (the busy one gone meanwhile) has
    // its values, and is judged as it was.
    return { options: { ...options, agentEnvKey: running, agentEnvGeneration: busy.environmentGeneration ?? 0 }, release: this.environment.hold(busy) };
  }

  /** Retire every warm process of one member, e.g. when the credential it was
   *  started with is removed; otherwise it would linger until the idle timeout. */
  async closeWarmAgents(conversationId: string, participantId: string, reason = "context-changed"): Promise<void> {
    const scopeKey = warmAgentScopeKey({ conversationId, participantId, contextKey: "", idleTimeoutMs: 0 });
    const entries = Array.from(this.entries.values()).filter((entry) => entry.scopeKey === scopeKey);
    for (const entry of entries) {
      this.entries.delete(entry.key);
      await this.cli.warmAgentClose.closeWarmAgent(entry, reason);
    }
  }

  /** The main session's force stop of a member: every process of its, here,
   *  killed (WarmAgentClose.killWarmAgent), a closing one included. */
  async killMemberProcesses(conversationId: string, participantId: string, reason: string): Promise<{ processes: number; survivors: number }> {
    const scopeKey = warmAgentScopeKey({ conversationId, participantId, contextKey: "", idleTimeoutMs: 0 });
    const entries = new Set([...this.entries.values(), ...this.cli.warmAgentClose.closingWarmAgents.keys(), ...this.cli.warmAgentClose.failedWarmClosures]
      .filter((entry) => entry.scopeKey === scopeKey));
    let processes = 0;
    let survivors = 0;
    for (const entry of entries) {
      if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
      const killed = await this.cli.warmAgentClose.killWarmAgent(entry, reason);
      processes += killed.signalled;
      survivors += killed.survivors;
    }
    return { processes, survivors };
  }

  /** What an earlier supervisor of this member's session left running when it
   *  died (the app was quit or crashed with it): no entry here knows those
   *  processes, and nothing reads them. Ended by their recorded identities. */
  endOrphanedMemberProcesses(conversationId: string, participantId: string): Promise<OrphanedSessionEnd> {
    if (!this.deps.nativeProcessDbPath || !usesNativeProcessRegistry()) return Promise.resolve({ processes: 0, survivors: 0, gone: true, unproven: [] });
    return endOrphanedNativeSession(this.deps.nativeProcessDbPath, warmAgentScopeKey({ conversationId, participantId, contextKey: "", idleTimeoutMs: 0 }));
  }

  async closeStaleWarmAgents(scopeKey: string, nextKey: string, closable: (entry: WarmAgentEntry) => boolean = () => true, reason = "context-changed"): Promise<void> {
    const stale = Array.from(this.entries.values()).filter((entry) => entry.scopeKey === scopeKey && entry.key !== nextKey && closable(entry));
    for (const entry of stale) {
      this.entries.delete(entry.key);
      await this.cli.warmAgentClose.closeWarmAgent(entry, reason);
    }
    // A process of this member still closing (replaced for a changed
    // environment, or by its idle timer): the next one starts once it has
    // gone, so two processes never hold the member's session at once.
    await this.environment.waitForClosing(scopeKey);
  }

  /** Returns the live warm process for `key`, waiting for any retiring one (unless `withRetiring`),
   *  closing stale processes in `scopeKey`, or creating one when none is reusable. */
  async acquireWarmEntry(
    key: string,
    scopeKey: string,
    conversationId: string | undefined,
    create: () => Promise<WarmAgentEntry>,
    withRetiring = false
  ): Promise<WarmAgentEntry> {
    if (this.admissionClosed(conversationId)) throw new Error(NATIVE_SESSIONS_SHUTTING_DOWN);
    const retiring = withRetiring ? undefined : this.entries.get(key)?.retiring;
    if (retiring) {
      await retiring;
      if (this.admissionClosed(conversationId)) throw new Error(NATIVE_SESSIONS_SHUTTING_DOWN);
    }
    const finishPreparation = this.beginWarmPreparation(key);
    try {
      await this.closeStaleWarmAgents(scopeKey, key);
      return await this.keptEntry(key, withRetiring) ?? await create();
    } finally {
      finishPreparation();
    }
  }

  /** The process kept for `key` when a turn can run on it; one that closed,
   *  broke, exited, is being retired (unless `withRetiring`) or is free and
   *  still on the CLI's account from before a switch is closed and
   *  forgotten, and a new one is to be started. */
  async keptEntry(key: string, withRetiring = false): Promise<WarmAgentEntry | undefined> {
    const kept = this.entries.get(key);
    const usable = kept && canTakeTurns(kept) && (withRetiring || !kept.retiring);
    const onEarlierAccount = usable && this.environment.replacedBySignIn(kept);
    if (!kept || (usable && !onEarlierAccount)) return kept;
    this.entries.delete(key);
    await this.cli.warmAgentClose.closeWarmAgent(kept, onEarlierAccount ? "sign-in-changed" : kept.unusable ? "unusable" : "stale");
    return undefined;
  }

  /** Retires a member's process after a run found it unusable (or without
   *  the app's tools): now, unless it works on a message taken into that
   *  run's turn (steer), whose reply closing it would end; then once that
   *  reply ends. Meanwhile a new run of
   *  the member waits for it (`retiring`, outside its preparation, so a quit
   *  or a chat's close never waits for it) and starts a new process. */
  async retireWarmAgent(key: string, entry: WarmAgentEntry, reason: string): Promise<void> {
    const retire = async (): Promise<void> => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      await this.cli.warmAgentClose.closeWarmAgent(entry, reason);
    };
    if (entry.retiring) return;
    if (!entry.servesJoinedReply?.() || entry.closed || processExited(entry.process)) {
      await retire();
      return;
    }
    void this.cli.cliRuns.writeDebugLog("cli-agent-warm-retire-deferred", { providerKind: entry.providerKind, reason });
    // Free once the joined reply has ended (a run queued behind it then
    // starts anew, as one queued behind a turn retired at once does).
    const whenFree = async (): Promise<void> => {
      while (!entry.closed && !processExited(entry.process) && entry.servesJoinedReply?.()) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!entry.closed) await retire();
    };
    entry.retiring = whenFree().catch(() => undefined);
  }

  scheduleWarmIdleTimer(entry: WarmAgentEntry, idleTimeoutMs: number): void {
    this.clearWarmIdleTimer(entry);
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined;
      // Still answering or still carrying background work: closing now would
      // destroy it. The process re-arms the timer when it becomes idle. A run
      // still admitted on it (a message taken into the turn of the run that
      // armed this, which ended first) re-arms it as it ends.
      if (entry.isIdle?.() === false || (entry.activeRuns ?? 0) > 0) {
        return;
      }
      this.entries.delete(entry.key);
      void this.cli.warmAgentClose.closeWarmAgent(entry, "idle-timeout");
    }, idleTimeoutMs);
    entry.idleTimer.unref();
  }

  createNativeGoalIdleMonitor(
    participant: ParticipantConfig,
    onOutput: CliAgentOutputCallback | undefined,
    warningMs = NATIVE_GOAL_IDLE_WARNING_MS
  ): { touch: () => void; close: () => void } {
    let timer: NodeJS.Timeout | undefined;
    let closed = false;
    const schedule = (): void => {
      if (closed) {
        return;
      }
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        timer = undefined;
        if (closed) {
          return;
        }
        const text = `${participant.label} has produced no provider output for 5 minutes. The native goal is still running and can be stopped.`;
        emitStatusRow(onOutput, text, "started");
        void this.cli.cliRuns.writeDebugLog("cli-agent-native-goal-idle-warning", {
          providerKind: participant.kind,
          participantId: participant.id,
          idleMs: warningMs
        });
      }, warningMs);
      timer.unref();
    };
    schedule();
    return {
      touch: schedule,
      close: (): void => {
        closed = true;
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
      }
    };
  }

  clearWarmIdleTimer(entry: WarmAgentEntry): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
  }
}
