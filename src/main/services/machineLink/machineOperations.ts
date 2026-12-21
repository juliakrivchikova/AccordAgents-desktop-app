import { randomUUID } from "node:crypto";
import type {
  MachineMaintenanceOp, MachineMaintenanceOperation, MachineMaintenanceProgressBody, MachineMaintenanceResultBody, MachineOperationProgress,
  MachineReport
} from "../../../shared/machineMaintenance";
import type { MachineCopyAckBody, MachineCopyPieceBody } from "../../../shared/machineProjectCopy";
import type { MachineConnection } from "./types";
import type { MachineLinkModules } from "./modules";
import type { MachineLinkDependencies } from "./dependencies";

/** How long a new request may wait to be started by the machine. */
const START_WITHIN_MS = 60_000;
/** How long an operation may say nothing before this computer stops waiting
 *  (the machine goes on with it; its report says how it ended). */
const SILENCE_MS = 3 * 60_000;
/** How long an operation asked as the machine just connected waits for its
 *  hello, which says what its program can do. */
const HELLO_WAIT_MS = 30_000;
/** After Stop: how long the machine's own word on how the step ended is
 *  waited for, before the operation ends here without it (its journal and
 *  report still say how it ended there). */
const STOP_ANSWER_MS = 10_000;

export interface MachineOperationCall {
  onProgress?: (progress: MachineOperationProgress) => void;
  signal?: AbortSignal;
  silenceMs?: number;
  /** Told the request's id as it is asked, for the input it may wait for. */
  onRequest?: (requestId: string) => void;
  /** Says this often that this computer still waits (a sign-in ends on the
   *  machine when that stops). */
  aliveEveryMs?: number;
}

/** One operation this computer waits for. */
export interface PendingMachineOperation {
  requestId: string;
  operation: MachineMaintenanceOperation;
  seq: number;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: MachineOperationProgress) => void;
  silenceMs: number;
  timer?: ReturnType<typeof setTimeout>;
  alive?: ReturnType<typeof setInterval>;
  /** Takes its Stop listener off the caller's signal. */
  detach?: () => void;
  /** Stopped here: its end is waited for only a short while. */
  stopping?: boolean;
}

/**
 * Maintenance of this computer's machines through the server (agreement
 * «единый механизм…», 2.1): one operation from the closed catalog, its steps
 * as they come, its end. Only the computer that accepted the machine asks; the
 * machine answers only it.
 */
export class MachineOperations {
  private readonly reportListeners: Array<(machineId: string, report: MachineReport) => void> = [];
  /** Who waits for a machine's word on each copy it is sent (projectCopy/sender.ts), by copy id. */
  private readonly copyAckListeners = new Map<string, { machineId: string; listener: (ack: MachineCopyAckBody) => void }>();

  constructor(
    private readonly link: Pick<MachineLinkModules, "machineConnections" | "machineMessages" | "settingsPublication">,
    private readonly deps: Pick<MachineLinkDependencies, "now" | "options" | "debugLogs">
  ) {}

  /** The machine's program does this operation itself (its hello says so). */
  supports(machineId: string, op: MachineMaintenanceOp): boolean {
    const record = this.link.machineConnections.connections.get(machineId)?.record ?? this.link.machineConnections.machineRecord(machineId);
    return Boolean(record?.lastHello?.maintenance?.operations?.includes(op));
  }

  /** Its program updates itself and its watchdog looks after it (its hello says so). */
  updatesItself(machineId: string): boolean {
    const record = this.link.machineConnections.connections.get(machineId)?.record ?? this.link.machineConnections.machineRecord(machineId);
    return record?.lastHello?.maintenance?.updatesItself === true;
  }

  async operate(machineId: string, operation: MachineMaintenanceOperation, call: MachineOperationCall = {}): Promise<unknown> {
    const connection = this.link.machineConnections.connections.get(machineId);
    if (!connection) throw new Error("That machine is not set up on this computer.");
    if (this.deps.options.desktopDeviceId !== connection.pairing.issuer.originId) {
      throw new Error(`${connection.record.name} is maintained by the computer that set it up.`);
    }
    if (!connection.machineDeviceId) throw new Error(`${connection.record.name} is not connected right now.`);
    // Connected a moment ago: what its program can do is in the hello it
    // sends next, not in one from before it (re)started.
    if (!connection.helloSeen) await this.helloFrom(connection, call.signal);
    return this.start(connection, operation, call);
  }

  /** Resolves once the connection was greeted, or after a short wait. */
  private helloFrom(connection: MachineConnection, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const emitter = this.link.machineConnections.emitter;
      const done = (): void => { clearTimeout(timer); emitter.off("hello", onHello); signal?.removeEventListener("abort", done); resolve(); };
      const onHello = (event: { machineId: string }): void => { if (event.machineId === connection.record.id) done(); };
      const timer = setTimeout(done, HELLO_WAIT_MS);
      timer.unref?.();
      emitter.on("hello", onHello);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  private start(connection: MachineConnection, operation: MachineMaintenanceOperation, call: MachineOperationCall): Promise<unknown> {
    const machineId = connection.record.id;
    if (!connection.machineDeviceId) return Promise.reject(new Error(`${connection.record.name} is not connected right now.`));
    if (!this.supports(machineId, operation.op)) {
      return Promise.reject(new Error(`${connection.record.name} runs a program that cannot do this yet. Update its program and try again.`));
    }
    if (call.signal?.aborted) return Promise.reject(new Error("Stopped."));
    return new Promise<unknown>((resolve, reject) => {
      const pending: PendingMachineOperation = {
        requestId: randomUUID(), operation, seq: -1, resolve, reject,
        ...(call.onProgress ? { onProgress: call.onProgress } : {}),
        silenceMs: call.silenceMs ?? SILENCE_MS
      };
      connection.pendingOperations.set(pending.requestId, pending);
      if (call.aliveEveryMs) {
        pending.alive = setInterval(() => {
          void this.link.machineMessages.send(connection, { type: "machine.maintenance.input", requestId: pending.requestId, input: { kind: "alive" } })
            .catch(() => undefined);
        }, call.aliveEveryMs);
        pending.alive.unref?.();
      }
      try { call.onRequest?.(pending.requestId); } catch { /* a listener never breaks the link */ }
      const signal = call.signal;
      if (signal) {
        const onAbort = (): void => {
          if (connection.pendingOperations.get(pending.requestId) !== pending) return;
          const stopped = (): void => this.settle(connection, pending, new Error("Stopped."));
          if (!connection.machineDeviceId) return stopped();
          pending.stopping = true;
          if (pending.timer) clearTimeout(pending.timer);
          pending.timer = setTimeout(stopped, STOP_ANSWER_MS);
          pending.timer.unref?.();
          void this.link.machineMessages.send(connection, {
            type: "machine.maintenance.input", requestId: pending.requestId, input: { kind: "cancel" }
          }).catch(stopped);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        pending.detach = () => signal.removeEventListener("abort", onAbort);
      }
      this.arm(connection, pending);
      void this.ask(connection, pending).catch((error: unknown) => this.settle(connection, pending, error instanceof Error ? error : new Error(String(error))));
    });
  }

  /** Text the operation waits for (a sign-in code). */
  async input(machineId: string, requestId: string, value: string): Promise<void> {
    const connection = this.link.machineConnections.connections.get(machineId);
    if (!connection?.pendingOperations.has(requestId)) throw new Error("That operation is not waiting any more.");
    await this.link.machineMessages.send(connection, { type: "machine.maintenance.input", requestId, input: { kind: "text", value } });
  }

  receiveProgress(connection: MachineConnection, body: MachineMaintenanceProgressBody): void {
    const pending = connection.pendingOperations.get(body.requestId);
    if (!pending || typeof body.seq !== "number" || body.seq <= pending.seq || typeof body.phase !== "string") return;
    pending.seq = body.seq;
    this.arm(connection, pending);
    try {
      pending.onProgress?.({
        phase: body.phase,
        ...(typeof body.message === "string" ? { message: body.message } : {}),
        ...(typeof body.percent === "number" ? { percent: body.percent } : {}),
        ...(body.interaction && typeof body.interaction === "object" ? { interaction: body.interaction } : {})
      });
    } catch { /* a listener never breaks the link */ }
  }

  receiveResult(connection: MachineConnection, body: MachineMaintenanceResultBody): void {
    const pending = connection.pendingOperations.get(body.requestId);
    if (!pending) return;
    if (body.ok) this.settle(connection, pending, undefined, body.result);
    else this.settle(connection, pending, new Error(body.error || (body.end === "cancelled" ? "Stopped." : "The machine could not do it.")));
  }

  /** A piece of a project's snapshot, to the machine (it answers with an ack). */
  async sendCopyPiece(machineId: string, piece: MachineCopyPieceBody): Promise<void> {
    const connection = this.link.machineConnections.connections.get(machineId);
    if (!connection?.machineDeviceId) throw new Error("That machine is not connected right now.");
    await this.link.machineMessages.send(connection, piece);
  }

  /** What waits in the socket to the machine's room, not sent yet. */
  copyBacklog(machineId: string): number {
    return this.link.machineConnections.connections.get(machineId)?.client.bufferedBytes?.() ?? 0;
  }

  onCopyAck(machineId: string, copyId: string, listener: (ack: MachineCopyAckBody) => void): () => void {
    const entry = { machineId, listener };
    this.copyAckListeners.set(copyId, entry);
    return () => { if (this.copyAckListeners.get(copyId) === entry) this.copyAckListeners.delete(copyId); };
  }

  receiveCopyAck(connection: MachineConnection, ack: MachineCopyAckBody): void {
    const entry = this.copyAckListeners.get(ack.copyId);
    if (!entry || entry.machineId !== connection.record.id) return;
    try { entry.listener(ack); } catch { /* a listener never breaks the link */ }
  }

  /** The machine's report: kept with it, for while it is away. */
  async receiveReport(connection: MachineConnection, report: MachineReport): Promise<void> {
    if (!report || report.version !== 1 || !Array.isArray(report.operations)) return;
    connection.record = { ...connection.record, lastReport: { ...report, operations: report.operations.slice(0, 20) } };
    await this.link.settingsPublication.persistRecord(connection);
    for (const listener of this.reportListeners) {
      try { listener(connection.record.id, connection.record.lastReport!); } catch { /* never breaks the link */ }
    }
  }

  onReport(listener: (machineId: string, report: MachineReport) => void): () => void {
    this.reportListeners.push(listener);
    return () => { const index = this.reportListeners.indexOf(listener); if (index >= 0) this.reportListeners.splice(index, 1); };
  }

  /** The machine greeted (it came back, or its program restarted): every
   *  operation still waited for is asked again, and the machine answers
   *  from its journal without doing anything twice. */
  askAgain(connection: MachineConnection): void {
    for (const pending of connection.pendingOperations.values()) {
      void this.ask(connection, pending).catch(() => undefined);
    }
  }

  /** The machine was removed: nothing more will come. */
  dropAll(connection: MachineConnection, reason: string): void {
    for (const pending of [...connection.pendingOperations.values()]) this.settle(connection, pending, new Error(reason));
  }

  private ask(connection: MachineConnection, pending: PendingMachineOperation): Promise<void> {
    const hello = connection.record.lastHello;
    return this.link.machineMessages.send(connection, {
      type: "machine.maintenance.request", requestId: pending.requestId,
      ...(hello?.instanceId ? { instanceId: hello.instanceId } : {}),
      expiresAt: new Date(this.deps.now().getTime() + START_WITHIN_MS).toISOString(),
      operation: pending.operation
    });
  }

  /** Waits for the next word from the machine, not for the whole operation. */
  private arm(connection: MachineConnection, pending: PendingMachineOperation): void {
    if (pending.stopping) return;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      this.settle(connection, pending, new Error(`${connection.record.name} has not said anything about this for a while. It may still be doing it; its page shows how it ends.`));
    }, pending.silenceMs);
    pending.timer.unref?.();
  }

  private settle(connection: MachineConnection, pending: PendingMachineOperation, error?: Error, result?: unknown): void {
    if (connection.pendingOperations.get(pending.requestId) !== pending) return;
    connection.pendingOperations.delete(pending.requestId);
    if (pending.timer) clearTimeout(pending.timer);
    if (pending.alive) clearInterval(pending.alive);
    pending.detach?.();
    if (error) {
      void this.deps.debugLogs.write("machine-link.operation.failed", { machineId: connection.record.id, op: pending.operation.op, message: error.message });
      pending.reject(error);
    } else {
      pending.resolve(result);
    }
  }
}
