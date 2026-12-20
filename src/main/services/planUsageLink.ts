import { randomUUID } from "node:crypto";
import type { PlanUsageReceipt } from "../../shared/hubProtocol";
import { isPlanUsageProvider, normalizePlanUsageSnapshot, planUsageReadReason } from "../../shared/planUsage";
import type {
  PlanUsageProvider, PlanUsageReadReason, PlanUsageRefreshRequest, PlanUsageRefreshResult, PlanUsageSnapshot, PlanUsageView
} from "../../shared/types";
import { HubHttpError, type HubClient } from "./hubClient";

/** A burst of changes (a reply's events) goes up once. */
const PUBLISH_DELAY_MS = 2_000;
/** A put that failed (the server away) is tried again after this. */
const PUBLISH_RETRY_MS = 60_000;
const RECEIPT_RETRY_MS = 3_000;
/** A read that changed only when it was checked goes up at most this often
 *  (new figures and the answers to a Refresh go at once): each put wakes every
 *  device that reads usage. */
const CHECK_PUBLISH_MS = 60_000;
// Allow three cold CLI RPCs, a retry of the signed upload and the desktop's final GET.
const REMOTE_READ_TIMEOUT_MS = 3 * 30_000 + 60_000 + 30_000;

interface PlanUsageRunner {
  planUsage(): PlanUsageSnapshot[];
  onPlanUsageChanged(listener: (snapshots: PlanUsageSnapshot[]) => void): () => void;
  refreshPlanUsage(provider: PlanUsageProvider, reason?: PlanUsageReadReason): Promise<PlanUsageSnapshot[]>;
}

/**
 * The plan usage of this device's CLI accounts on the User's server, and, on
 * the computer, every machine's from there: a member on a cloud machine shows
 * the ring its own machine's CLI reports, exactly as a local member shows
 * this computer's, and nothing goes around the server. Each device puts its
 * last value (PUT /v1/plan-usage); the server tells the live devices, and
 * the computer reads them all again. A machine reads its own again when the
 * computer asks through the server (its live socket).
 */
export class PlanUsageLink {
  private machines: PlanUsageView["machines"] = {};
  private readonly listeners = new Set<(view: PlanUsageView) => void>();
  private stopRunner?: () => void;
  private stopLive?: () => void;
  private publishTimer?: ReturnType<typeof setTimeout>;
  private publishDue = Infinity;
  private published?: string;
  private publishedFigures?: string;
  private publishedAt = 0;
  private liveConnected = false;
  private readonly receipts = new Map<string, { receipt: PlanUsageReceipt; expiresAt: number }>();
  private reading?: Promise<void>;
  private writes = Promise.resolve();
  private wake = 0;
  private readonly legacyMachines = new Set<string>();
  private readonly pending = new Map<string, {
    machineId: string; provider: PlanUsageProvider; send: () => void; finish: (failed?: PlanUsageRefreshResult["failed"]) => void;
  }>();
  /** Bumped by serverChanged: what an older server answers is dropped. */
  private generation = 0;

  constructor(private readonly options: {
    runner: PlanUsageRunner;
    client: () => HubClient | undefined;
    /** The computer: reads the machines' usage and follows the server live.
     *  A machine only puts its own (the runtime owns its live socket). */
    readsMachines: boolean;
    /** This device's id on the server: its own put is not read back. */
    ownDeviceId?: () => Promise<string>;
    log: (event: string, payload: Record<string, unknown>) => void;
    /** Others following the computer's one live socket: told when it
     *  connects (again) and of every word on it. */
    alsoLive?: { connected: () => void; frame: (frame: { type: string } & Record<string, unknown>) => void };
  }) {}

  /** Starts listening to this device's CLIs (reads happen from now on). */
  start(): void {
    this.stopRunner ??= this.options.runner.onPlanUsageChanged(() => {
      this.schedulePublish();
      this.emit();
    });
    this.serverChanged();
  }

  stop(): void {
    this.generation++;
    this.liveConnected = false;
    this.receipts.clear();
    for (const waiter of this.pending.values()) waiter.finish("server-unreachable");
    this.stopRunner?.();
    this.stopRunner = undefined;
    this.stopLive?.();
    this.stopLive = undefined;
    if (this.publishTimer) clearTimeout(this.publishTimer);
    this.publishTimer = undefined;
  }

  /** Another server, or the first one: put again, read again, followed live. */
  serverChanged(): void {
    for (const waiter of this.pending.values()) waiter.finish("server-unreachable");
    const generation = ++this.generation;
    this.receipts.clear();
    this.liveConnected = false;
    this.published = this.publishedFigures = undefined;
    this.machines = {};
    this.legacyMachines.clear();
    this.stopLive?.();
    this.stopLive = undefined;
    this.schedulePublish(0);
    const client = this.options.client();
    if (client && this.options.readsMachines) {
      this.stopLive = client.live((connected) => {
        if (generation !== this.generation) return;
        this.liveConnected = connected;
        if (connected) {
          for (const waiter of this.pending.values()) waiter.send();
          this.options.alsoLive?.connected();
          this.resumed();
          void this.readAfterCurrent().catch(() => undefined);
        } else {
          for (const waiter of this.pending.values()) waiter.finish("server-unreachable");
        }
      }, (frame) => {
        if (generation !== this.generation) return;
        this.handleLiveFrame(frame);
        this.options.alsoLive?.frame(frame);
      });
    }
    this.emit();
  }

  view(): PlanUsageView {
    return { wake: this.wake, local: this.options.runner.planUsage(), machines: this.machines };
  }

  resumed(): void {
    this.wake++;
    this.emit();
  }

  onChanged(listener: (view: PlanUsageView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Reads again: this device's CLI, or a machine's through the server (its
   *  answer comes back as that machine's put; the server says whether the
   *  machine is there to take the request). */
  async refresh(request: PlanUsageRefreshRequest): Promise<PlanUsageRefreshResult> {
    if (!isPlanUsageProvider(request.provider)) return { view: this.view() };
    if (!request.machineId) {
      const snapshots = await this.options.runner.refreshPlanUsage(request.provider, planUsageReadReason(request));
      const snapshot = snapshots.find((item) => item.provider === request.provider);
      return { view: this.view(), failed: snapshot ? snapshot.failure : "read-failed" };
    }
    const client = this.options.client();
    if (!client) return { view: this.view(), failed: "server-unreachable" };
    const machineId = request.machineId;
    const requestId = randomUUID();
    const failed = await new Promise<PlanUsageRefreshResult["failed"]>((resolve) => {
      let sent = false;
      const finish = (failure?: PlanUsageRefreshResult["failed"]) => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        resolve(failure);
      };
      let timer = setTimeout(() => finish("server-unreachable"), 10_000);
      timer.unref();
      const send = () => {
        if (sent) return;
        sent = true;
        clearTimeout(timer);
        timer = setTimeout(() => finish("timeout"), REMOTE_READ_TIMEOUT_MS);
        timer.unref();
        void client.requestPlanUsageRefresh({ requestId, machineId, provider: request.provider, ...(request.force === true ? { force: true } : {}),
          ...(request.userRequested === true ? { userRequested: true } : {}) })
          .then((answer) => {
            if (answer?.delivered === false) finish("machine-offline");
            else if (!answer?.receiptsSupported || this.legacyMachines.has(machineId)) finish("unconfirmed");
          }).catch((error: unknown) => {
            finish("server-unreachable");
            this.options.log("plan-usage.refresh-error", { machineId, message: error instanceof Error ? error.message : String(error) });
          });
      };
      this.pending.set(requestId, { machineId, provider: request.provider, send, finish });
      if (this.liveConnected) send();
    });
    return { view: this.view(), failed };
  }

  /** A word on the server's live socket (the machine passes its own here).
   *  The computer's own put is not read back. */
  handleLiveFrame(frame: { type: string } & Record<string, unknown>): void {
    if (frame.type === "plan-usage" && this.options.readsMachines) {
      const receipt = frame.receipt as Partial<PlanUsageReceipt> | undefined;
      const waiter = receipt?.requestId && this.pending.get(receipt.requestId);
      if (waiter && waiter.machineId === frame.machineId && receipt?.provider === waiter.provider) {
        void this.readAfterCurrent().then(() => waiter.finish(receipt.failed), () => waiter.finish("server-unreachable"));
        return;
      }
      void (this.options.ownDeviceId?.() ?? Promise.resolve(undefined)).catch(() => undefined).then((ownId) => {
        if (!ownId || frame.deviceId !== ownId) void this.readAfterCurrent().catch(() => undefined);
      });
    }
    if (frame.type === "plan-usage-refresh" && isPlanUsageProvider(frame.provider as string)) {
      const provider = frame.provider as PlanUsageProvider;
      const requestId = typeof frame.requestId === "string" ? frame.requestId : undefined;
      const generation = this.generation;
      void this.options.runner.refreshPlanUsage(provider, planUsageReadReason({ force: frame.force === true, userRequested: frame.userRequested === true })).then((snapshots) => {
        const snapshot = snapshots.find((item) => item.provider === provider);
        if (generation === this.generation) return this.publish(requestId ? { requestId, provider, failed: snapshot ? snapshot.failure : "read-failed" } : undefined);
      }).catch(() => {
        if (requestId && generation === this.generation) void this.publish({ requestId, provider, failed: "read-failed" });
      });
    }
  }

  /** The live link came back (the server may have restarted): put again. */
  reconnected(): void {
    this.published = this.publishedFigures = undefined;
    this.schedulePublish(0);
  }

  private emit(): void {
    const view = this.view();
    for (const listener of this.listeners) {
      try {
        listener(view);
      } catch {
        // A listener's failure must not stop the others.
      }
    }
  }

  private schedulePublish(delayMs = PUBLISH_DELAY_MS): void {
    const due = Date.now() + delayMs;
    if (this.publishTimer && this.publishDue <= due) return;
    this.publishDue = due;
    if (this.publishTimer) clearTimeout(this.publishTimer);
    this.publishTimer = setTimeout(() => {
      this.publishTimer = undefined;
      void this.publish();
    }, delayMs);
    this.publishTimer.unref?.();
  }

  private publish(receipt?: PlanUsageReceipt): Promise<void> {
    const generation = this.generation;
    if (receipt) this.receipts.set(receipt.requestId, { receipt, expiresAt: Date.now() + PUBLISH_RETRY_MS });
    this.writes = this.writes.then(() => generation === this.generation ? this.write(generation) : undefined);
    return this.writes;
  }

  private async write(generation: number): Promise<void> {
    const client = this.options.client();
    const snapshots = this.options.runner.planUsage();
    const body = JSON.stringify(snapshots);
    for (const [id, pending] of this.receipts) {
      if (pending.expiresAt <= Date.now()) this.receipts.delete(id);
    }
    const pending = [...this.receipts.values()];
    if (!client) {
      // Away from the server for a moment: the answer to a Refresh still goes up.
      if (pending.length) this.schedulePublish(RECEIPT_RETRY_MS);
      return;
    }
    if (!pending.length && (snapshots.length === 0 || body === this.published)) return;
    const figures = planUsageFigures(snapshots);
    if (!pending.length && figures === this.publishedFigures && Date.now() - this.publishedAt < CHECK_PUBLISH_MS) {
      this.schedulePublish(this.publishedAt + CHECK_PUBLISH_MS - Date.now());
      return;
    }
    try {
      if (!pending.length) await client.putPlanUsage(snapshots);
      for (const { receipt } of pending) {
        if (generation !== this.generation) return;
        await client.putPlanUsage(snapshots, receipt);
        if (generation === this.generation) this.receipts.delete(receipt.requestId);
      }
      if (generation === this.generation) {
        this.published = body;
        this.publishedFigures = figures;
        this.publishedAt = Date.now();
      }
    } catch (error) {
      // A server older than plan usage says 404: put again at the next change.
      const older = error instanceof HubHttpError && error.status === 404;
      this.options.log("plan-usage.publish-error", { message: error instanceof Error ? error.message : String(error), retry: !older });
      if (generation === this.generation && !older) this.schedulePublish(this.receipts.size ? RECEIPT_RETRY_MS : PUBLISH_RETRY_MS);
    }
  }

  /** Every machine's usage as the server keeps it; one read at a time, and
   *  one more when asked meanwhile. */
  private async readAfterCurrent(): Promise<void> {
    if (this.reading) await this.reading.catch(() => undefined);
    return this.readMachines();
  }

  private readMachines(): Promise<void> {
    if (this.reading) return this.reading;
    const generation = this.generation;
    this.reading = (async () => {
      const client = this.options.client();
      if (!client) return;
      const answer = await client.planUsage();
      if (generation !== this.generation) return;
      const machines: PlanUsageView["machines"] = {};
      for (const device of Array.isArray(answer?.devices) ? answer.devices : []) {
        if (typeof device?.machineId !== "string" || typeof device.updatedAt !== "string" || !Array.isArray(device.snapshots)) continue;
        const snapshots = device.snapshots.map(normalizePlanUsageSnapshot).filter((snapshot) => snapshot !== undefined);
        if (device.receiptsSupported === false) this.legacyMachines.add(device.machineId);
        else this.legacyMachines.delete(device.machineId);
        machines[device.machineId] = { snapshots, updatedAt: device.updatedAt };
      }
      this.machines = machines;
      this.emit();
      for (const waiter of this.pending.values()) {
        if (this.legacyMachines.has(waiter.machineId)) waiter.finish("unconfirmed");
      }
    })().catch((error: unknown) => {
      this.options.log("plan-usage.read-error", { message: error instanceof Error ? error.message : String(error) });
      throw error;
    }).finally(() => {
      this.reading = undefined;

    });
    return this.reading;
  }
}

/** The snapshots without when they were read: what a device's usage says. */
function planUsageFigures(snapshots: readonly PlanUsageSnapshot[]): string {
  return JSON.stringify(snapshots.map(({ checkedAt: _checked, attemptedAt: _attempted, changedAt: _changed, observedAt: _observed, ...figures }) => figures));
}
