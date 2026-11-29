import type { AgentContextUsage, ConversationKind, ParticipantConfig } from "../../../../shared/types";
import type { CodexServerRequestDelivery } from "../../codexApprovals";
import type { ParticipantRunResult } from "../../providers";
import { CLI_AGENT_COMPACT_TIMEOUT_MS, MAX_CLI_ERROR_CHARS } from "../constants";
import { emitLiveOutput, errorText, reportSessionId, resumeOnlyMissError, truncateText } from "../runs/outputText";
import { asRecord, stringField } from "../runs/records";
import type {
  CliAgentCodexServerRequestCallback, CliAgentCompactResult, CliAgentImageInput, CliAgentOutputCallback, CliAgentRunOptions,
  CliAgentSessionIdCallback, WarmAgentEntry
} from "../types";
import type { CliModules } from "../modules";
import type { CliDependencies } from "../dependencies";
import { grokAutoAnswer, grokMcpServers, grokPermissionPolicy, grokSessionMeta, grokSessionMode, type GrokAutoAnswer } from "./grokLaunch";
import {
  GROK_CANCEL_META, GROK_INITIALIZE_META, GROK_PERMISSION_METHOD, GROK_PLAN_APPROVAL_METHOD, grokContextUsage, grokModelState,
  grokPromptBlocks, grokToolActivity, isGrokSessionMissing, type GrokToolActivity
} from "./grokAcpEvents";

/** How long Grok has to answer the start of a session (initialize, new, resume). */
const GROK_SESSION_TIMEOUT_MS = 120_000;
/** How long a cancelled prompt has to come back as cancelled before the
 *  process is given up for another turn. */
const GROK_CANCEL_GRACE_MS = 10_000;

/** What one Grok process is started with. */
export interface GrokAcpLaunch {
  readonly cli: Pick<CliModules, "cliRuns" | "warmAgentClose">;
  readonly debugLogs: CliDependencies["debugLogs"];
  readonly child: Awaited<ReturnType<CliModules["warmAgents"]["spawnResidentProcess"]>>;
  readonly key: string;
  readonly scopeKey: string;
  readonly participant: ParticipantConfig;
  readonly repoPath: string | undefined;
  readonly kind: ConversationKind;
  readonly options: CliAgentRunOptions;
}

interface PendingRequest {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
}

interface GrokTurn {
  sessionId: string;
  startedAt: number;
  text: string;
  /** The next text chunk starts a new block (a tool ran since the last). */
  breakBeforeText: boolean;
  activity: Map<string, GrokToolActivity>;
  usedTokens?: number;
  /** Requests from Grok waiting on the User (a card each). */
  asks: Map<string, AbortController>;
  cancelled: boolean;
  /** What the app refused by itself (the member's rights), said with the reply. */
  warnings: string[];
  compaction: boolean;
  /** A compaction's figure after it (Grok's `auto_compact_completed`). */
  compactedTokens?: number;
  onOutput?: CliAgentOutputCallback;
  onRequest?: CliAgentCodexServerRequestCallback;
  /** Grok answered this turn (its first update): its session holds the message. */
  onTaken?: () => void;
  context?: AgentContextUsage;
  timer?: NodeJS.Timeout;
  timeoutMs: number;
  timeoutDeadline?: number;
  timeoutRemainingMs?: number;
  resolve: (stopReason: string) => void;
  reject: (error: Error) => void;
}

/**
 * One live `grok agent stdio` process (Agent Client Protocol over stdio,
 * grok 1.0.92). It holds one session: the member's, resumed with
 * `session/resume` when the member already has one (Grok answers it without
 * replaying the history), else made with `session/new`. A message is one
 * `session/prompt`; Stop is `session/cancel`, as Ctrl+C in Grok's terminal; a
 * compaction is the `/compact` command, as typed there. What Grok asks before
 * a tool runs (`session/request_permission`) and its plan approval
 * (`_x.ai/exit_plan_mode`) go to the chat's approval cards with Grok's own
 * choices. The protocol details follow T3 Code's Grok provider (MIT).
 */
export class GrokAcpProcess {
  private stdoutBuffer = "";
  private stderr = "";
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private closed = false;
  private initializing?: Promise<void>;
  private sessionId?: string;
  private sessionStarting?: Promise<string>;
  private model?: string;
  private windowTokens?: number;
  private turn?: GrokTurn;
  private lastContext?: AgentContextUsage;
  private entry?: WarmAgentEntry;

  constructor(private readonly launch: GrokAcpLaunch) {}

  start(): WarmAgentEntry {
    const { child } = this.launch;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.handleStdout(chunk));
    child.stderr.on("data", (chunk: string) => {
      this.stderr = truncateText(`${this.stderr}${chunk}`, MAX_CLI_ERROR_CHARS);
    });
    const ended = (error: Error): void => {
      this.closed = true;
      for (const request of this.pending.values()) {
        if (request.timer) clearTimeout(request.timer);
        request.reject(error);
      }
      this.pending.clear();
      this.turn?.reject(error);
    };
    child.stdin.on("error", ended);
    child.on("error", ended);
    child.on("close", (code, signal) => {
      const detail = signal ? ` after signal ${signal}` : code === null ? "" : ` with code ${code}`;
      ended(new Error(`grok agent process exited${detail}${!signal && this.stderr ? `: ${this.stderr}` : ""}`));
    });
    this.sessionId = this.launch.options.sessionId;
    this.entry = {
      key: this.launch.key,
      scopeKey: this.launch.scopeKey,
      providerKind: this.launch.participant.kind,
      process: child,
      queue: Promise.resolve(),
      closed: false,
      run: (prompt, signal, onOutput, onSessionId, timeoutMs, _goal, onRequest, claude, images) =>
        this.run(prompt, signal, onOutput, onSessionId, timeoutMs, onRequest, claude?.images ?? images),
      compact: (instructions, signal, onSessionId) => this.compact(instructions, signal, onSessionId)
    };
    return this.entry;
  }

  // ---- protocol ----------------------------------------------------------

  private write(message: Record<string, unknown>): Promise<void> {
    const { child } = this.launch;
    if (this.closed || child.exitCode !== null || child.killed) return Promise.reject(new Error("grok agent process is not running"));
    return new Promise<void>((resolve, reject) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`, (error) => error ? reject(error) : resolve());
    });
  }

  private request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    const id = this.nextRequestId++;
    return new Promise<unknown>((resolve, reject) => {
      const entry: PendingRequest = { method, resolve, reject };
      if (timeoutMs && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`grok ${method} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        entry.timer.unref();
      }
      this.pending.set(id, entry);
      this.write({ id, method, params }).catch((error) => {
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  private handleStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newline = this.stdoutBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line) this.handleLine(line);
      newline = this.stdoutBuffer.indexOf("\n");
    }
  }

  private handleLine(line: string): void {
    let record: Record<string, unknown> | undefined;
    try {
      record = asRecord(JSON.parse(line));
    } catch {
      return;
    }
    if (!record) return;
    const method = stringField(record, "method");
    const hasId = typeof record.id === "number" || typeof record.id === "string";
    if (!method && hasId) {
      this.handleResponse(record);
      return;
    }
    if (method && hasId) {
      this.handleAgentRequest(record.id as number | string, method, asRecord(record.params) ?? {});
      return;
    }
    if (method) this.handleNotification(method, asRecord(record.params) ?? {});
  }

  private handleResponse(record: Record<string, unknown>): void {
    const id = typeof record.id === "number" ? record.id : Number(record.id);
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if (pending.timer) clearTimeout(pending.timer);
    const error = asRecord(record.error);
    if (error) {
      pending.reject(new Error(grokErrorText(error) ?? `grok ${pending.method} failed`));
      return;
    }
    pending.resolve(record.result);
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    if (method === "_x.ai/models/update") {
      this.noteModelState(params);
      return;
    }
    if (method === "_x.ai/session_notification") {
      const update = asRecord(params.update);
      const after = update?.tokens_after;
      if (this.turn?.compaction && stringField(update ?? {}, "sessionUpdate") === "auto_compact_completed" && typeof after === "number") {
        this.turn.compactedTokens = after;
      }
      return;
    }
    if (method !== "session/update") return;
    const modeUpdate = asRecord(params.update);
    if (modeUpdate && stringField(modeUpdate, "sessionUpdate") === "current_mode_update" && stringField(params, "sessionId") === this.sessionId) {
      if (stringField(modeUpdate, "currentModeId") === "plan") this.inPlan = true;
      else this.leftPlan();
      return;
    }
    const turn = this.turn;
    if (!turn || stringField(params, "sessionId") !== turn.sessionId) return;
    const update = asRecord(params.update);
    if (!update) return;
    turn.onTaken?.();
    const totalTokens = asRecord(params._meta)?.totalTokens;
    if (typeof totalTokens === "number" && totalTokens > 0) turn.usedTokens = totalTokens;
    const kind = stringField(update, "sessionUpdate");
    if (kind === "agent_message_chunk") {
      const content = asRecord(update.content);
      const text = content && stringField(content, "type") === "text" ? stringField(content, "text") ?? "" : "";
      if (!text) return;
      const piece = turn.breakBeforeText && turn.text && !turn.text.endsWith("\n\n") ? `\n\n${text}` : text;
      turn.breakBeforeText = false;
      turn.text += piece;
      emitLiveOutput(turn.onOutput, "text", piece, turn.text);
      return;
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      const id = stringField(update, "toolCallId");
      if (!id) return;
      const previous = turn.activity.get(id);
      const activity = grokToolActivity(update, previous);
      if (!activity) return;
      turn.activity.set(id, activity);
      turn.breakBeforeText = true;
      const status = activity.status ?? (previous ? undefined : "started");
      if (!status || (previous?.status === status && previous.label === activity.label)) return;
      emitLiveOutput(turn.onOutput, "tool", `${activity.label}\n`, undefined, {
        activityKind: activity.kind,
        activityStatus: status,
        ...(activity.detail ? { activityDetail: activity.detail } : {}),
        activityItemId: id
      });
    }
  }

  private noteModelState(value: unknown): void {
    const state = grokModelState(value);
    if (state.model) this.model = state.model;
    if (state.windowTokens) this.windowTokens = state.windowTokens;
  }

  /** A request Grok sends the client: the permission prompt and the plan
   *  approval go to the chat; anything else this client does not offer. */
  private handleAgentRequest(id: number | string, method: string, params: Record<string, unknown>): void {
    if (method === "session/request_permission") {
      if (this.answerByRights(id, params)) return;
      void this.askUser(id, GROK_PERMISSION_METHOD, params, () => grokPermissionRefusal(params));
      return;
    }
    if (method === "_x.ai/exit_plan_mode" || method === "x.ai/exit_plan_mode") {
      void this.askUser(id, GROK_PLAN_APPROVAL_METHOD, params, () => ({ outcome: "request_changes" }));
      return;
    }
    // ask_user_question and the rest: members ask the User in their reply
    // (a `User choice:` block), so the question tool reports it cannot reach her.
    void this.write({
      id,
      error: {
        code: -32601,
        message: method.includes("ask_user_question")
          ? "The User is not asked from a question card here: ask in your reply instead."
          : `${method} is not supported by this client.`
      }
    }).catch(() => undefined);
  }

  /** What the member's rights answer by themselves (grokAutoAnswer): Grok's
   *  "allow once", or its "No" with the reason said in the reply. */
  private answerByRights(id: number | string, params: Record<string, unknown>): boolean {
    const turn = this.turn;
    if (!turn || turn.cancelled) return false;
    let auto: GrokAutoAnswer | undefined;
    try {
      auto = grokAutoAnswer(params, grokPermissionPolicy(this.launch.kind, this.launch.options));
    } catch {
      auto = undefined;
    }
    if (!auto) return false;
    const optionId = grokOptionId(params, auto.decision === "allow" ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"]);
    if (!optionId) return false;
    void this.launch.debugLogs?.write("cli.grok.permission-answered-by-rights", {
      sessionId: turn.sessionId,
      decision: auto.decision,
      what: auto.what.slice(0, 200)
    });
    if (auto.decision === "refuse") {
      turn.warnings.push(`Grok was not allowed to run ${auto.what.slice(0, 200)}: ${auto.reason}.`);
    }
    void this.write({ id, result: { outcome: { outcome: "selected", optionId } } }).catch(() => undefined);
    return true;
  }

  private async askUser(id: number | string, method: string, params: Record<string, unknown>, refusal: () => unknown): Promise<void> {
    const turn = this.turn;
    if (!turn || !turn.onRequest || turn.cancelled) {
      await this.write({ id, result: turn?.cancelled ? { outcome: { outcome: "cancelled" } } : refusal() }).catch(() => undefined);
      return;
    }
    const key = `${typeof id}:${String(id)}`;
    const controller = new AbortController();
    turn.asks.set(key, controller);
    this.pauseTimer(turn);
    let delivered!: (delivery: CodexServerRequestDelivery) => void;
    let notDelivered!: (error: Error) => void;
    const responseDelivered = new Promise<CodexServerRequestDelivery>((resolve, reject) => { delivered = resolve; notDelivered = reject; });
    void responseDelivered.catch(() => undefined);
    let result: unknown;
    try {
      result = await turn.onRequest({ id, method, params, signal: controller.signal, responseDelivered });
    } catch {
      result = controller.signal.aborted && turn.cancelled ? { outcome: { outcome: "cancelled" } } : refusal();
    }
    // The turn ended meanwhile (Stop answered it as cancelled): this answer
    // reaches nobody, and whoever waits on it hears so.
    if (!turn.asks.delete(key)) {
      notDelivered(new Error("The Grok turn ended before this decision could be delivered."));
      return;
    }
    try {
      await this.write({ id, result });
    } catch (error) {
      notDelivered(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (method === GROK_PLAN_APPROVAL_METHOD) this.notePlanAnswer(result);
    delivered({ turnActive: this.turn === turn });
    this.resumeTimer(turn);
  }

  /** Grok leaves Plan on an approved or quit plan, as its dialog does: the
   *  member's saved mode follows (CliAgentWarmOptions.onCliPermissionMode). */
  private notePlanAnswer(result: unknown): void {
    const outcome = stringField(asRecord(result) ?? {}, "outcome");
    if (outcome === "approved" || outcome === "abandoned") this.leftPlan();
  }

  private inPlan = false;

  private leftPlan(): void {
    if (!this.inPlan) return;
    this.inPlan = false;
    try {
      this.launch.options.warm?.onCliPermissionMode?.("default");
    } catch {
      // The member's saved mode is the chat's to keep; the process goes on.
    }
  }

  // ---- session -----------------------------------------------------------

  private initialize(): Promise<void> {
    this.initializing ??= this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "AccordAgents", version: "1" },
      _meta: GROK_INITIALIZE_META
    }, GROK_SESSION_TIMEOUT_MS).then((result) => {
      this.noteModelState(asRecord(asRecord(result)?._meta)?.modelState);
    });
    return this.initializing;
  }

  /** The member's session: resumed, or a new one. Reports its id at once,
   *  unless `deferNew`: a new session whose first message carries the
   *  member's instructions is reported once Grok took that message. */
  private ensureSession(onSessionId: CliAgentSessionIdCallback | undefined, deferNew = false): Promise<string> {
    if (this.sessionStarting) return this.sessionStarting;
    this.sessionStarting = this.startSession(onSessionId, deferNew).catch((error) => {
      this.sessionStarting = undefined;
      throw error;
    });
    return this.sessionStarting;
  }

  private sessionRestarted = false;

  private async startSession(onSessionId: CliAgentSessionIdCallback | undefined, deferNew: boolean): Promise<string> {
    await this.initialize();
    const cwd = this.launch.repoPath ?? process.cwd();
    const mcpServers = grokMcpServers(this.launch.options);
    const mode = grokSessionMode(this.launch.kind, this.launch.options);
    const _meta = grokSessionMeta(mode);
    let result: Record<string, unknown> | undefined;
    let resumed = false;
    if (this.sessionId) {
      try {
        result = asRecord(await this.request("session/resume", { sessionId: this.sessionId, cwd, mcpServers, _meta }, GROK_SESSION_TIMEOUT_MS));
        resumed = true;
      } catch (error) {
        if (!isGrokSessionMissing(errorText(error))) throw error;
        if (this.launch.options.resumeOnly) throw resumeOnlyMissError("Grok", error);
        void this.launch.debugLogs?.write("cli.grok.resume-missed", { sessionId: this.sessionId, error: errorText(error) });
        this.sessionId = undefined;
        this.sessionRestarted = true;
      }
    }
    if (!this.sessionId) {
      result = asRecord(await this.request("session/new", { cwd, mcpServers, _meta }, GROK_SESSION_TIMEOUT_MS));
      const sessionId = stringField(result ?? {}, "sessionId");
      if (!sessionId) throw new Error("grok session/new returned no session id");
      this.sessionId = sessionId;
    }
    this.noteModelState(result?.models);
    if (resumed || !deferNew) reportSessionId(onSessionId, this.sessionId);
    // Plan is Grok's conversation mode (its Shift+Tab cycle's Plan); a session
    // resumed out of Plan is put back in its ordinary mode.
    if (mode.plan || resumed) {
      await this.request("session/set_mode", { sessionId: this.sessionId, modeId: mode.plan ? "plan" : "default" }, GROK_SESSION_TIMEOUT_MS);
      this.inPlan = mode.plan;
    }
    await this.applyModelChoice(this.sessionId, result);
    return this.sessionId;
  }

  /** The member's model and effort, as Grok's own config options (its
   *  `/model` and `/effort`); none set, the session keeps Grok's own. An
   *  effort the model does not take (Extra High on grok-4.5) Grok refuses
   *  ("unknown reasoning_effort value"): it is not sent, and the model keeps
   *  its own effort, as when the model is switched in Grok's terminal. */
  private async applyModelChoice(sessionId: string, setup: Record<string, unknown> | undefined): Promise<void> {
    let options = grokConfigOptions(setup);
    const model = this.launch.participant.model?.trim();
    if (model && model !== grokConfigValue(options, "model")) {
      const changed = await this.request("session/set_config_option", { sessionId, configId: "model", value: model }, GROK_SESSION_TIMEOUT_MS);
      this.model = model;
      const after = grokConfigOptions(asRecord(changed));
      if (after.length > 0) options = after;
    }
    const effort = this.launch.participant.reasoningEffort;
    if (!effort || effort === grokConfigValue(options, "reasoning_effort")) return;
    const offered = grokConfigChoices(options, "reasoning_effort");
    if (offered.length > 0 && !offered.includes(effort)) {
      void this.launch.debugLogs?.write("cli.grok.effort-not-offered", { model: model ?? grokConfigValue(options, "model"), effort, offered });
      return;
    }
    await this.request("session/set_config_option", { sessionId, configId: "reasoning_effort", value: effort }, GROK_SESSION_TIMEOUT_MS);
  }

  // ---- turns -------------------------------------------------------------

  private async run(
    prompt: string,
    signal: AbortSignal | undefined,
    onOutput: CliAgentOutputCallback | undefined,
    onSessionId: CliAgentSessionIdCallback | undefined,
    timeoutMsOverride: number | undefined,
    onRequest: CliAgentCodexServerRequestCallback | undefined,
    images: CliAgentImageInput[] | undefined
  ): Promise<ParticipantRunResult> {
    const startedAt = Date.now();
    if (signal?.aborted) throw new Error("grok turn was cancelled");
    const freshSession = !this.sessionId;
    const role = this.launch.options.role;
    // A new session hears the member's instructions with its first message
    // (`--rules` does not reach `grok agent`).
    const usesRolePrompt = Boolean(role && freshSession);
    const sessionId = await this.ensureSession(onSessionId, usesRolePrompt);
    const text = usesRolePrompt && role
      ? role.promptFallbackPrompt
      : this.sessionRestarted && this.launch.options.resumeFallbackPrompt ? this.launch.options.resumeFallbackPrompt : prompt;
    const timeoutMs = timeoutMsOverride ?? this.launch.cli.cliRuns.runTimeoutMs;
    // That session is the member's once Grok took its first message: one that
    // failed before Grok answered anything is dropped, so the next message
    // starts a new one with the instructions again.
    let taken = !usesRolePrompt;
    const take = (): void => {
      if (taken) return;
      taken = true;
      reportSessionId(onSessionId, sessionId);
    };
    let turn: Awaited<ReturnType<GrokAcpProcess["prompt"]>>;
    try {
      turn = await this.prompt(sessionId, grokPromptBlocks(text, images), { signal, onOutput, onRequest, timeoutMs, compaction: false, onTaken: take });
    } catch (error) {
      if (!taken && this.sessionId === sessionId) {
        this.sessionId = undefined;
        this.sessionStarting = undefined;
      }
      throw error;
    }
    take();
    const restarted = this.sessionRestarted;
    this.sessionRestarted = false;
    return {
      participant: this.launch.participant,
      ok: true,
      content: turn.text.trim(),
      durationMs: Date.now() - startedAt,
      sessionId,
      ...(restarted ? { sessionRestarted: true } : {}),
      roleRuntime: usesRolePrompt ? "prompt-fallback" : undefined,
      contextUsage: this.lastContext,
      ...(turn.warnings.length > 0 ? { warnings: turn.warnings } : {})
    };
  }

  private async compact(instructions: string | undefined, signal: AbortSignal | undefined, onSessionId: CliAgentSessionIdCallback | undefined): Promise<CliAgentCompactResult> {
    const sessionId = await this.ensureSession(onSessionId);
    const command = instructions?.trim() ? `/compact ${instructions.trim()}` : "/compact";
    const done = await this.prompt(sessionId, grokPromptBlocks(command, undefined), {
      signal,
      timeoutMs: this.launch.options.timeoutMs && this.launch.options.timeoutMs > 0 ? this.launch.options.timeoutMs : CLI_AGENT_COMPACT_TIMEOUT_MS,
      compaction: true
    });
    // Only the figure Grok gave after compacting: none, the meter is not
    // told the old one again.
    return { participant: this.launch.participant, ok: true, sessionId, providerNative: true, ...(done.context ? { contextUsage: done.context } : {}) };
  }

  private prompt(
    sessionId: string,
    blocks: Array<Record<string, unknown>>,
    input: {
      signal?: AbortSignal; onOutput?: CliAgentOutputCallback; onRequest?: CliAgentCodexServerRequestCallback;
      timeoutMs: number; compaction: boolean; onTaken?: () => void;
    }
  ): Promise<{ text: string; stopReason: string; warnings: string[]; context?: AgentContextUsage }> {
    if (this.turn) return Promise.reject(new Error("grok is already working on a turn in this process"));
    return new Promise((resolve, reject) => {
      let settled = false;
      const turn: GrokTurn = {
        sessionId,
        startedAt: Date.now(),
        text: "",
        breakBeforeText: false,
        activity: new Map(),
        asks: new Map(),
        cancelled: false,
        warnings: [],
        compaction: input.compaction,
        onOutput: input.onOutput,
        onRequest: input.onRequest,
        onTaken: input.onTaken,
        timeoutMs: input.timeoutMs,
        resolve: (stopReason) => finish(() => {
          // Stop. A "No" to one of its prompts ends Grok's turn too
          // (`cancelled`), as in its terminal: that turn ends as it is.
          if (turn.cancelled) {
            reject(new Error(turn.compaction ? "Grok compaction was cancelled" : "grok turn was cancelled"));
            return;
          }
          if (stopReason === "max_tokens" || stopReason === "max_turn_requests" || stopReason === "refusal") {
            turn.warnings.push(`Grok ended the turn early (${stopReason.replace(/_/g, " ")}).`);
          }
          resolve({ text: turn.text, stopReason, warnings: turn.warnings, context: turn.context });
        }),
        reject: (error) => finish(() => reject(error))
      };
      const onAbort = (): void => { void this.cancel(turn); };
      const finish = (callback: () => void): void => {
        if (settled) return;
        settled = true;
        if (turn.timer) clearTimeout(turn.timer);
        input.signal?.removeEventListener("abort", onAbort);
        for (const controller of turn.asks.values()) controller.abort(new Error("Grok turn ended before the approval was answered."));
        turn.asks.clear();
        if (this.turn === turn) this.turn = undefined;
        const context = turn.compaction
          ? grokContextUsage(turn.compactedTokens, this.windowTokens, this.model)
          : grokContextUsage(turn.usedTokens, this.windowTokens, this.model);
        turn.context = context;
        if (context) this.lastContext = context;
        callback();
      };
      this.turn = turn;
      this.armTimer(turn, input.timeoutMs);
      input.signal?.addEventListener("abort", onAbort, { once: true });
      this.request("session/prompt", { sessionId, prompt: blocks })
        .then((result) => {
          const record = asRecord(result) ?? {};
          const total = asRecord(record._meta)?.totalTokens;
          if (typeof total === "number" && total > 0 && !turn.compaction) turn.usedTokens = total;
          turn.resolve(stringField(record, "stopReason") ?? "end_turn");
        })
        .catch((error) => turn.reject(error instanceof Error ? error : new Error(String(error))));
      if (input.signal?.aborted) onAbort();
    });
  }

  /** Stop, as Ctrl+C in Grok's terminal: its asks are withdrawn, and the
   *  prompt comes back cancelled. A Grok that does not answer the cancel in
   *  time leaves the process unusable, so the next turn starts a new one. */
  private async cancel(turn: GrokTurn): Promise<void> {
    if (turn.cancelled || this.turn !== turn) return;
    turn.cancelled = true;
    for (const controller of turn.asks.values()) controller.abort(new Error("Stopped by user."));
    await this.write({ method: "session/cancel", params: { sessionId: turn.sessionId, _meta: GROK_CANCEL_META } }).catch(() => undefined);
    const grace = setTimeout(() => {
      if (this.turn !== turn) return;
      if (this.entry) this.entry.unusable = true;
      void this.launch.debugLogs?.write("cli.grok.cancel-unanswered", { sessionId: turn.sessionId });
      turn.reject(new Error("grok turn was cancelled"));
    }, GROK_CANCEL_GRACE_MS);
    grace.unref();
  }

  private armTimer(turn: GrokTurn, delayMs: number): void {
    if (delayMs <= 0) return;
    if (turn.timer) clearTimeout(turn.timer);
    turn.timeoutRemainingMs = delayMs;
    turn.timeoutDeadline = Date.now() + delayMs;
    turn.timer = setTimeout(() => {
      void this.cancel(turn);
      // Grok may still be working on it: the next turn gets a new process.
      if (this.entry) this.entry.unusable = true;
      turn.reject(new Error(`grok agent timed out after ${turn.timeoutMs}ms`));
    }, delayMs);
    turn.timer.unref();
  }

  /** The turn's time does not run while the User decides a card. */
  private pauseTimer(turn: GrokTurn): void {
    if (!turn.timer) return;
    clearTimeout(turn.timer);
    turn.timer = undefined;
    turn.timeoutRemainingMs = Math.max(1, (turn.timeoutDeadline ?? Date.now()) - Date.now());
  }

  private resumeTimer(turn: GrokTurn): void {
    if (turn.asks.size > 0 || turn.timer || !turn.timeoutRemainingMs || this.turn !== turn) return;
    this.armTimer(turn, turn.timeoutRemainingMs);
  }
}

/** The id of Grok's first offered choice of these kinds. */
function grokOptionId(params: Record<string, unknown>, kinds: string[]): string | undefined {
  const options = Array.isArray(params.options) ? params.options.map(asRecord) : [];
  for (const kind of kinds) {
    const option = options.find((item) => item && stringField(item, "kind") === kind);
    const id = option ? stringField(option, "optionId") : undefined;
    if (id) return id;
  }
  return undefined;
}

/** What Grok gets when nobody can answer its prompt: its own "No" (reject
 *  once), or a cancel where it offers none. */
function grokPermissionRefusal(params: Record<string, unknown>): unknown {
  const options = Array.isArray(params.options) ? params.options.map(asRecord) : [];
  const reject = options.find((option) => option && stringField(option, "kind") === "reject_once")
    ?? options.find((option) => option && stringField(option, "kind") === "reject_always");
  const optionId = reject ? stringField(reject, "optionId") : undefined;
  return optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } };
}

/** Grok's error as its terminal says it: the JSON-RPC message ("Rate
 *  limited") with what it carries ("API error (status 429 ...): You've used
 *  all the included free usage ..."). */
export function grokErrorText(error: Record<string, unknown>): string | undefined {
  const message = stringField(error, "message")?.trim();
  const data = error.data;
  const detail = (typeof data === "string" ? data : stringField(asRecord(data) ?? {}, "message"))?.trim();
  if (!detail || message?.includes(detail)) return message || undefined;
  return message ? `${message}: ${detail}` : detail;
}

/** Grok's session config options (`configOptions` of session/new, load and
 *  set_config_option). */
function grokConfigOptions(result: Record<string, unknown> | undefined): Record<string, unknown>[] {
  return Array.isArray(result?.configOptions) ? result.configOptions.map(asRecord).filter((option): option is Record<string, unknown> => Boolean(option)) : [];
}

function grokConfigValue(options: Record<string, unknown>[], id: string): string | undefined {
  const option = options.find((item) => stringField(item, "id") === id);
  return option ? stringField(option, "currentValue") : undefined;
}

/** The values a config option offers now (`options: [{ value, name }]`). */
function grokConfigChoices(options: Record<string, unknown>[], id: string): string[] {
  const option = options.find((item) => stringField(item, "id") === id);
  const choices = Array.isArray(option?.options) ? option.options : [];
  return choices.map((choice) => {
    const record = asRecord(choice);
    return record ? stringField(record, "value") ?? stringField(record, "id") : undefined;
  }).filter((value): value is string => Boolean(value));
}
