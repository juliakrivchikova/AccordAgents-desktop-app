import { codexAppServerMessageKind } from "../appServerErrors";
import { handleCodexAppServerCompactNotification, isCodexAppServerCompactCompleteEvent } from "../appServerEvents";
import { handleCodexAppServerNotice, handleCodexProcessNotice } from "../appServerNotices";
import { MAX_CLI_ERROR_CHARS } from "../../constants";
import { truncateText } from "../../runs/outputText";
import { asRecord, findStringField, lineSplitter, parseJsonRecord, stringField } from "../../runs/records";
import { RpcRequests, type RpcAnswer } from "../../runs/rpcRequests";
import type { AppServerModules } from "./modules";
import type { AppServerLaunch } from "./launch";
import { runsOnOwnSignIn } from "../../../cliPlanUsage";

/** The app-server process's own lines: requests sent to it, its answers, and its end. */
export class AppServerConnection {
  private readonly lines = { stdout: lineSplitter((line) => this.handleLine(line)), stderr: lineSplitter((line) => this.handleLine(line)) };
  private stderr = "";
  closed = false;
  accountEpoch: number;
  private readonly profileEpoch: number;
  private confirmingAccount = false;
  private checkingAccountUpdate = false;
  private readonly requests = new RpcRequests((message) => this.writeServerMessage(message),
    (error, method) => new Error(stringField(error, "message") ?? `${method} failed`));

  constructor(
    private readonly server: Pick<AppServerModules, "approvals" | "guardian" | "mcpSignIn" | "thread" | "tools" | "turns">,
    private readonly launch: Pick<AppServerLaunch, "child" | "cli" | "options" | "participant" | "scopeKey">
  ) {
    this.accountEpoch = launch.cli.planUsage.codexEpoch;
    this.profileEpoch = launch.cli.planUsage.codexProfileEpoch;
  }

  private checkAccountAfterChange(): void {
    const usage = this.launch.cli.planUsage;
    if (this.confirmingAccount || this.profileEpoch !== usage.codexProfileEpoch) return;
    this.confirmingAccount = true;
    const epoch = usage.codexEpoch;
    void this.sendRequest("account/rateLimits/read", { excludeResetCreditDetails: true }, 15_000).then((read) => {
      if (epoch === usage.codexEpoch && usage.matchesCodexAccount(read)) this.accountEpoch = epoch;
    }).catch(() => undefined).finally(() => { this.confirmingAccount = false; });
  }

  /** Codex said `account/updated` on this connection: the plan usage is
   *  dropped only if the sign-in really changed, and then this connection,
   *  which saw the new one, reads for it (the others confirm theirs first). */
  private checkAccountUpdate(params: unknown): void {
    if (this.checkingAccountUpdate) return;
    this.checkingAccountUpdate = true;
    void this.launch.cli.planUsage.confirmCodexAccountUpdate(params, (method, request) => this.sendRequest(method, request, 15_000)).then((epoch) => {
      if (epoch !== undefined) this.accountEpoch = epoch;
    }).catch(() => undefined).finally(() => { this.checkingAccountUpdate = false; });
  }

  /** `onAnswer`: told as Codex's answer is read, before the notifications
   *  that follow it in the same output are (a steer hands its turn over there). */
  sendRequest(method: string, params: unknown, timeoutMs?: number, onAnswer?: (answer: RpcAnswer) => void): Promise<unknown> {
    return this.requests.send(method, params, { timeoutMs, onAnswer });
  }

  writeServerMessage(message: Record<string, unknown>): Promise<void> {
    if (this.closed || this.launch.child.exitCode !== null || this.launch.child.killed) {
      return Promise.reject(new Error("codex app-server process is not running"));
    }
    return new Promise<void>((resolve, reject) => {
      this.launch.child.stdin.write(`${JSON.stringify(message)}\n`, (error) => error ? reject(error) : resolve());
    });
  }

  private handleLine(line: string): void {
    const record = parseJsonRecord(line);
    if (!record) return;
    const messageKind = codexAppServerMessageKind(record);
    if (messageKind === "server-request") {
      this.server.approvals.handleServerRequest(record);
      return;
    }
    if (messageKind === "response") {
      this.requests.answer(record);
      return;
    }
    if (this.server.approvals.handleServerRequestResolved(record)) {
      return;
    }
    // Pushed with every model response: the account's plan usage (on the
    // CLI's own sign-in only; an added provider has no plan).
    if ((record.method === "account/updated" || record.method === "account/rateLimits/updated") &&
        runsOnOwnSignIn(this.launch.participant, this.launch.options.agentEnv)) {
      if (this.accountEpoch !== this.launch.cli.planUsage.codexEpoch) {
        this.checkAccountAfterChange();
      } else if (record.method === "account/updated") {
        // An account/read in flight answers for itself.
        if (!this.requests.waitsFor("account/read")) this.checkAccountUpdate(record.params);
      } else if (record.method === "account/rateLimits/updated") {
        this.launch.cli.planUsage.noteCodexRateLimitsUpdated(record.params);
      }
    }
    this.server.tools.handleNotification(record);
    this.server.mcpSignIn.handleNotification(record);
    // What Codex says outside any one turn (its MCP servers starting, its plan limits), and before a turn opens: to the
    // running turn's message, else to the one whose thread is opening.
    const turns = this.server.turns, method = stringField(record, "method"), params = asRecord(record.params) ?? {};
    const threadId = stringField(params, "threadId");
    if (method && (!threadId || !this.server.thread.threadId || threadId === this.server.thread.threadId)) {
      handleCodexProcessNotice(method, params, turns.processNotices, turns.pendingTurn?.onOutput ?? turns.startOutput);
      if (!turns.pendingTurn && turns.startOutput && handleCodexAppServerNotice(method, params, { onOutput: turns.startOutput })) return;
    }
    this.server.approvals.handleFileChangePatchUpdated(record);
    this.server.approvals.handleItemCompletedApprovalRetirement(record);
    const noteCompaction = (): void => {
      this.launch.cli.warmAgents.noteMemberCompaction(this.launch.scopeKey);
    };
    const compact = this.server.turns.pendingCompact;
    const recordedBefore = compact?.compactionRecorded === true;
    if (handleCodexAppServerCompactNotification(record, this.launch.participant, compact, () => this.server.turns.cleanupPendingCompact(), (error) => this.server.turns.rejectPendingCompact(error))) {
      // Codex's record of the /compact: told at once (memberCompactionReported, for a restart).
      if (compact?.compactionRecorded && !recordedBefore) noteCompaction();
      return;
    }
    if (isCodexAppServerCompactCompleteEvent(record)) {
      const eventThreadId = findStringField(record, ["threadId", "thread_id"]);
      const expectedThreadId = this.server.turns.pendingTurn?.threadId ?? this.server.thread.threadId;
      if (!eventThreadId || (Boolean(expectedThreadId) && eventThreadId === expectedThreadId)) {
        noteCompaction();
      }
      return;
    }
    this.server.guardian.handleGuardianReviewCompleted(record);
    this.launch.cli.codexAppServerNotifications.handleCodexAppServerNotification(
      record,
      this.launch.participant,
      this.server.turns.pendingTurn,
      () => this.server.turns.cleanupPendingTurn(),
      (error) => this.server.turns.rejectPendingTurn(error),
      (error) => this.server.guardian.rejectPendingGuardianApprovals(error),
      noteCompaction
    );
  }

  private handleData(chunk: string, stream: "stdout" | "stderr"): void {
    if (stream === "stderr") this.stderr = truncateText(`${this.stderr}${chunk}`, MAX_CLI_ERROR_CHARS);
    this.lines[stream](chunk);
  }

  listen(): void {
  this.launch.child.stdout.on("data", (chunk: string) => this.handleData(chunk, "stdout"));
  this.launch.child.stderr.on("data", (chunk: string) => this.handleData(chunk, "stderr"));
  this.launch.child.stdin.on("error", (error) => this.closeWith(error));
  this.launch.child.on("error", (error) => this.closeWith(error));
  this.launch.child.on("close", (exitCode, signal) => {
    const exitDetail = signal
      ? ` after signal ${signal}`
      : exitCode === null
        ? ""
        : ` with code ${exitCode}`;
    this.closeWith(new Error(`codex app-server process exited${exitDetail}${!signal && this.stderr ? `: ${this.stderr}` : ""}`));
  });
  }

  /** The process can no longer answer: everything waiting on it fails with `error`. */
  private closeWith(error: Error): void {
    this.closed = true;
    this.server.turns.rejectPendingTurn(error);
    this.server.turns.rejectPendingCompact(error);
    this.server.guardian.rejectPendingGuardianApprovals(error);
    this.requests.failAll(error);
  }
}
