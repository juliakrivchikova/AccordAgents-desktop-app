import type { AgentContextUsage } from "../../../../shared/types";
import { acpPlanOp, type PlanOp } from "../../../../shared/taskPlan";
import type { CodexServerRequestDelivery } from "../../codexApprovals";
import type { ParticipantRunResult } from "../../providers";
import { CLI_AGENT_COMPACT_TIMEOUT_MS, MAX_CLI_ERROR_CHARS } from "../constants";
import {
  emitLiveOutput, endCliStatusRow, endCliThought, errorText, reportSessionId, resumeOnlyMissError, showCliStatusRow, truncateText, type CliStatusRows
} from "../runs/outputText";
import { asRecord, deferredPromise, lineSplitter, parseJsonRecord, stringField } from "../runs/records";
import { RpcRequests } from "../runs/rpcRequests";
import type {
  CliAgentCompactResult, CliAgentOutputCallback, CliAgentRunOptions, CliAgentSessionIdCallback, WarmAgentEntry, WarmRun, WarmSteer
} from "../types";
import type { AcpAutoAnswer } from "./acpRights";
import { noteAcpFileEdits } from "./acpFileEdits";
import { applyAcpUpdate, noteAcpThought } from "./acpUpdates";
import { acpErrorText, acpOptionId, acpPermissionRefusal, acpPromptBlocks } from "./acpProtocol";
import { newSessionWithInstructions, type AcpSessionInstructions, type AcpSystemPromptWay } from "./acpSystemPrompt";

/** How long the CLI has to answer the start of a session (initialize, new, resume). */
export const ACP_SESSION_TIMEOUT_MS = 120_000;
/** How long a cancelled prompt has to come back as cancelled before the
 *  process is given up for another turn. */
const ACP_CANCEL_GRACE_MS = 10_000;

export type { AcpAgentNames, AcpForkSessionResult, AcpProcessLaunch, AcpToolActivity, AcpTurn, AcpTurnTokens } from "./acpTypes";
import type { AcpAgentNames, AcpForkSessionResult, AcpProcessLaunch, AcpPromptDone, AcpToolActivity, AcpTurn, AcpTurnInput, AcpTurnTokens } from "./acpTypes";


/**
 * One live Agent Client Protocol agent over stdio (`grok agent stdio`, `agy
 * acp`). It holds one session: the member's, resumed when the member already
 * has one, else a new one. A message is one `session/prompt`; Stop is
 * `session/cancel`, as Ctrl+C in the CLI's terminal; a compaction is its
 * `/compact` command (with CLI-specific summarization framing where needed). What the CLI asks before a tool runs
 * (`session/request_permission`) goes to the chat's approval cards with the
 * CLI's own choices, unless the member's rights answer it (autoAnswer). Each
 * CLI says how its sessions open, what its tools are called and what its
 * updates count.
 */
export abstract class AcpAgentProcess {
  protected abstract readonly names: AcpAgentNames;
  private readonly handleStdout = lineSplitter((line) => this.handleLine(line));
  private stderr = "";
  private readonly requests = new RpcRequests((message) => this.write(message),
    (error, method) => Object.assign(new Error(acpErrorText(error) ?? `${this.names.cli} ${method} failed`), { code: error.code }), () => `${this.names.cli} `);
  private closed = false;
  private initializing?: Promise<void>;
  protected sessionId?: string;
  private sessionStarting?: Promise<string>;
  private sessionRestarted = false;
  /** A new session not yet told to the chat: it is the member's once the CLI took its first message. */
  private unreportedSession = false;
  /** Missed fork cut reason produced by `forkSession`, reported once the forked session is ready. */
  private forkCutMissed?: string;
  private sessionForked = false;
  /** How the CLI takes the member's instructions at session/new (acpSystemPrompt), and whether the session made last took them. */
  protected instructionsWay?: AcpSystemPromptWay;
  private sessionTookInstructions = false;
  /** The session whose first message carried the member's instructions: every reply of it says so (a copy saved later keeps it). */
  private instructedByMessage?: string;
  protected turn?: AcpTurn;
  private lastContext?: AgentContextUsage;
  /** The context heard since its CLI last compacted: where a /compact starts from (none once one is recorded after it). */
  private contextSinceCompaction?: AgentContextUsage;
  private entry?: WarmAgentEntry;
  protected turnOptions: CliAgentRunOptions;
  /** The message whose session is starting, until its turn ends. */
  protected startOutput?: CliAgentOutputCallback;

  constructor(protected readonly launch: AcpProcessLaunch) {
    this.turnOptions = launch.options;
  }

  setTurnOptions(options: CliAgentRunOptions): void { this.turnOptions = { ...options, images: undefined }; }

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
      this.requests.failAll(error);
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
      run: (...args) => this.run(...args),
      compact: (instructions, signal, onSessionId) => this.compact(instructions, signal, onSessionId),
      setTurnOptions: (options) => this.setTurnOptions(options),
      ...(this.takesMessagesMidTurn
        ? {
            steer: (...args) => this.steer(...args),
            servesJoinedReply: () => {
              const turn = this.turn;
              return Boolean(turn && !turn.ended && (turn.steered || (turn.handover && !turn.handover.ended)));
            }
          }
        : {})
    };
    return this.entry;
  }

  // ---- what each CLI says ------------------------------------------------

  /** The CLI takes a message sent while its turn runs into that turn (a second `session/prompt`: the running
   *  prompt comes back and the work goes on as the new one's), as its own send-now does in its terminal. */
  protected readonly takesMessagesMidTurn: boolean = false;
  /** Cancel a `/compact` turn immediately if the CLI starts a tool call or asks a tool permission (`agy acp`). */
  protected readonly stopCompactionOnToolCall: boolean = false;

  /** The CLI refused a message sent mid-turn because the turn waits on the User's answer to one of its prompts. */
  protected refusedWhileAsking(_error: unknown): boolean { return false; }

  /** `_meta` of `initialize`. */
  protected initializeMeta(): Record<string, unknown> | undefined { return undefined; }

  protected onInitialized(_result: Record<string, unknown> | undefined): void {}

  protected abstract newSession(cwd: string, instructions?: AcpSessionInstructions): Promise<Record<string, unknown> | undefined>;

  protected abstract resumeSession(sessionId: string, cwd: string): Promise<Record<string, unknown> | undefined>;

  protected forkSession(_sourceSessionId: string, _cwd: string): Promise<AcpForkSessionResult> {
    return Promise.reject(Object.assign(new Error(`${this.names.display} has no session fork.`), { forkCopyFailed: true }));
  }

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

  /** A turn opened, and one ends (`failed`: stopped or failed; before its outcome is settled): what the CLI recorded
   *  meanwhile outside its updates (agy's transcript). */
  protected turnOpened(_turn: AcpTurn): void {}
  protected turnEnding(_turn: AcpTurn, _failed: boolean): void {}
  /** Its CLI recorded a compaction after the figures heard (agy's CHECKPOINT, read late): no /compact starts from them. */
  protected compactedAfterFigures(turn: AcpTurn): void { this.contextSinceCompaction = undefined; turn.compactedAfterFigures = true; }

  protected abstract toolActivity(update: Record<string, unknown>, previous: AcpToolActivity | undefined): AcpToolActivity | undefined;

  /** A tool call that is the CLI's own plan (agy's update_steps): no row, and its plan once it applied. */
  protected toolPlan(_update: Record<string, unknown>): { op?: PlanOp } | undefined { return undefined; }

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
  /** Whether the CLI runs a `session/prompt` the app sent (not answered yet). */
  protected appPromptRunning(): boolean {
    const turn = this.turn;
    return Boolean(turn && !turn.ended && !turn.ownPrompt && !turn.promptAnswered);
  }

  /** The prompt sent for a `/compact` turn (overridden when a CLI needs extra
   *  summarization-only framing). */
  protected compactPrompt(instructions: string | undefined): string {
    return instructions?.trim() ? `/compact ${instructions.trim()}` : "/compact";
  }

  protected runningTurn(): AcpTurnTokens | undefined {
    return this.turn;
  }

  /** A status row in the running turn (not in a `/compact`'s own). */
  protected emitStatusActivity(label: string): void {
    const turn = this.turn;
    if (turn && !turn.compaction) emitLiveOutput(turn.onOutput, "tool", `${label}\n`, undefined, { activityKind: "status", activityStatus: "completed" });
  }

  // ---- protocol ----------------------------------------------------------

  private write(message: Record<string, unknown>): Promise<void> {
    const { child } = this.launch;
    if (this.closed || child.exitCode !== null || child.killed) return Promise.reject(new Error(`${this.names.process} process is not running`));
    return new Promise<void>((resolve, reject) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`, (error) => error ? reject(error) : resolve());
    });
  }

  /** `onAnswer`: the CLI's successful answer as it is read, before what it
   *  sends after it (a turn taken over there gets that). `onWritten`: the
   *  request reached its stdin (a pipe that broke, its process gone, never does). */
  protected request(method: string, params: unknown, timeoutMs?: number, onAnswer?: (result: unknown) => void, onWritten?: () => void): Promise<unknown> {
    return this.requests.send(method, params, { timeoutMs, onWritten, onAnswer: onAnswer && ((answer) => { if (answer.ok) onAnswer(answer.result); }) });
  }

  private handleLine(line: string): void {
    const record = parseJsonRecord(line);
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
    if (!this.requests.waits(id)) return;
    // The running prompt came back (taken before a message typed into its turn): what the CLI sends now is that one's.
    const running = this.turn;
    const error = asRecord(record.error);
    if (running && running.promptRequestId === id) running.promptAnswered = true;
    if (running && running.promptRequestId === id && !error && !running.cancelled) running.onTaken?.();
    if (running?.handover && !running.handover.joining && running.promptRequestId === id) this.handOver(running);
    this.requests.answer(record);
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    if (this.handleOwnNotification(method, params) || method !== "session/update") return;
    const turn = this.turn;
    if (!turn || stringField(params, "sessionId") !== turn.sessionId) return;
    const update = asRecord(params.update);
    if (!update) return;
    turn.onTaken?.();
    const kind = stringField(update, "sessionUpdate");
    // A /compact that calls any tool (agy's update_steps too) is stopped: an approved exception (parity-requirements).
    if (turn.compaction && this.stopCompactionOnToolCall && kind === "tool_call") {
      this.stopRunawayCompaction(turn, stringField(update, "name") ?? stringField(update, "title"));
      return;
    }
    this.noteTurnUpdate(turn, update, params);
    if (noteAcpThought(turn, kind, update)) return;
    // The agent's own plan, the whole list each time and not a tool row:
    // Grok's ACP plan, or a plan tool call of the CLI's own (agy's update_steps).
    const plan = kind === "plan" ? { op: acpPlanOp(update) } : this.toolPlan(update);
    if (plan) {
      if (plan.op) turn.onOutput?.({ kind: "tool", text: "", planOp: plan.op });
      return;
    }
    applyAcpUpdate(turn, kind, update, (next, previous) => this.toolActivity(next, previous));
  }

  /** A request the CLI sends the client: its permission prompt goes to the
   *  chat (or the member's rights answer it); anything else this client does
   *  not offer. */
  private handleAgentRequest(id: number | string, method: string, params: Record<string, unknown>): void {
    if (method === "session/request_permission") {
      // A prompt about a tool of the turn's session: the CLI took the message.
      if (this.turn && stringField(params, "sessionId") === this.turn.sessionId) this.turn.onTaken?.();
      if (this.turn?.compaction && this.stopCompactionOnToolCall) {
        // Nothing is allowed while the CLI compacts; the compaction stops only for a prompt of its own session.
        void this.write({ id, result: acpPermissionRefusal(params) }).catch(() => undefined);
        const toolCall = asRecord(params.toolCall);
        if (stringField(params, "sessionId") === this.turn.sessionId) {
          this.stopRunawayCompaction(this.turn, toolCall ? stringField(toolCall, "name") ?? stringField(toolCall, "title") : undefined);
        }
        return;
      }
      noteAcpFileEdits(this.turn, asRecord(params.toolCall));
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
    // A card of the turn's session (a permission, Grok's plan or question): the CLI took the message.
    if (turn && stringField(params, "sessionId") === turn.sessionId) turn.onTaken?.();
    if (!turn || !turn.onRequest || turn.cancelled) {
      await this.write({ id, result: turn?.cancelled ? cancelled() : refusal() }).catch(() => undefined);
      return;
    }
    const key = `${typeof id}:${String(id)}`;
    const controller = new AbortController();
    turn.asks.set(key, controller);
    this.pauseTimer(turn);
    const { promise: responseDelivered, resolve: delivered, reject: notDelivered } = deferredPromise<CodexServerRequestDelivery>();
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
      this.afterAsksAnswered(turn);
      return;
    }
    this.onAnswerDelivered(method, result);
    delivered({ turnActive: this.turn === turn });
    this.resumeTimer(turn);
    this.afterAsksAnswered(turn);
  }

  /** The last card of a turn was answered: what waited for that goes on
   *  (a message taken over the turn, joinedWithoutPrompt). */
  private afterAsksAnswered(turn: AcpTurn): void {
    if (turn.asks.size > 0 || !turn.afterAsks) return;
    const after = turn.afterAsks;
    turn.afterAsks = undefined;
    after();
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
    let forked = false;
    this.sessionRestarted = false;
    this.sessionTookInstructions = false;
    this.sessionForked = false;
    this.forkCutMissed = undefined;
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
    const forkSource = this.turnOptions.forkFromSessionId?.trim();
    if (!this.sessionId && !mustResume && forkSource) {
      const made = await this.forkSession(forkSource, cwd);
      opened = made.opened;
      const forkedId = stringField(opened ?? {}, "sessionId")?.trim();
      if (!forkedId || forkedId === forkSource || (made.sourceSessionId && forkedId === made.sourceSessionId)) {
        throw Object.assign(new Error(`${this.names.cli} session/fork returned no session id`), { forkCopyFailed: true });
      }
      this.sessionId = forkedId;
      this.forkCutMissed = made.cutMissed;
      this.sessionForked = true;
      forked = true;
    }
    if (!this.sessionId) {
      const made = await newSessionWithInstructions((given) => this.newSession(cwd, given), this.instructionsWay, this.turnOptions.role?.instructions,
        (error) => void this.launch.debugLogs?.write(`${this.names.log}.system-prompt-refused`, { way: this.instructionsWay, error: errorText(error) }));
      [opened, this.sessionTookInstructions] = [made.opened, made.took];
      const sessionId = stringField(opened ?? {}, "sessionId");
      if (!sessionId) throw new Error(`${this.names.cli} session/new returned no session id`);
      this.sessionId = sessionId;
    }
    try {
      await this.prepareSession(this.sessionId, opened, resumed || forked);
    } catch (error) {
      // A new or forked session the CLI would not set up is not the member's: the next message starts another.
      if (!resumed) this.sessionId = undefined;
      if (forked && error && typeof error === "object") Object.assign(error, { forkCopyFailed: true });
      throw error;
    }
    if (resumed || !deferNew) {
      this.unreportedSession = false;
      reportSessionId(onSessionId, this.sessionId);
    } else {
      this.unreportedSession = true;
    }
    return this.sessionId;
  }

  // ---- turns -------------------------------------------------------------

  private async run(...[prompt, signal, onOutput, onSessionId, timeoutMsOverride, , onRequest, claude, ownImages]: Parameters<WarmRun>): Promise<ParticipantRunResult> {
    const images = claude?.images ?? ownImages;
    const startedAt = Date.now();
    if (signal?.aborted) throw new Error(`${this.names.cli} turn was cancelled`);
    // This turn's own (set just before it runs): a compaction tells nobody.
    const { onPromptSent: onSent, onPromptTaken } = this.turnOptions;
    const freshSession = !this.sessionId && !this.turnOptions.forkFromSessionId;
    const role = this.turnOptions.role; // this turn's, not those of the launch (a compaction's has no prompt)
    // What the CLI says while its session starts (Grok's MCP servers) goes to this message, which says so meanwhile.
    this.startOutput = onOutput;
    const starting: CliStatusRows = {};
    if (!this.sessionStarting) showCliStatusRow(starting, onOutput, `Starting ${this.names.display}`, undefined, "startRow");
    let sessionId: string;
    let forkCutMissed: string | undefined;
    let forkedNow = false;
    try {
      sessionId = await this.ensureSession(onSessionId, true).finally(() => endCliStatusRow(starting, onOutput, "remove", "startRow"));
      forkCutMissed = this.forkCutMissed;
      this.forkCutMissed = undefined;
      forkedNow = this.sessionForked;
      this.sessionForked = false;
      // Stopped while the session was opening, or while its CLI got ready for the turn: nothing is sent.
      if (!signal?.aborted) await this.beforeTurn(sessionId);
      if (signal?.aborted) this.retireUnreportedSession();
      if (signal?.aborted) throw new Error(`${this.names.cli} turn was cancelled`);
    } catch (error) {
      // A turn that never opened: what its CLI says next is no message's.
      if (this.startOutput === onOutput) this.startOutput = undefined;
      throw error;
    }
    // Commit the forked copy before notifying a missed cut or running a potentially long prompt (matches Codex).
    if (forkedNow && this.unreportedSession) {
      this.unreportedSession = false;
      reportSessionId(onSessionId, sessionId);
    }
    if (forkCutMissed) this.turnOptions.onForkCutMissed?.(forkCutMissed);
    // The message that starts over a lost session is the one its turn asked
    // for: sent once, never again for a later message.
    const restarted = this.sessionRestarted;
    this.sessionRestarted = false;
    // A session made now that did not take the member's instructions (acpSystemPrompt) hears them with its first
    // message: what a lost one held carries them for an ACP-instructed member (participantTurn).
    const usesRolePrompt = Boolean(role && (freshSession || restarted) && !this.sessionTookInstructions);
    const resumeFallback = restarted ? this.turnOptions.resumeFallbackPrompt : undefined;
    const text = resumeFallback || (usesRolePrompt && role ? role.promptFallbackPrompt : prompt);
    const timeoutMs = timeoutMsOverride ?? this.launch.cli.cliRuns.runTimeoutMs;
    // The CLI took the message (an update, a card, its answer; not an error before it began): a new session is the
    // member's with its first message's instructions, then its skills are (onPromptTaken: a compaction then sees how).
    let taken = false;
    const take = (): void => {
      if (taken) return;
      taken = true;
      const report = this.unreportedSession;
      this.unreportedSession = false;
      if (report && usesRolePrompt) this.instructedByMessage = sessionId;
      if (report) reportSessionId(onSessionId, sessionId, usesRolePrompt ? "prompt-fallback" : undefined);
      onPromptTaken?.();
    };
    let turn: Awaited<ReturnType<AcpAgentProcess["prompt"]>>;
    try {
      turn = await this.prompt(sessionId, acpPromptBlocks(text, images), { signal, onOutput, onRequest, timeoutMs, compaction: false, onTaken: take, onSent: onSent && (() => onSent(true)) });
    } catch (error) {
      if (!taken) this.retireUnreportedSession();
      throw this.turnError(error, sessionId, forkCutMissed);
    }
    take();
    return this.buildTurnResult(turn, sessionId, startedAt, { restarted, forkCutMissed });
  }

  private buildTurnResult(turn: AcpPromptDone, sessionId: string, startedAt: number, extra?: { restarted?: boolean; forkCutMissed?: string }): ParticipantRunResult {
    return {
      participant: this.launch.participant,
      ok: true,
      content: turn.text.trim(),
      durationMs: Date.now() - startedAt,
      sessionId,
      ...(extra?.restarted ? { sessionRestarted: true } : {}),
      ...(this.instructedByMessage === sessionId ? { roleRuntime: "prompt-fallback" as const } : {}),
      contextUsage: this.lastContext,
      // A message typed into it took the CLI's work over (steer): the member goes on in that message's reply.
      ...(turn.handedOver ? { turnContinues: true } : {}),
      ...(turn.warnings.length > 0 ? { warnings: turn.warnings } : {}),
      ...(extra?.forkCutMissed ? { forkCutMissed: extra.forkCutMissed } : {}),
      ...(turn.sessionCut ? { sessionCut: turn.sessionCut } : {}),
      ...this.turnResultExtras()
    };
  }

  /** Carries prompt-fallback and missed fork cut metadata on turn errors (CliRuns.failed / AcpRuns). */
  private turnError(error: unknown, sessionId: string, forkCutMissed?: string): unknown {
    if (!error || typeof error !== "object") return error;
    if (this.instructedByMessage === sessionId) Object.assign(error, { roleRuntime: "prompt-fallback" });
    if (forkCutMissed) Object.assign(error, { forkCutMissed });
    return error;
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
    const command = this.compactPrompt(instructions);
    const timeoutMs = this.launch.options.timeoutMs && this.launch.options.timeoutMs > 0 ? this.launch.options.timeoutMs : CLI_AGENT_COMPACT_TIMEOUT_MS;
    const done = await this.prompt(sessionId, acpPromptBlocks(command, undefined), { signal, timeoutMs, compaction: true });
    // Only the figure the CLI gave after compacting: none, the meter is not told the old one again.
    return { participant: this.launch.participant, ok: true, sessionId, providerNative: true, ...(done.context ? { contextUsage: done.context } : {}) };
  }

  private prompt(
    sessionId: string,
    blocks: Array<Record<string, unknown>>,
    input: AcpTurnInput & {
      onTaken?: () => void;
      /** The prompt went to the CLI (a cut from then on keeps it in the session). */
      onSent?: () => void;
    }
  ): Promise<AcpPromptDone> {
    if (this.turn) return Promise.reject(new Error(`${this.names.cli} is already working on a turn in this process`));
    return new Promise((resolve, reject) => {
      const turn = this.openTurn(sessionId, input, resolve, reject);
      this.turn = turn;
      this.sendPrompt(turn, blocks, undefined, input.onSent);
      turn.activate();
    });
  }

  /** One `session/prompt` of a turn: what it comes back with ends the turn. */
  private sendPrompt(turn: AcpTurn, blocks: Array<Record<string, unknown>>, refused?: (error: Error) => boolean, onWritten?: () => void): void {
    turn.promptRequestId = this.requests.nextRequestId;
    this.request("session/prompt", { sessionId: turn.sessionId, prompt: blocks }, undefined, undefined, onWritten)
      .then((result) => {
        const record = asRecord(result) ?? {};
        const owner = promptOwner(turn);
        this.notePromptResult(owner, record);
        owner.resolve(stringField(record, "stopReason") ?? "end_turn");
      })
      .catch((error) => {
        const failure = error instanceof Error ? error : new Error(String(error));
        if (refused?.(failure)) return;
        promptOwner(turn).reject(failure);
      });
  }

  /** A turn of the session: its text, tools and asks, and how it ends. Its
   *  clock and Stop start with `activate`, once the CLI works on it. */
  private openTurn(
    sessionId: string,
    input: AcpTurnInput & { onTaken?: () => void },
    resolveDone: (done: AcpPromptDone) => void,
    rejectDone: (error: Error) => void
  ): AcpTurn {
    const storedBefore = this.turnOptions.compactBeforeUsedTokens;
    const turn: AcpTurn = {
      sessionId,
      text: "",
      breakBeforeText: false,
      activity: new Map(),
      asks: new Map(),
      cancelled: false,
      warnings: [],
      compaction: input.compaction,
      beforeTokens: input.compaction ? (this.contextSinceCompaction?.usedTokens ?? (typeof storedBefore === "number" && storedBefore > 0 ? storedBefore : undefined)) : undefined,
      onOutput: input.onOutput,
      onRequest: input.onRequest,
      onTaken: input.onTaken,
      timeoutMs: input.timeoutMs,
      ended: false,
      resolve: (stopReason) => finish(() => {
        // Stop. A "No" to one of its prompts may end the CLI's turn too (`cancelled`), as in its terminal: that turn
        // ends as it is. A message that was joining a turn the User stopped ends with it.
        if (turn.cancelled || (turn.steered && stopReason === "cancelled")) {
          const stopped = new Error(turn.compaction ? `${this.names.display} compaction was cancelled` : `${this.names.cli} turn was cancelled`);
          // Stopped with the turn it joined: a stop, not a broken process.
          if (!turn.cancelled) Object.assign(stopped, { stoppedWithTurn: true });
          rejectDone(this.compactionOutcome(turn, stopped));
          return;
        }
        // A compaction is done only when the CLI ends its /compact turn normally: one it was stopped in (a tool
        // call), refused, or cut at a limit did not finish, whatever its context did meanwhile.
        if (turn.compaction && (turn.compactionRunawayStopped || stopReason !== "end_turn")) {
          const tool = turn.compactionRunawayTool ? ` (${turn.compactionRunawayTool})` : "";
          rejectDone(this.compactionOutcome(turn, new Error(turn.compactionRunawayStopped
            ? `${this.names.display} compaction tried to call a tool${tool} and was stopped`
            : `${this.names.display} compaction ended early (${stopReason.replace(/_/g, " ")})`)));
          return;
        }
        if (stopReason === "max_tokens" || stopReason === "max_turn_requests" || stopReason === "refusal") {
          turn.warnings.push(`${this.names.display} ended the turn early (${stopReason.replace(/_/g, " ")}).`);
        }
        resolveDone({
          text: turn.text, stopReason, warnings: turn.warnings, context: turn.context,
          handedOver: Boolean(turn.handover && !turn.handover.joining),
          ...(turn.sessionCut ? { sessionCut: turn.sessionCut } : {})
        });
      }, turn.cancelled || stopReason === "cancelled"),
      reject: (error) => finish(() => rejectDone(this.compactionOutcome(turn, error)), true),
      activate: () => {
        if (turn.ended) return;
        this.armTimer(turn, input.timeoutMs);
        input.signal?.addEventListener("abort", onAbort, { once: true });
        if (input.signal?.aborted) onAbort();
      }
    };
    const onAbort = (): void => { void this.cancel(turn); };
    const finish = (callback: () => void, failed: boolean): void => {
      if (turn.ended) return;
      endCliThought(turn, turn.onOutput);
      if (this.startOutput === input.onOutput) this.startOutput = undefined;
      this.turnEnding(turn, failed);
      turn.ended = true;
      if (turn.timer) clearTimeout(turn.timer);
      if (turn.cancelGraceTimer) clearTimeout(turn.cancelGraceTimer);
      input.signal?.removeEventListener("abort", onAbort);
      for (const controller of turn.asks.values()) controller.abort(new Error(`${this.names.display} turn ended before the approval was answered.`));
      turn.asks.clear();
      // A message the CLI took while a card of this turn waited (joinedWithoutPrompt): the turn ended before the card
      // was answered, and the message ends with it (a Stop of it stops the message too).
      const deferred = turn.afterAsks ? turn.handover : undefined;
      turn.afterAsks = undefined;
      if (deferred) {
        turn.handover = undefined;
        deferred.joining = false;
        const ended = new Error(turn.cancelled ? `${this.names.cli} turn was cancelled` : `The ${this.names.display} turn ended before the message could join it.`);
        if (turn.cancelled) Object.assign(ended, { stoppedWithTurn: true });
        if (!deferred.ended) deferred.reject(ended);
      }
      // A message stopped while it waited to join this turn: the CLI goes on
      // with its prompt now, which is cancelled as Stop cancels a turn.
      if (turn.dropJoined) void this.sendCancel(turn.sessionId);
      if (this.turn === turn) {
        this.turn = undefined;
        // Ended here, not by the CLI's answer to its prompt (a timeout, a cancel it did not answer, its exit): a
        // message waiting to join it never did, and fails rather than reading what is left of this one.
        const waiting = turn.handover;
        if (waiting && !waiting.ended && !waiting.joining) waiting.reject(new Error(`The ${this.names.display} turn ended before the message could join it.`));
      }
      const figures = this.contextUsage(turn.compaction ? turn.compactedTokens : turn.usedTokens);
      // As old as its CLI's figure (not the turn's end): one said before a compaction it recorded starts no /compact.
      const context = turn.context = figures && turn.usedAt && !turn.compaction ? { ...figures, updatedAt: turn.usedAt } : figures;
      if (context || turn.compaction) this.lastContext = context;
      if ((context && !turn.compactedAfterFigures) || turn.compaction) this.contextSinceCompaction = context;
      callback();
    };
    this.turnOpened(turn);
    return turn;
  }

  /** The turn the CLI works on is over: a message typed into it (steer) is
   *  the turn from here, else none runs. */
  protected handOver(turn: AcpTurn): void {
    if (this.turn !== turn) return;
    const next = turn.handover && !turn.handover.ended ? turn.handover : undefined;
    this.turn = next;
    // What still runs ends in that turn: its last update may name neither the tool nor the site it opened.
    for (const [id, call] of turn.activity) {
      if (call.status !== "completed" && call.status !== "failed") next?.activity.set(id, call);
    }
    next?.activate();
  }

  /** How a message typed into the running turn goes to the CLI (steer): a
   *  second `session/prompt`, which takes the turn over once the running
   *  prompt comes back. `refused`: the CLI did not take it. */
  protected sendIntoTurn(_running: AcpTurn, next: AcpTurn, blocks: Array<Record<string, unknown>>, refused: (error: Error) => boolean): void {
    this.sendPrompt(next, blocks, refused);
  }

  /** The CLI took a message without a prompt of its own (Grok's
   *  `_x.ai/interject`): the turn it works on goes on as that message's (the
   *  reply so far ends as a turn that goes on); with none running any more,
   *  the CLI runs it as a prompt of its own (endOwnPrompt ends it). */
  protected joinedWithoutPrompt(running: AcpTurn, next: AcpTurn): void {
    const current = this.turn;
    // A card the CLI raised as the message went in is answered first, by the
    // turn that asked: the turn is taken over once no card waits.
    if (!next.ended && current && !current.ended && !current.promptAnswered && !current.compaction && current.asks.size > 0) {
      current.afterAsks = () => this.joinedWithoutPrompt(running, next);
      return;
    }
    next.joining = false;
    if (running.handover === next) running.handover = undefined;
    if (next.ended) return;
    if (current && !current.ended && !current.promptAnswered && !current.compaction) {
      // Grok's own prompt for an earlier message: this one ends as that does.
      if (current.ownPrompt) next.ownPrompt = true;
      current.handover = next;
      next.promptRequestId = current.promptRequestId;
      current.takenOverBy = next;
      current.onTaken?.(); // Grok took the message it worked on before this one
      this.handOver(current);
      current.resolve("end_turn");
      return;
    }
    // The turn it was to join ended (its answer read just before, the turn
    // itself settling right after): Grok runs it as a prompt of its own.
    next.ownPrompt = true;
    this.turn = next;
    next.activate();
  }

  /** The CLI's own prompt for a joined message came back (endOwnPrompt). */
  protected endOwnPrompt(stopReason: string): void {
    if (this.turn?.ownPrompt) this.turn.resolve(stopReason);
  }

  /**
   * A message typed into the running turn (WarmAgentEntry.steer), for a CLI
   * that takes one (takesMessagesMidTurn): a second `session/prompt`, as its
   * own send-now joins the current turn in its terminal (agy's alt+m and Send
   * Now: "your message joins the current turn and the agent reads it after
   * its current step"). The CLI ends the running prompt and goes on with the
   * work as the new one's: the reply so far ends as a turn that goes on
   * (`turnContinues`) and the rest is this message's reply. `after-turn`
   * while the turn waits on a card (agy refuses a message then): the card is
   * answered first and the message runs right after that turn. Undefined
   * when there is no turn to take it (none runs, it is a compaction or was
   * stopped, or the CLI refused it): the caller runs it as a turn of its own.
   */
  private async steer(...[prompt, signal, onOutput, onSessionId, timeoutMsOverride, onRequest, images, onTaken]: Parameters<WarmSteer>): ReturnType<WarmSteer> {
    const running = this.turn;
    const sessionId = this.sessionId;
    // A compaction is never cut for a message: it runs right after it.
    if (running && !running.ended && !running.cancelled && running.compaction) return "after-turn";
    if (!running || running.ended || running.cancelled || !sessionId || running.sessionId !== sessionId ||
      this.closed || signal?.aborted) return undefined;
    // Waiting on a card (agy refuses a message then), or another message is still on its way into this turn: this one
    // runs right after the turn, nothing is cut for it.
    if (running.asks.size > 0 || (running.handover && !running.handover.ended)) return "after-turn";
    const startedAt = Date.now();
    const timeoutMs = timeoutMsOverride ?? this.launch.cli.cliRuns.runTimeoutMs;
    let decidedAs: "taken" | "after-turn" | undefined | null = null;
    const { promise: decided, resolve: settleDecision } = deferredPromise<"taken" | "after-turn" | undefined>();
    const decide = (outcome: "taken" | "after-turn" | undefined): void => {
      if (decidedAs !== null) return;
      decidedAs = outcome;
      settleDecision(outcome);
    };
    let next!: AcpTurn;
    const done = new Promise<AcpPromptDone>((resolve, reject) => {
      next = this.openTurn(sessionId, { signal, onOutput, onRequest, timeoutMs, compaction: false }, resolve, reject);
    });
    next.steered = true;
    const activate = next.activate;
    // Taken: the running prompt came back for it.
    next.activate = () => {
      activate();
      // The cancellation response also hands off to settle the waiting reply.
      if (!running.cancelled && !next.cancelled) onTaken?.();
      decide("taken");
    };
    running.handover = next;
    // Taken once the running prompt comes back for it (at once for agy; a
    // CLI that holds it does so until the step or turn it waits for ends).
    this.sendIntoTurn(running, next, acpPromptBlocks(prompt, images), (error) => {
      // Refused before it took over: the running turn goes on without it.
      if (running.handover !== next || (this.turn !== running && !next.joining)) return false;
      void this.launch.debugLogs?.write(`${this.names.log}.steer-refused`, { sessionId, error: errorText(error) });
      running.handover = undefined;
      next.reject(error);
      decide(this.refusedWhileAsking(error) ? "after-turn" : undefined);
      return true;
    });
    // Stopped while it waits to join (the CLI may hold it until its turn ends): it ends now, as a stopped turn; its
    // prompt is cancelled once the CLI goes on with it (handOver).
    const stopWaiting = (): void => {
      if (next.ended || this.turn === next) return;
      next.cancelled = true;
      if (running.handover === next) {
        running.handover = undefined;
        running.dropJoined = true;
      }
      next.reject(new Error(`${this.names.cli} turn was cancelled`));
    };
    signal?.addEventListener("abort", stopWaiting, { once: true });
    // It failed before the CLI took it (stopped, the turn it was to join ended here first, or the process): its reply
    // says so (a refusal decided first stands).
    void done.catch(() => decide("taken"));
    const outcome = await decided;
    signal?.removeEventListener("abort", stopWaiting);
    if (outcome !== "taken") return outcome;
    void this.launch.debugLogs?.write(`${this.names.log}.steered`, { sessionId });
    reportSessionId(onSessionId, sessionId);
    return { reply: done.then((turn) => this.buildTurnResult(turn, sessionId, startedAt), (error: unknown) => { throw this.turnError(error, sessionId); }) };
  }

  private sendCancel(sessionId: string): Promise<void> {
    const meta = this.cancelMeta();
    return this.write({ method: "session/cancel", params: { sessionId, ...(meta ? { _meta: meta } : {}) } }).catch(() => undefined);
  }

  /** Stop, as Ctrl+C in the CLI's terminal: its asks are withdrawn, and the
   *  prompt comes back cancelled. A CLI that does not answer the cancel in
   *  time leaves the process unusable, so the next turn starts a new one. */
  private async cancel(turn: AcpTurn): Promise<void> {
    if (turn.cancelled || this.turn !== turn) return;
    turn.cancelled = true;
    for (const controller of turn.asks.values()) controller.abort(new Error("Stopped by user."));
    await this.sendCancel(turn.sessionId);
    const grace = setTimeout(() => {
      if (this.turn !== turn) return;
      if (this.entry) this.entry.unusable = true;
      void this.launch.debugLogs?.write(`${this.names.log}.cancel-unanswered`, { sessionId: turn.sessionId });
      turn.reject(new Error(`${this.names.cli} turn was cancelled`));
    }, ACP_CANCEL_GRACE_MS);
    grace.unref();
  }

  /** A `/compact` turn must only summarize: cancelled once the CLI starts calling tools. */
  private stopRunawayCompaction(turn: AcpTurn, toolName: string | undefined): void {
    if (turn.ended || turn.compactionRunawayStopped || this.turn !== turn) return;
    turn.compactionRunawayStopped = true;
    turn.compactionRunawayTool = toolName;
    void this.launch.debugLogs?.write(`${this.names.log}.compaction-tool-call-stopped`, {
      sessionId: turn.sessionId, ...(toolName ? { tool: toolName } : {}), beforeTokens: turn.beforeTokens, compactedTokens: turn.compactedTokens
    });
    void this.sendCancel(turn.sessionId);
    turn.cancelGraceTimer = setTimeout(() => {
      if (turn.ended || this.turn !== turn) return;
      if (this.entry) this.entry.unusable = true;
      void this.launch.debugLogs?.write(`${this.names.log}.compaction-cancel-unanswered`, { sessionId: turn.sessionId, compactedTokens: turn.compactedTokens });
      turn.resolve("cancelled");
    }, ACP_CANCEL_GRACE_MS);
    turn.cancelGraceTimer.unref();
  }

  /** A compaction that did not finish may still have compacted the context, as the CLI recorded it (agy's CHECKPOINT,
   *  Grok's auto_compact_completed; a smaller figure alone is no record): its error says so (`contextCompacted`, with
   *  the figure), so the chat counts it once, not "as it was". */
  private compactionOutcome(turn: AcpTurn, error: Error): Error {
    turn.compactionFailed = turn.compaction;
    if (!turn.compaction || !turn.compactionRecorded) return error;
    return Object.assign(error, { contextCompacted: true, ...(turn.context ? { contextUsage: turn.context } : {}) });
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

/** The turn a prompt's answer ends: a message that joined without a prompt
 *  of its own took it over (`_x.ai/interject`). */
function promptOwner(turn: AcpTurn): AcpTurn {
  let owner = turn;
  while (owner.takenOverBy) owner = owner.takenOverBy;
  return owner;
}
