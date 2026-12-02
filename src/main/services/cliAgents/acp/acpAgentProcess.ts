import type { AgentContextUsage } from "../../../../shared/types";
import { acpPlanOp } from "../../../../shared/taskPlan";
import type { CodexServerRequestDelivery } from "../../codexApprovals";
import type { ParticipantRunResult } from "../../providers";
import { CLI_AGENT_COMPACT_TIMEOUT_MS, MAX_CLI_ERROR_CHARS } from "../constants";
import { emitLiveOutput, errorText, reportSessionId, resumeOnlyMissError, truncateText } from "../runs/outputText";
import { asRecord, stringField } from "../runs/records";
import type {
  CliAgentCodexServerRequestCallback, CliAgentCompactResult, CliAgentImageInput, CliAgentOutputCallback, CliAgentRunOptions,
  CliAgentSessionIdCallback, WarmAgentEntry
} from "../types";
import type { AcpAutoAnswer } from "./acpRights";
import { acpContextUsage, acpErrorText, acpOptionId, acpPermissionRefusal, acpPromptBlocks } from "./acpProtocol";

export { acpContextUsage, acpErrorText, acpPromptBlocks };

/** How long the CLI has to answer the start of a session (initialize, new, resume). */
export const ACP_SESSION_TIMEOUT_MS = 120_000;
/** How long a cancelled prompt has to come back as cancelled before the
 *  process is given up for another turn. */
const ACP_CANCEL_GRACE_MS = 10_000;
/** How long a mid-turn steer waits for a starting turn to send its prompt,
 *  and for the CLI to close that prompt once the steering prompt is sent. */
const ACP_STEER_WAIT_MS = 15_000;
const ACP_STEER_HANDOVER_TIMEOUT_MS = 10_000;
/** How long an abandoned orphan steer prompt gets to settle as cancelled
 *  before its process is terminated to prevent duplicate execution. */
const ACP_STEER_CANCEL_GRACE_MS = 2_000;

export type { AcpAgentNames, AcpProcessLaunch, AcpToolActivity, AcpTurnTokens } from "./acpTypes";
import type { AcpAgentNames, AcpProcessLaunch, AcpToolActivity, AcpTurnTokens } from "./acpTypes";

type AcpResponseAnswer = { ok: true; result: unknown } | { ok: false; error: Error };

interface PendingRequest {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  /** Runs synchronously inside handleResponse before the next line in the same
   *  stdout chunk is processed (used to hand over a steered turn atomically). */
  onResponse?: (answer: AcpResponseAnswer) => void;
  timer?: NodeJS.Timeout;
}

interface AcpTurnSteerHandover {
  /** Called synchronously when the running prompt finishes on the wire: swaps
   *  `this.turn` to the steering prompt before any further stdout lines arrive. */
  handOver: () => void;
  /** Called if the running turn ends abnormally before its prompt response. */
  abort: () => void;
  /** Settled once this steer attempt has either handed over or failed. */
  settled: Promise<void>;
}

interface AcpTurn extends AcpTurnTokens {
  sessionId: string;
  text: string;
  /** The next text chunk starts a new block (a tool ran since the last). */
  breakBeforeText: boolean;
  activity: Map<string, AcpToolActivity>;
  /** Requests from the CLI waiting on the User (a card each). */
  asks: Map<string, AbortController>;
  cancelled: boolean;
  /** True when a mid-turn steering prompt took this turn over cleanly. */
  steeredOut: boolean;
  /** Pending steer waiting for this turn's prompt response to hand over. */
  steeredBy?: AcpTurnSteerHandover;
  /** What the app refused by itself (the member's rights), said with the reply. */
  warnings: string[];
  onOutput?: CliAgentOutputCallback;
  onRequest?: CliAgentCodexServerRequestCallback;
  /** The CLI answered this turn (its first update): its session holds the message. */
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
 * One live Agent Client Protocol agent over stdio (`grok agent stdio`, `agy
 * acp`). It holds one session: the member's, resumed when the member already
 * has one, else a new one. A message is one `session/prompt`; Stop is
 * `session/cancel`, as Ctrl+C in the CLI's terminal; a compaction is its
 * `/compact` command, as typed there. What the CLI asks before a tool runs
 * (`session/request_permission`) goes to the chat's approval cards with the
 * CLI's own choices, unless the member's rights answer it (autoAnswer). Each
 * CLI says how its sessions open, what its tools are called and what its
 * updates count.
 */
export abstract class AcpAgentProcess {
  protected abstract readonly names: AcpAgentNames;
  /** Whether sending a second `session/prompt` mid-turn steers the running
   *  turn (Antigravity ACP 1.5.22+); opt-in per CLI. */
  protected readonly supportsSteer: boolean = false;
  /** Handover and orphan-cancel timeouts; tests shorten them. */
  steerHandoverTimeoutMs = ACP_STEER_HANDOVER_TIMEOUT_MS;
  steerCancelGraceMs = ACP_STEER_CANCEL_GRACE_MS;
  private stdoutBuffer = "";
  private stderr = "";
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private closed = false;
  private initializing?: Promise<void>;
  protected sessionId?: string;
  private sessionStarting?: Promise<string>;
  private sessionRestarted = false;
  /** A new session not yet told to the chat: it is the member's once the
   *  CLI took its first message. */
  private unreportedSession = false;
  /** A turn has entered `run()` and is opening its session / running
   *  `beforeTurn` before sending `session/prompt`. */
  private startingTurn = false;
  private turn?: AcpTurn;
  private lastContext?: AgentContextUsage;
  private entry?: WarmAgentEntry;
  protected turnOptions: CliAgentRunOptions;

  constructor(protected readonly launch: AcpProcessLaunch) {
    this.turnOptions = launch.options;
  }

  setTurnOptions(options: CliAgentRunOptions): void {
    this.turnOptions = { ...options, images: undefined };
  }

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
      const requests = [...this.pending.values()];
      this.pending.clear();
      for (const request of requests) {
        if (request.timer) clearTimeout(request.timer);
        request.onResponse?.({ ok: false, error });
        request.reject(error);
      }
      this.turn?.reject(error);
    };
    child.stdin.on("error", ended);
    child.on("error", ended);
    child.on("close", (code, signal) => {
      const detail = signal ? ` after signal ${signal}` : code === null ? "" : ` with code ${code}`;
      ended(new Error(`${this.names.process} process exited${detail}${!signal && this.stderr ? `: ${this.stderr}` : ""}`));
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
      ...(this.supportsSteer ? {
        steerAcp: (prompt, signal, onOutput, onSessionId, timeoutMs, onRequest, images) =>
          this.steer(prompt, signal, onOutput, onSessionId, timeoutMs, onRequest, images)
      } : {}),
      compact: (instructions, signal, onSessionId) => this.compact(instructions, signal, onSessionId),
      setTurnOptions: (options) => this.setTurnOptions(options)
    };
    return this.entry;
  }

  // ---- what each CLI says ------------------------------------------------

  /** `_meta` of `initialize`. */
  protected initializeMeta(): Record<string, unknown> | undefined {
    return undefined;
  }

  protected onInitialized(_result: Record<string, unknown> | undefined): void {}

  protected abstract newSession(cwd: string): Promise<Record<string, unknown> | undefined>;

  protected abstract resumeSession(sessionId: string, cwd: string): Promise<Record<string, unknown> | undefined>;

  /** The CLI cannot find the session it was asked to resume. */
  protected abstract isSessionMissing(error: unknown): boolean;

  /** After the session opened (or reopened): its mode, model and effort. */
  protected abstract prepareSession(sessionId: string, opened: Record<string, unknown> | undefined, resumed: boolean): Promise<void>;

  /** Right before each turn's prompt on an already-open session (e.g. a mode
   *  changed since the last turn). */
  protected async beforeTurn(_sessionId: string): Promise<void> {}

  /** A notification of the CLI's own (its extensions, a mode change):
   *  true when it is handled and the turn has nothing to read in it. */
  protected handleOwnNotification(_method: string, _params: Record<string, unknown>): boolean {
    return false;
  }

  /** What one update of the turn counts besides its text and tools. */
  protected noteTurnUpdate(_turn: AcpTurnTokens, _update: Record<string, unknown>, _params: Record<string, unknown>): void {}

  /** What the turn's result carries besides its text (agy's own question,
   *  left for the User when it ended its turn). */
  protected turnResultExtras(): Partial<ParticipantRunResult> {
    return {};
  }

  /** What the prompt's own result counts. */
  protected notePromptResult(_turn: AcpTurnTokens, _result: Record<string, unknown>): void {}

  protected abstract toolActivity(update: Record<string, unknown>, previous: AcpToolActivity | undefined): AcpToolActivity | undefined;

  /** The member's rights' own answer to a permission prompt, or none. */
  protected abstract autoAnswer(params: Record<string, unknown>): AcpAutoAnswer | undefined;

  /** A request of the CLI's own (a plan approval): true when handled. */
  protected handleOwnRequest(_id: number | string, _method: string, _params: Record<string, unknown>): boolean {
    return false;
  }

  protected onAnswerDelivered(_method: string, _result: unknown): void {}

  /** `_meta` of `session/cancel`. */
  protected cancelMeta(): Record<string, unknown> | undefined {
    return undefined;
  }

  protected abstract contextUsage(usedTokens: number | undefined): AgentContextUsage | undefined;

  /** The turn running now, for the CLI's own notifications that count it. */
  protected runningTurn(): AcpTurnTokens | undefined {
    return this.turn;
  }

  // ---- protocol ----------------------------------------------------------

  private write(message: Record<string, unknown>): Promise<void> {
    const { child } = this.launch;
    if (this.closed || child.exitCode !== null || child.killed) return Promise.reject(new Error(`${this.names.process} process is not running`));
    return new Promise<void>((resolve, reject) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`, (error) => error ? reject(error) : resolve());
    });
  }

  protected request(method: string, params: unknown, timeoutMs?: number, onResponse?: (answer: AcpResponseAnswer) => void): Promise<unknown> {
    const id = this.nextRequestId++;
    return new Promise<unknown>((resolve, reject) => {
      const entry: PendingRequest = { method, resolve, reject, ...(onResponse ? { onResponse } : {}) };
      if (timeoutMs && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          const error = new Error(`${this.names.cli} ${method} timed out after ${timeoutMs}ms`);
          entry.onResponse?.({ ok: false, error });
          reject(error);
        }, timeoutMs);
        entry.timer.unref();
      }
      this.pending.set(id, entry);
      this.write({ id, method, params }).catch((error) => {
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        const err = error instanceof Error ? error : new Error(String(error));
        entry.onResponse?.({ ok: false, error: err });
        reject(err);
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
      const err = new Error(acpErrorText(error) ?? `${this.names.cli} ${pending.method} failed`);
      pending.onResponse?.({ ok: false, error: err });
      pending.reject(err);
      return;
    }
    pending.onResponse?.({ ok: true, result: record.result });
    pending.resolve(record.result);
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    if (this.handleOwnNotification(method, params) || method !== "session/update") return;
    const turn = this.turn;
    if (!turn || stringField(params, "sessionId") !== turn.sessionId) return;
    const update = asRecord(params.update);
    if (!update) return;
    turn.onTaken?.();
    this.noteTurnUpdate(turn, update, params);
    const kind = stringField(update, "sessionUpdate");
    // The agent's own plan (Grok's todo list): the whole list each time.
    if (kind === "plan") {
      const planOp = acpPlanOp(update);
      if (planOp) turn.onOutput?.({ kind: "tool", text: "", planOp });
      return;
    }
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
      const activity = this.toolActivity(update, previous);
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

  /** A request the CLI sends the client: its permission prompt goes to the
   *  chat (or the member's rights answer it); anything else this client does
   *  not offer. */
  private handleAgentRequest(id: number | string, method: string, params: Record<string, unknown>): void {
    if (method === "session/request_permission") {
      // A prompt about a tool: the CLI took the message.
      this.turn?.onTaken?.();
      if (this.answerByRights(id, params)) return;
      void this.askUser(id, this.names.permissionMethod, params, () => acpPermissionRefusal(params));
      return;
    }
    if (this.handleOwnRequest(id, method, params)) return;
    void this.write({ id, error: { code: -32601, message: `${method} is not supported by this client.` } }).catch(() => undefined);
  }

  /** What the member's rights answer by themselves (autoAnswer): the CLI's
   *  "allow once", or its "No" with the reason said in the reply. */
  private answerByRights(id: number | string, params: Record<string, unknown>): boolean {
    const turn = this.turn;
    if (!turn || turn.cancelled) return false;
    let auto: AcpAutoAnswer | undefined;
    try {
      auto = this.autoAnswer(params);
    } catch {
      auto = undefined;
    }
    if (!auto) return false;
    // Rights allow this one call, never a standing grant the CLI would keep
    // after they change: without a once choice the User decides.
    const optionId = acpOptionId(params, auto.decision === "allow" ? ["allow_once"] : ["reject_once", "reject_always"]);
    if (!optionId) return false;
    void this.launch.debugLogs?.write(`${this.names.log}.permission-answered-by-rights`, {
      sessionId: turn.sessionId,
      decision: auto.decision,
      what: auto.what.slice(0, 200)
    });
    if (auto.decision === "refuse") {
      turn.warnings.push(`${this.names.display} was not allowed to run ${auto.what.slice(0, 200)}: ${auto.reason}.`);
    }
    void this.write({ id, result: { outcome: { outcome: "selected", optionId } } }).catch(() => undefined);
    return true;
  }

  /** Asks the User on a card and answers the CLI with what she decided;
   *  `refusal` when she cannot be asked or the card failed, `cancelled`
   *  (ACP's own cancelled permission outcome by default) once Stop ended
   *  the turn. */
  protected async askUser(
    id: number | string,
    method: string,
    params: Record<string, unknown>,
    refusal: () => unknown,
    cancelled: () => unknown = () => ({ outcome: { outcome: "cancelled" } })
  ): Promise<void> {
    const turn = this.turn;
    if (!turn || !turn.onRequest || turn.cancelled) {
      await this.write({ id, result: turn?.cancelled ? cancelled() : refusal() }).catch(() => undefined);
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
      result = controller.signal.aborted && turn.cancelled ? cancelled() : refusal();
    }
    // The turn ended meanwhile (Stop answered it as cancelled): this answer
    // reaches nobody, and whoever waits on it hears so.
    if (!turn.asks.delete(key)) {
      notDelivered(new Error(`The ${this.names.display} turn ended before this decision could be delivered.`));
      return;
    }
    try {
      await this.write({ id, result });
    } catch (error) {
      notDelivered(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    this.onAnswerDelivered(method, result);
    delivered({ turnActive: this.turn === turn });
    this.resumeTimer(turn);
  }

  // ---- session -----------------------------------------------------------

  private initialize(): Promise<void> {
    const meta = this.initializeMeta();
    this.initializing ??= this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "AccordAgents", version: "1" },
      ...(meta ? { _meta: meta } : {})
    }, ACP_SESSION_TIMEOUT_MS).then((result) => this.onInitialized(asRecord(result)));
    return this.initializing;
  }

  /** The member's session: resumed, or a new one. Reports its id once it is
   *  set up, unless `deferNew` (a turn): a new session is reported once the
   *  CLI took its first message, which carries the member's instructions or
   *  what a lost session held. `mustResume` (a compaction): the member's own
   *  session or none. */
  private ensureSession(onSessionId: CliAgentSessionIdCallback | undefined, deferNew = false, mustResume = false): Promise<string> {
    if (this.sessionStarting) return this.sessionStarting;
    this.sessionStarting = this.startSession(onSessionId, deferNew, mustResume).catch((error) => {
      this.sessionStarting = undefined;
      throw error;
    });
    return this.sessionStarting;
  }

  private async startSession(onSessionId: CliAgentSessionIdCallback | undefined, deferNew: boolean, mustResume: boolean): Promise<string> {
    await this.initialize();
    if (mustResume && !this.sessionId) throw new Error(`${this.names.display} has no session to continue.`);
    const cwd = this.launch.repoPath ?? process.cwd();
    let opened: Record<string, unknown> | undefined;
    let resumed = false;
    if (this.sessionId) {
      try {
        opened = await this.resumeSession(this.sessionId, cwd);
        resumed = true;
      } catch (error) {
        if (!this.isSessionMissing(error)) throw error;
        if (this.launch.options.resumeOnly || mustResume) throw resumeOnlyMissError(this.names.display, error);
        void this.launch.debugLogs?.write(`${this.names.log}.resume-missed`, { sessionId: this.sessionId, error: errorText(error) });
        this.sessionId = undefined;
        this.sessionRestarted = true;
      }
    }
    if (!this.sessionId) {
      opened = await this.newSession(cwd);
      const sessionId = stringField(opened ?? {}, "sessionId");
      if (!sessionId) throw new Error(`${this.names.cli} session/new returned no session id`);
      this.sessionId = sessionId;
    }
    try {
      await this.prepareSession(this.sessionId, opened, resumed);
    } catch (error) {
      // A new session the CLI would not set up is not the member's: the next
      // message starts another.
      if (!resumed) this.sessionId = undefined;
      throw error;
    }
    if (resumed || !deferNew) reportSessionId(onSessionId, this.sessionId);
    else this.unreportedSession = true;
    return this.sessionId;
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
    if (signal?.aborted) throw new Error(`${this.names.cli} turn was cancelled`);
    // This turn's own (set just before it runs): a compaction tells nobody.
    const onSent = this.turnOptions.onPromptSent;
    const freshSession = !this.sessionId;
    const role = this.launch.options.role;
    // A new session hears the member's instructions with its first message
    // (neither CLI takes them at launch).
    const usesRolePrompt = Boolean(role && freshSession);
    this.startingTurn = true;
    let sessionId: string;
    try {
      sessionId = await this.ensureSession(onSessionId, true);
      // Stopped while the session was opening: nothing is sent.
      if (signal?.aborted) {
        this.retireUnreportedSession();
        throw new Error(`${this.names.cli} turn was cancelled`);
      }
      await this.beforeTurn(sessionId);
      if (signal?.aborted) {
        this.retireUnreportedSession();
        throw new Error(`${this.names.cli} turn was cancelled`);
      }
    } finally {
      this.startingTurn = false;
    }
    // The message that starts over a lost session is the one its turn asked
    // for: sent once, never again for a later message.
    const restarted = this.sessionRestarted;
    this.sessionRestarted = false;
    const text = usesRolePrompt && role
      ? role.promptFallbackPrompt
      : restarted && this.launch.options.resumeFallbackPrompt ? this.launch.options.resumeFallbackPrompt : prompt;
    const timeoutMs = timeoutMsOverride ?? this.launch.cli.cliRuns.runTimeoutMs;
    // A new session is the member's once the CLI took its first message.
    let taken = !this.unreportedSession;
    const take = (): void => {
      if (taken) return;
      taken = true;
      this.unreportedSession = false;
      reportSessionId(onSessionId, sessionId);
    };
    let turn: Awaited<ReturnType<AcpAgentProcess["prompt"]>>;
    try {
      turn = await this.prompt(sessionId, acpPromptBlocks(text, images), { signal, onOutput, onRequest, timeoutMs, compaction: false, onTaken: take, onSent });
    } catch (error) {
      if (!taken) this.retireUnreportedSession();
      throw error;
    }
    take();
    return {
      participant: this.launch.participant,
      ok: true,
      content: turn.text.trim(),
      durationMs: Date.now() - startedAt,
      sessionId,
      ...(restarted ? { sessionRestarted: true } : {}),
      roleRuntime: usesRolePrompt ? "prompt-fallback" : undefined,
      contextUsage: this.lastContext,
      ...(turn.warnings.length > 0 ? { warnings: turn.warnings } : {}),
      ...this.turnResultExtras(),
      ...(turn.turnContinues ? { turnContinues: true } : {})
    };
  }

  /**
   * A message typed into a running ACP turn (WarmAgentEntry.steer): sends a
   * second `session/prompt` on the live session, as Antigravity's Send Now /
   * Send Immediately does. When the CLI accepts it, the running prompt closes
   * with `end_turn` (mapped to `turnContinues: true`) without interrupting
   * running tools, and the rest of the turn streams into this message's reply.
   * Returns `"after-turn"` while the running turn waits on a permission card
   * (`agy acp` rejects a second prompt until the card is answered or cancelled),
   * or `undefined` when no steerable turn is running or the CLI refuses it.
   */
  private async steer(
    prompt: string,
    signal?: AbortSignal,
    onOutput?: CliAgentOutputCallback,
    onSessionId?: CliAgentSessionIdCallback,
    timeoutMsOverride?: number,
    onRequest?: CliAgentCodexServerRequestCallback,
    images?: CliAgentImageInput[]
  ): Promise<{ reply: Promise<ParticipantRunResult> } | "after-turn" | undefined> {
    if (!this.supportsSteer || this.closed || this.entry?.unusable || signal?.aborted) return undefined;
    // A turn still opening its session or waiting on an earlier steer handover
    // is steered once its prompt is live, rather than cut.
    const deadline = Date.now() + ACP_STEER_WAIT_MS;
    while (!this.closed && !this.entry?.unusable && !signal?.aborted && Date.now() < deadline) {
      const pendingHandover = this.turn?.steeredBy?.settled;
      if (pendingHandover) {
        await pendingHandover;
        continue;
      }
      if (this.turn || !this.startingTurn) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const running = this.turn;
    if (!running || running.compaction || running.cancelled || running.steeredBy || this.closed || this.entry?.unusable || signal?.aborted) return undefined;
    // `agy acp` rejects a concurrent `session/prompt` while a permission ask is
    // open ("waiting for a permission or question answer").
    if (running.asks.size > 0) return "after-turn";

    const sessionId = running.sessionId;
    const timeoutMs = timeoutMsOverride ?? this.launch.cli.cliRuns.runTimeoutMs;
    const startedAt = Date.now();
    let resolveSteered!: (result: ParticipantRunResult) => void;
    let rejectSteered!: (error: Error) => void;
    const replyPromise = new Promise<ParticipantRunResult>((resolve, reject) => {
      resolveSteered = resolve;
      rejectSteered = reject;
    });
    // Avoid unhandled rejection if the outer steer never returns replyPromise.
    void replyPromise.catch(() => undefined);

    const steeredTurn = this.buildTurn(sessionId, {
      signal,
      onOutput,
      onRequest,
      timeoutMs,
      compaction: false,
      resolve: (stopReason, turnContinues) => resolveSteered({
        participant: this.launch.participant,
        ok: true,
        content: steeredTurn.text.trim(),
        durationMs: Date.now() - startedAt,
        sessionId,
        contextUsage: this.lastContext,
        ...(steeredTurn.warnings.length > 0 ? { warnings: steeredTurn.warnings } : {}),
        ...(turnContinues ? { turnContinues: true } : {})
      }),
      reject: rejectSteered
    });

    return new Promise<{ reply: Promise<ParticipantRunResult> } | "after-turn" | undefined>((resolveOuter) => {
      let handedOver = false;
      let outerSettled = false;
      let abandoning = false;
      let steerPromptSettled = false;
      let steerPromptCancelled = false;
      let resolveSteerPromptSettled: (() => void) | undefined;
      const steerPromptDone = new Promise<void>((resolve) => { resolveSteerPromptSettled = resolve; });
      let resolveSettled!: () => void;
      const settled = new Promise<void>((resolve) => { resolveSettled = resolve; });

      const finishOuter = (value: { reply: Promise<ParticipantRunResult> } | "after-turn" | undefined): void => {
        if (outerSettled) return;
        outerSettled = true;
        clearTimeout(handoverTimer);
        if (running.steeredBy?.settled === settled) running.steeredBy = undefined;
        resolveSettled();
        resolveOuter(value);
      };

      // A second `session/prompt` is already on the wire: if handover gives up
      // (timeout or Turn 1 ending abnormally), freeze handover synchronously,
      // cancel the orphan prompt, and close the abandoned process if it does
      // not confirm cancellation in time so the fallback retry never duplicates
      // edits or commands.
      const abandonOrphanPrompt = (reason: "steer-timeout" | "steer-aborted"): void => {
        if (handedOver || outerSettled || abandoning) return;
        abandoning = true;
        clearTimeout(handoverTimer);
        if (running.steeredBy?.settled === settled) running.steeredBy = undefined;
        if (this.entry) this.entry.unusable = true;
        void this.launch.debugLogs?.write(`${this.names.log}.${reason}`, { sessionId });
        if (this.closed || steerPromptSettled) {
          finishOuter(undefined);
          return;
        }
        void (async () => {
          const meta = this.cancelMeta();
          await this.write({ method: "session/cancel", params: { sessionId, ...(meta ? { _meta: meta } : {}) } }).catch(() => undefined);
          if (!this.closed && !steerPromptSettled) {
            let graceTimer: NodeJS.Timeout | undefined;
            await Promise.race([
              steerPromptDone,
              new Promise<void>((resolve) => {
                graceTimer = setTimeout(resolve, this.steerCancelGraceMs);
                graceTimer.unref();
              })
            ]);
            if (graceTimer) clearTimeout(graceTimer);
          }
          if (!this.closed && !steerPromptCancelled) {
            await this.closeAbandonedProcess(reason);
          }
          finishOuter(undefined);
        })();
      };

      const handoverTimer = setTimeout(() => abandonOrphanPrompt("steer-timeout"), this.steerHandoverTimeoutMs);
      handoverTimer.unref();

      const activateSteeredTurn = (): void => {
        handedOver = true;
        for (const [id, item] of running.activity) steeredTurn.activity.set(id, item);
        running.onTaken?.();
        reportSessionId(onSessionId, sessionId);
        this.turn = steeredTurn;
        this.attachTurnLifecycle(steeredTurn, signal, timeoutMs);
        void this.launch.debugLogs?.write(`${this.names.log}.steered`, { sessionId });
        if (signal?.aborted) void this.cancel(steeredTurn);
        finishOuter({ reply: replyPromise });
      };

      running.steeredBy = {
        handOver: () => {
          if (handedOver || outerSettled || abandoning) return;
          activateSteeredTurn();
        },
        abort: () => abandonOrphanPrompt("steer-aborted"),
        settled
      };

      void this.request("session/prompt", { sessionId, prompt: acpPromptBlocks(prompt, images) }, undefined, (answer) => {
        if (handedOver) {
          this.settlePromptResponse(steeredTurn, answer);
          return;
        }
        steerPromptSettled = true;
        if (answer.ok && stringField(asRecord(answer.result) ?? {}, "stopReason") === "cancelled") {
          steerPromptCancelled = true;
        }
        resolveSteerPromptSettled?.();
        if (outerSettled || abandoning) return;
        if (!answer.ok) {
          void this.launch.debugLogs?.write(`${this.names.log}.steer-refused`, { sessionId, message: errorText(answer.error) });
          const waitingOnAsk = running.asks.size > 0 || /waiting for a permission or question answer/i.test(errorText(answer.error));
          finishOuter(waitingOnAsk ? "after-turn" : undefined);
          return;
        }
        // Unlikely: the second prompt answered before the first; hand over and settle it.
        activateSteeredTurn();
        this.settlePromptResponse(steeredTurn, answer);
      }).catch(() => undefined);
    });
  }

  private async closeAbandonedProcess(reason: string): Promise<void> {
    const closeWarm = this.launch.cli.warmAgentClose?.closeWarmAgent;
    if (this.entry && typeof closeWarm === "function") {
      await closeWarm.call(this.launch.cli.warmAgentClose, this.entry, reason).catch(() => undefined);
      return;
    }
    if (!this.closed && this.launch.child.exitCode === null && !this.launch.child.killed) {
      this.launch.child.kill("SIGTERM");
    }
  }

  /** A new session whose first message the CLI never took is not the
   *  member's: the process is given up, so the next message starts over with
   *  the chat's own options (its saved session, the member's instructions). */
  private retireUnreportedSession(): void {
    if (this.unreportedSession && this.entry) this.entry.unusable = true;
  }

  private async compact(instructions: string | undefined, signal: AbortSignal | undefined, onSessionId: CliAgentSessionIdCallback | undefined): Promise<CliAgentCompactResult> {
    // A compaction never starts a session: one the CLI lost is not replaced by an empty one.
    const sessionId = await this.ensureSession(onSessionId, false, true);
    if (signal?.aborted) throw new Error(`${this.names.display} compaction was cancelled`);
    const command = instructions?.trim() ? `/compact ${instructions.trim()}` : "/compact";
    const done = await this.prompt(sessionId, acpPromptBlocks(command, undefined), {
      signal,
      timeoutMs: this.launch.options.timeoutMs && this.launch.options.timeoutMs > 0 ? this.launch.options.timeoutMs : CLI_AGENT_COMPACT_TIMEOUT_MS,
      compaction: true
    });
    // Only the figure the CLI gave after compacting: none, the meter is not
    // told the old one again.
    return { participant: this.launch.participant, ok: true, sessionId, providerNative: true, ...(done.context ? { contextUsage: done.context } : {}) };
  }

  private prompt(
    sessionId: string,
    blocks: Array<Record<string, unknown>>,
    input: {
      signal?: AbortSignal; onOutput?: CliAgentOutputCallback; onRequest?: CliAgentCodexServerRequestCallback;
      timeoutMs: number; compaction: boolean; onTaken?: () => void;
      /** The prompt went to the CLI (a cut from then on keeps it in the session). */
      onSent?: () => void;
    }
  ): Promise<{ text: string; stopReason: string; warnings: string[]; context?: AgentContextUsage; turnContinues?: true }> {
    if (this.turn) return Promise.reject(new Error(`${this.names.cli} is already working on a turn in this process`));
    return new Promise((resolve, reject) => {
      const turn = this.buildTurn(sessionId, {
        ...input,
        resolve: (stopReason, turnContinues) => resolve({
          text: turn.text, stopReason, warnings: turn.warnings, context: turn.context,
          ...(turnContinues ? { turnContinues: true as const } : {})
        }),
        reject
      });
      this.turn = turn;
      this.attachTurnLifecycle(turn, input.signal, input.timeoutMs);
      void this.request("session/prompt", { sessionId, prompt: blocks }, undefined, (answer) => this.settlePromptResponse(turn, answer))
        .catch(() => undefined);
      input.onSent?.();
      if (input.signal?.aborted) void this.cancel(turn);
    });
  }

  private buildTurn(
    sessionId: string,
    input: {
      signal?: AbortSignal;
      onOutput?: CliAgentOutputCallback;
      onRequest?: CliAgentCodexServerRequestCallback;
      timeoutMs: number;
      compaction: boolean;
      onTaken?: () => void;
      resolve: (stopReason: string, turnContinues: boolean) => void;
      reject: (error: Error) => void;
    }
  ): AcpTurn {
    let settled = false;
    let detachAbort: (() => void) | undefined;
    const turn: AcpTurn = {
      sessionId,
      text: "",
      breakBeforeText: false,
      activity: new Map(),
      asks: new Map(),
      cancelled: false,
      steeredOut: false,
      warnings: [],
      compaction: input.compaction,
      onOutput: input.onOutput,
      onRequest: input.onRequest,
      onTaken: input.onTaken,
      timeoutMs: input.timeoutMs,
      resolve: (stopReason) => finish(() => {
        // Stop. A "No" to one of its prompts may end the CLI's turn too
        // (`cancelled`), as in its terminal: that turn ends as it is.
        if (turn.cancelled) {
          input.reject(new Error(turn.compaction ? `${this.names.display} compaction was cancelled` : `${this.names.cli} turn was cancelled`));
          return;
        }
        if (stopReason === "max_tokens" || stopReason === "max_turn_requests" || stopReason === "refusal") {
          turn.warnings.push(`${this.names.display} ended the turn early (${stopReason.replace(/_/g, " ")}).`);
        }
        input.resolve(stopReason, turn.steeredOut);
      }),
      reject: (error) => finish(() => input.reject(error))
    };
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      if (turn.timer) clearTimeout(turn.timer);
      detachAbort?.();
      for (const controller of turn.asks.values()) controller.abort(new Error(`${this.names.display} turn ended before the approval was answered.`));
      turn.asks.clear();
      if (this.turn === turn) this.turn = undefined;
      // An abnormal end (timeout, cancel grace, process exit) before a pending
      // steer handed over: release the steer waiter immediately.
      const pendingSteer = turn.steeredBy;
      turn.steeredBy = undefined;
      pendingSteer?.abort();
      const context = this.contextUsage(turn.compaction ? turn.compactedTokens : turn.usedTokens);
      turn.context = context;
      if (context) this.lastContext = context;
      callback();
    };
    this.turnDetachAbort.set(turn, (detach) => { detachAbort = detach; });
    return turn;
  }

  private readonly turnDetachAbort = new WeakMap<AcpTurn, (detach: () => void) => void>();

  private attachTurnLifecycle(turn: AcpTurn, signal: AbortSignal | undefined, timeoutMs: number): void {
    this.armTimer(turn, timeoutMs);
    if (!signal) return;
    const onAbort = (): void => { void this.cancel(turn); };
    signal.addEventListener("abort", onAbort, { once: true });
    this.turnDetachAbort.get(turn)?.(() => signal.removeEventListener("abort", onAbort));
  }

  private settlePromptResponse(turn: AcpTurn, answer: AcpResponseAnswer): void {
    // Capture steeredBy before turn.resolve/reject clears it so normal
    // handover swaps `this.turn` synchronously before the next stdout line.
    const steer = turn.steeredBy;
    turn.steeredBy = undefined;
    if (answer.ok) {
      const record = asRecord(answer.result) ?? {};
      this.notePromptResult(turn, record);
      if (steer && !turn.cancelled) turn.steeredOut = true;
      turn.resolve(stringField(record, "stopReason") ?? "end_turn");
    } else {
      turn.reject(answer.error);
    }
    if (steer && !this.closed) {
      steer.handOver();
    }
  }

  /** Stop, as Ctrl+C in the CLI's terminal: its asks are withdrawn, and the
   *  prompt comes back cancelled. A CLI that does not answer the cancel in
   *  time leaves the process unusable, so the next turn starts a new one. */
  private async cancel(turn: AcpTurn): Promise<void> {
    if (turn.cancelled || this.turn !== turn) return;
    turn.cancelled = true;
    for (const controller of turn.asks.values()) controller.abort(new Error("Stopped by user."));
    const meta = this.cancelMeta();
    await this.write({ method: "session/cancel", params: { sessionId: turn.sessionId, ...(meta ? { _meta: meta } : {}) } }).catch(() => undefined);
    const grace = setTimeout(() => {
      if (this.turn !== turn) return;
      if (this.entry) this.entry.unusable = true;
      void this.launch.debugLogs?.write(`${this.names.log}.cancel-unanswered`, { sessionId: turn.sessionId });
      turn.reject(new Error(`${this.names.cli} turn was cancelled`));
    }, ACP_CANCEL_GRACE_MS);
    grace.unref();
  }

  private armTimer(turn: AcpTurn, delayMs: number): void {
    if (delayMs <= 0) return;
    if (turn.timer) clearTimeout(turn.timer);
    turn.timeoutRemainingMs = delayMs;
    turn.timeoutDeadline = Date.now() + delayMs;
    turn.timer = setTimeout(() => {
      void this.cancel(turn);
      // The CLI may still be working on it: the next turn gets a new process.
      if (this.entry) this.entry.unusable = true;
      turn.reject(new Error(`${this.names.process} timed out after ${turn.timeoutMs}ms`));
    }, delayMs);
    turn.timer.unref();
  }

  /** The turn's time does not run while the User decides a card. */
  private pauseTimer(turn: AcpTurn): void {
    if (!turn.timer) return;
    clearTimeout(turn.timer);
    turn.timer = undefined;
    turn.timeoutRemainingMs = Math.max(1, (turn.timeoutDeadline ?? Date.now()) - Date.now());
  }

  private resumeTimer(turn: AcpTurn): void {
    if (turn.asks.size > 0 || turn.timer || !turn.timeoutRemainingMs || this.turn !== turn) return;
    this.armTimer(turn, turn.timeoutRemainingMs);
  }
}
