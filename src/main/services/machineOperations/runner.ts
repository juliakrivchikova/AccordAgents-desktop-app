import { createHash } from "node:crypto";
import {
  canonicalJson, isMachineMaintenanceOperation, machineOperationChanges,
  type MachineMaintenanceInputBody, type MachineMaintenanceOperation, type MachineMaintenanceProgressBody,
  type MachineMaintenanceRequestBody, type MachineMaintenanceResultBody, type MachineOperationEnd, type MachineOperationProgress,
  type MachineOperationSummary
} from "../../../shared/machineMaintenance";
import { KEPT_RESULT_BYTES, OperationJournal, type JournalEntry } from "./journal";
import { errorMessage } from "../machineInstaller/failureText";

/** What an operation gets to report its steps and to ask the User. */
export interface MachineOperationContext {
  requestId: string;
  signal: AbortSignal;
  progress(update: MachineOperationProgress): void;
  /** Says what the User is asked for and waits for the text the computer
   *  sends back (a sign-in code); rejects when the operation is stopped. */
  input(ask: MachineOperationProgress): Promise<string>;
  /** When the computer that asked was last heard about this operation (its
   *  request, or input of any kind, `alive` included). */
  heardAt(): number;
}

export type MachineOperationHandler = (operation: MachineMaintenanceOperation, context: MachineOperationContext) => Promise<unknown>;

export interface MachineOperationRunnerOptions {
  journalPath: string;
  /** This run of the machine's program (hello `instanceId`). */
  instanceId: () => string;
  handle: MachineOperationHandler;
  /** To the computer that asked; fails while it is away, which is fine: the
   *  journal and the report keep what it missed. */
  send(body: MachineMaintenanceProgressBody | MachineMaintenanceResultBody): Promise<void>;
  /** Why a change may not start now (the machine is stopping), if it may not. */
  changeRefused?(): string | undefined;
  /** Something in the journal changed: the report is due again. */
  onChanged?(): void;
  now?: () => Date;
}

/** How far the computer's clock may be ahead of this machine's. */
const CLOCK_SKEW_MS = 30_000;

interface LiveOperation {
  controller: AbortController;
  heardAt: number;
  waitingInput?: { resolve: (value: string) => void; reject: (error: Error) => void };
}

/**
 * Runs the maintenance operations the computer asks for (agreement «единый
 * механизм…», 2.1 «Живая операция»). A request is journaled before it starts
 * and answered from the journal when heard again; changes run one at a time
 * in the order asked, reads at once.
 */
export class MachineOperationRunner {
  private readonly journal: OperationJournal;
  private readonly now: () => Date;
  private changes: Promise<void> = Promise.resolve();
  private readonly live = new Map<string, LiveOperation>();

  constructor(private readonly options: MachineOperationRunnerOptions) {
    this.now = options.now ?? (() => new Date());
    this.journal = new OperationJournal(options.journalPath, this.now);
  }

  summaries(limit?: number): MachineOperationSummary[] {
    return this.journal.summaries(limit);
  }

  /** An operation is under way or waiting its turn: the machine is busy. */
  busy(): boolean {
    return this.live.size > 0 || this.journal.summaries(KEEP_LOOKUP).some((entry) => entry.state === "waiting" || entry.state === "running");
  }

  request(body: MachineMaintenanceRequestBody): void {
    if (typeof body.requestId !== "string" || !body.requestId || body.requestId.length > 100) return;
    const refuse = (error: string): void => { void this.answer({ type: "machine.maintenance.result", requestId: body.requestId, ok: false, end: "refused", error }); };
    if (!isMachineMaintenanceOperation(body.operation)) {
      refuse("This machine's program does not know that operation. Update its program and try again.");
      return;
    }
    const hash = createHash("sha256").update(canonicalJson(body.operation)).digest("hex");
    const known = this.journal.get(body.requestId);
    if (known) {
      if (known.hash !== hash) refuse("That request was already used for another operation.");
      else {
        const live = this.live.get(body.requestId);
        if (live) live.heardAt = this.now().getTime();
        this.repeat(known);
      }
      return;
    }
    if (body.instanceId && body.instanceId !== this.options.instanceId()) {
      refuse("The machine's program restarted since this was asked. Try again.");
      return;
    }
    const expiresAt = Date.parse(body.expiresAt);
    if (!Number.isFinite(expiresAt) || this.now().getTime() > expiresAt + CLOCK_SKEW_MS) {
      refuse("This request is too old; nothing was done.");
      return;
    }
    const changing = machineOperationChanges(body.operation);
    const refusal = changing ? this.options.changeRefused?.() : undefined;
    if (refusal) {
      refuse(refusal);
      return;
    }
    const operation = body.operation;
    this.journal.add({ requestId: body.requestId, hash, op: operation.op, state: "waiting", startedAt: this.now().toISOString(), seq: 0 });
    const live: LiveOperation = { controller: new AbortController(), heardAt: this.now().getTime() };
    this.live.set(body.requestId, live);
    const go = (): Promise<void> => this.run(body.requestId, operation, live);
    if (!changing) {
      void go();
    } else {
      // With a message: the computer shows only steps that have one.
      this.progress(body.requestId, { phase: "Waiting for another change on this machine to finish",
        message: "Waiting for another change on this machine to finish…" }, true);
      const turn = this.changes.then(go, go);
      this.changes = turn.catch(() => undefined);
    }
    this.options.onChanged?.();
  }

  input(body: MachineMaintenanceInputBody): void {
    const live = this.live.get(body.requestId);
    if (!live || !body.input || typeof body.input !== "object") return;
    live.heardAt = this.now().getTime();
    if (body.input.kind === "cancel") {
      live.controller.abort();
      const waiting = live.waitingInput;
      live.waitingInput = undefined;
      waiting?.reject(new Error("Stopped."));
      return;
    }
    if (body.input.kind === "text" && typeof body.input.value === "string" && live.waitingInput) {
      const waiting = live.waitingInput;
      live.waitingInput = undefined;
      waiting.resolve(body.input.value);
    }
  }

  private async run(requestId: string, operation: MachineMaintenanceOperation, live: LiveOperation): Promise<void> {
    if (live.controller.signal.aborted) {
      this.finish(requestId, "cancelled", { error: "Stopped before it started." });
      return;
    }
    this.journal.update(requestId, { state: "running" });
    const context: MachineOperationContext = {
      requestId,
      signal: live.controller.signal,
      progress: (update) => this.progress(requestId, update, false),
      input: (ask) => new Promise<string>((resolve, reject) => {
        if (live.controller.signal.aborted) {
          reject(new Error("Stopped."));
          return;
        }
        live.waitingInput = { resolve, reject };
        this.progress(requestId, ask, true);
      }),
      heardAt: () => live.heardAt
    };
    try {
      const result = await this.options.handle(operation, context);
      this.finish(requestId, live.controller.signal.aborted ? "cancelled" : "done", { result });
    } catch (error) {
      // A command's own last words, not only "bash exited with code 1".
      this.finish(requestId, live.controller.signal.aborted ? "cancelled" : "failed", { error: errorMessage(error) });
    } finally {
      this.live.delete(requestId);
    }
  }

  /** A new step: kept in memory at once and on disk when its phase changes,
   *  so a percent ticking does not rewrite the journal each time. */
  private progress(requestId: string, update: MachineOperationProgress, persist: boolean): void {
    const entry = this.journal.get(requestId);
    if (!entry || (entry.state !== "waiting" && entry.state !== "running")) return;
    const phaseChanged = entry.last?.phase !== update.phase;
    entry.seq += 1;
    entry.last = update;
    if (persist || phaseChanged) this.journal.update(requestId, {});
    void this.answer({ type: "machine.maintenance.progress", requestId, seq: entry.seq, ...update });
  }

  private finish(requestId: string, end: MachineOperationEnd, outcome: { result?: unknown; error?: string }): void {
    const kept = outcome.result === undefined ? undefined : JSON.stringify(outcome.result);
    const keep = kept !== undefined && Buffer.byteLength(kept) <= KEPT_RESULT_BYTES;
    const entry = this.journal.update(requestId, {
      state: end, endedAt: this.now().toISOString(),
      ...(outcome.error ? { error: outcome.error } : {}),
      ...(keep ? { result: outcome.result } : kept !== undefined ? { resultDropped: true } : {})
    });
    if (entry) void this.answer(resultOf(entry, outcome.result));
    this.options.onChanged?.();
  }

  /** The same request heard again: where it stands, or how it ended. */
  private repeat(entry: JournalEntry): void {
    if (entry.state === "waiting" || entry.state === "running") {
      void this.answer({ type: "machine.maintenance.progress", requestId: entry.requestId, seq: entry.seq, ...(entry.last ?? { phase: "Starting" }) });
      return;
    }
    void this.answer(resultOf(entry, entry.result));
  }

  private async answer(body: MachineMaintenanceProgressBody | MachineMaintenanceResultBody): Promise<void> {
    await this.options.send(body).catch(() => undefined);
  }
}

const KEEP_LOOKUP = 200;

function resultOf(entry: JournalEntry, result: unknown): MachineMaintenanceResultBody {
  const end = entry.state as MachineOperationEnd;
  if (end === "done" && entry.resultDropped && result === undefined) {
    return { type: "machine.maintenance.result", requestId: entry.requestId, ok: false, end, error: "It finished; ask for its result again." };
  }
  return {
    type: "machine.maintenance.result", requestId: entry.requestId, ok: end === "done", end,
    ...(entry.error ? { error: entry.error } : {}),
    ...(result !== undefined && end === "done" ? { result } : {})
  };
}
