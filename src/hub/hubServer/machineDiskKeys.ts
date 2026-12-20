import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { HubDevice } from "../../shared/hubProtocol";
import {
  MACHINE_KEY_EVENT_KEPT_MS, MACHINE_START_CONFIRMATION_MS, MACHINE_START_SHOWN_MS, MACHINE_UNLOCK_POLL_MS, canonicalMachineDiskKeyRecord, isHex32,
  isMachineDiskKeyRecord, machineDiskKeyConfirmText, machineDiskKeyRecordText, machineUnlockText, type MachineDiskKeyConfirmRequest,
  type MachineDiskKeyMoveRequest, type MachineDiskKeyNextRequest, type MachineDiskKeyRecord, type MachineDiskKeyState, type MachineKeyEventDismissRequest,
  type MachineRemoveRequest, type MachineStartConfirmRequest, type MachineStartsResponse,
  type MachineUnlockNonceResponse, type MachineUnlockRefusal, type MachineUnlockResponse
} from "../../shared/machineDiskKey";
import { sha256Hex } from "../../main/services/hubAuth";
import { HubRequestError } from "./httpAnswers";
import type { HubServerModules } from "./modules";
import type { HubServerDependencies } from "./dependencies";

/** Requests from one address in a minute: every virtual machine on one Mac
 *  shares its address, and each waiting one asks twice every 5 seconds. */
const UNLOCK_CALLS_PER_ADDRESS = 1_200;
const UNLOCK_CALLS_ALL = 12_000;
/** Polls with a valid HMAC one machine makes in a minute. */
const UNLOCK_CALLS_PER_MACHINE = 60;
/** A number is good for one poll, this long. */
const NONCE_MS = 60_000;
const NONCES_KEPT = 20_000;
/** Numbers asked under one machine's id do not crowd out the others': a
 *  machine asks for one right before each poll, so a few are plenty. */
const NONCES_PER_MACHINE = 8;
/** A start whose boot polled this recently holds the machine's request: a
 *  second boot asking meanwhile (a copy) waits instead of replacing it. */
const START_HELD_MS = 3 * MACHINE_UNLOCK_POLL_MS;
/** How long a live socket has to answer a ping before a start goes on: long
 *  enough for a busy machine, whose socket a copy's poll would otherwise close
 *  (and be taken for an ordinary start); short against the 30 s heartbeat
 *  for a machine that crashed and starts again. */
const LIVE_ANSWER_MS = 10_000;
const DEVICE_ID = /^[A-Za-z0-9_:.-]{1,200}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;
/** Where the server keeps whether it was restored from a snapshot. */
const STATE_DOCUMENT = "machine-disk-keys";

interface KeyState {
  /** The cloud instance the server last ran on. */
  instanceId?: string;
  /** Set when it found itself on another one: restored from a snapshot. */
  lockedSince?: string;
}

/** What the owner's devices are told about (a phone is rung, a desktop told live). */
export interface MachineKeyNotice {
  kind: "start" | "copy-while-running";
  deviceId: string;
  machineName: string;
  /** A start from another network than the last start the server released. */
  addressChanged?: boolean;
}

export class MachineDiskKeys {
  private readonly nonces = new Map<string, { deviceId: string; startHash: string; at: number }>();
  private readonly noncesOf = new Map<string, string[]>();
  private readonly calls = new Map<string, number[]>();
  private readonly machineCalls = new Map<string, number[]>();
  private state?: Promise<KeyState>;

  constructor(
    private readonly server: Pick<HubServerModules, "liveSockets">,
    private readonly deps: Pick<HubServerDependencies, "now" | "options">
  ) {}

  private get store() {
    return this.deps.options.storage.hubMachineDiskKeys();
  }

  private iso(): string {
    return new Date(this.deps.now()).toISOString();
  }

  limit(address: string): void {
    const now = this.deps.now();
    const recent = (this.calls.get(address) ?? []).filter((at) => now - at < 60_000);
    const all = [...this.calls.values()].reduce((count, list) => count + list.filter((at) => now - at < 60_000).length, 0);
    if (recent.length >= UNLOCK_CALLS_PER_ADDRESS || all >= UNLOCK_CALLS_ALL) throw new HubRequestError(429, "Too many requests; try again in a minute.");
    recent.push(now);
    this.calls.set(address, recent);
    if (this.calls.size > 1_000) {
      for (const [key, list] of this.calls) if (!list.some((at) => now - at < 60_000)) this.calls.delete(key);
    }
  }

  /** Counted only once the poll proved the machine's pass: a stranger's
   *  guesses do not use up a machine's turns. */
  private limitMachine(deviceId: string): void {
    const now = this.deps.now();
    const recent = (this.machineCalls.get(deviceId) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= UNLOCK_CALLS_PER_MACHINE) throw new HubRequestError(429, "Too many requests; try again in a minute.");
    recent.push(now);
    this.machineCalls.set(deviceId, recent);
  }

  private keyState(): Promise<KeyState> {
    this.state ??= this.deps.options.storage.hub().document(STATE_DOCUMENT)
      .then((stored) => (stored?.value && typeof stored.value === "object" ? stored.value as KeyState : {}))
      .catch((error: unknown) => {
        this.state = undefined;
        throw error;
      });
    return this.state;
  }

  private async saveState(state: KeyState): Promise<void> {
    await this.deps.options.storage.hub().setDocument(STATE_DOCUMENT, state, this.iso());
    this.state = Promise.resolve(state);
  }

  /**
   * At start: the cloud instance the server runs on. Another one than last
   * time means the server was restored from a snapshot (or moved by one):
   * it releases no key until its owner's computer checked the roster with
   * it, and no start or yes from before counts.
   */
  async noteInstance(instanceId: string | undefined): Promise<void> {
    const state = await this.keyState();
    if (!instanceId) {
      // It knew its instance and cannot read it now: it may have been
      // restored, so it waits for the roster too (its instance stays as it
      // was, to compare with at its next start).
      if (state.instanceId !== undefined && !state.lockedSince) {
        await this.saveState({ ...state, lockedSince: this.iso() });
        this.deps.options.debugLog?.("hub.machine-keys.instance-unknown", {});
      }
      return;
    }
    if (state.instanceId === instanceId) return;
    const restored = state.instanceId !== undefined;
    if (restored) await this.store.clearStarts();
    await this.saveState({ instanceId, ...(restored ? { lockedSince: this.iso() } : state.lockedSince ? { lockedSince: state.lockedSince } : {}) });
    if (restored) this.deps.options.debugLog?.("hub.machine-keys.restored", { instanceId });
  }

  /** Whether the server waits for its owner's computer to check the roster. */
  async locked(): Promise<boolean> {
    return Boolean((await this.keyState()).lockedSince);
  }

  /** The owner's computer put its roster here: machines it removed after the
   *  snapshot are gone again, with their keys. */
  async rosterChecked(): Promise<void> {
    const state = await this.keyState();
    if (!state.lockedSince) return;
    const { lockedSince: _done, ...rest } = state;
    await this.saveState(rest);
    this.deps.options.debugLog?.("hub.machine-keys.roster-checked", {});
  }

  private async refuseWhileLocked(): Promise<void> {
    if (await this.locked()) throw refusal("server-restored");
  }

  /** A one-time number for one poll of one start. */
  async nonce(value: unknown): Promise<MachineUnlockNonceResponse> {
    const body = value as { deviceId?: unknown; startHash?: unknown } | undefined;
    if (typeof body?.deviceId !== "string" || !DEVICE_ID.test(body.deviceId) || !isHex32(body.startHash)) throw new HubRequestError(400, "Invalid request.");
    await this.refuseWhileLocked();
    const keys = await this.store.keys(body.deviceId);
    if (!keys.current || !await this.store.mayHold(body.deviceId)) throw refusal("removed");
    const now = this.deps.now();
    if (this.nonces.size >= NONCES_KEPT) {
      for (const [key, kept] of this.nonces) if (now - kept.at >= NONCE_MS) this.nonces.delete(key);
      if (this.nonces.size >= NONCES_KEPT) throw new HubRequestError(429, "Too many requests; try again in a minute.");
    }
    const nonce = randomBytes(32).toString("base64url");
    const own = (this.noncesOf.get(body.deviceId) ?? []).filter((kept) => this.nonces.has(kept));
    while (own.length >= NONCES_PER_MACHINE) this.nonces.delete(own.shift()!);
    own.push(nonce);
    this.noncesOf.set(body.deviceId, own);
    this.nonces.set(nonce, { deviceId: body.deviceId, startHash: body.startHash, at: now });
    return { ok: true, nonce, generations: [keys.current.generation, ...(keys.next ? [keys.next.generation] : [])] };
  }

  /**
   * One poll of a start. The machine proves its pass (HMAC with C over its
   * id, the generation, the number and the start's hash) and shows L. It
   * gets its wrapped key only when nothing of it runs now and its owner
   * confirmed this very start.
   */
  async unlock(value: unknown, socketAddress: string): Promise<MachineUnlockResponse> {
    const address = plainAddress(socketAddress);
    const body = value as { deviceId?: unknown; generation?: unknown; nonce?: unknown; start?: unknown; mac?: unknown } | undefined;
    if (typeof body?.deviceId !== "string" || !DEVICE_ID.test(body.deviceId) || !Number.isSafeInteger(body.generation) || (body.generation as number) < 1 ||
        typeof body.nonce !== "string" || !NONCE.test(body.nonce) || !isHex32(body.start) || !isHex32(body.mac)) {
      throw new HubRequestError(400, "Invalid request.");
    }
    const deviceId = body.deviceId;
    const generation = body.generation as number;
    const startHash = sha256Hex(body.start);
    // One poll per number, for the start it was given to.
    const given = this.nonces.get(body.nonce);
    this.nonces.delete(body.nonce);
    if (!given || given.deviceId !== deviceId || given.startHash !== startHash || this.deps.now() - given.at >= NONCE_MS) {
      throw new HubRequestError(401, "Ask for a new number.");
    }
    await this.refuseWhileLocked();
    const keys = await this.store.keys(deviceId);
    if (!keys.current || !await this.store.mayHold(deviceId)) throw refusal("removed");
    const record = [keys.current, keys.next].find((candidate) => candidate?.generation === generation);
    if (!record || !macMatches(record.confirmKey, machineUnlockText(deviceId, generation, body.nonce, startHash), body.mac)) {
      throw new HubRequestError(401, "The pass does not match.");
    }
    this.limitMachine(deviceId);
    const name = await this.machineName(deviceId);
    // Its key is open somewhere right now: whoever asks is another copy.
    if (await this.server.liveSockets.answers(deviceId, LIVE_ANSWER_MS)) {
      if (await this.store.addEvent(randomUUID(), deviceId, "copy-while-running", startHash, address, this.iso())) {
        this.tell({ kind: "copy-while-running", deviceId, machineName: name });
      }
      throw refusal("running");
    }
    let start = await this.store.start(deviceId);
    const held = start && !start.releasedAt && start.startHash !== startHash && this.deps.now() - Date.parse(start.polledAt) < START_HELD_MS;
    if (held) return { ok: true, state: "waiting-owner" };
    if (!start || start.startHash !== startHash || start.releasedAt) {
      // A new start (or this one again after its key was taken): the owner
      // is asked about it, once.
      const requestId = `machine-start-${randomUUID()}`;
      await this.store.openStart(requestId, deviceId, startHash, address, this.iso());
      start = await this.store.start(deviceId);
      this.tell({ kind: "start", deviceId, machineName: name, addressChanged: keys.lastReleaseAddress !== undefined && keys.lastReleaseAddress !== address });
      this.deps.options.debugLog?.("hub.machine-keys.start", { deviceId, requestId });
    } else {
      await this.store.polled(start.requestId, this.iso());
    }
    if (!start) return { ok: true, state: "waiting-owner" };
    if (start.confirmedAt && this.deps.now() - Date.parse(start.confirmedAt) < MACHINE_START_CONFIRMATION_MS) {
      await this.refuseWhileLocked();
      const wrappedKey = await this.store.release(start.requestId, deviceId, startHash, generation, address, this.iso());
      if (wrappedKey) {
        this.deps.options.debugLog?.("hub.machine-keys.released", { deviceId, requestId: start.requestId, generation });
        this.server.liveSockets.tellConfirmers();
        return { ok: true, state: "released", generation, wrappedKey };
      }
    }
    return { ok: true, state: "waiting-owner", requestId: start.requestId };
  }

  /** The machine reads its own record (to check a new one it filed). */
  async diskKey(device: HubDevice): Promise<MachineDiskKeyState> {
    if (device.role !== "machine") throw new HubRequestError(403, "Only a machine reads its disk key record.");
    const keys = await this.store.keys(device.deviceId);
    if (!keys.current) throw new HubRequestError(404, "This server keeps no disk key for this machine.");
    return { ok: true, current: keys.current, ...(keys.next ? { next: keys.next } : {}) };
  }

  /** A new pass: its record waits beside the current one until the machine
   *  confirms it. Only the machine's own key can file it. */
  async putNext(device: HubDevice, value: unknown): Promise<{ ok: true }> {
    if (device.role !== "machine") throw new HubRequestError(403, "Only a machine changes its disk key record.");
    const body = value as Partial<MachineDiskKeyNextRequest> | undefined;
    if (!body || !Number.isSafeInteger(body.basedOn) || !isMachineDiskKeyRecord(body.next) || body.next.generation !== (body.basedOn as number) + 1) {
      throw new HubRequestError(400, "Invalid disk key record.");
    }
    if (!await this.store.putNext(device.deviceId, body.basedOn as number, canonicalMachineDiskKeyRecord(body.next), this.iso())) {
      throw new HubRequestError(409, "The record it is based on is not the current one.");
    }
    return { ok: true };
  }

  /** The machine read the new record back and opened its key with it: it
   *  becomes the current one, and the one before it is forgotten. */
  async confirmNext(device: HubDevice, value: unknown): Promise<{ ok: true }> {
    if (device.role !== "machine") throw new HubRequestError(403, "Only a machine changes its disk key record.");
    const body = value as Partial<MachineDiskKeyConfirmRequest> | undefined;
    if (!body || !Number.isSafeInteger(body.generation) || !isHex32(body.mac)) throw new HubRequestError(400, "Invalid confirmation.");
    const keys = await this.store.keys(device.deviceId);
    const proves = (record: MachineDiskKeyRecord) => macMatches(record.confirmKey,
      machineDiskKeyConfirmText(device.deviceId, record.generation, sha256Hex(machineDiskKeyRecordText(device.deviceId, record))), body.mac!);
    const { current, next } = keys;
    if (next && next.generation === body.generation && proves(next)) {
      await this.store.promote(device.deviceId, next.generation);
      return { ok: true };
    }
    // Confirmed already (its answer was lost): the same yes again.
    if (!next && current && current.generation === body.generation && proves(current)) return { ok: true };
    throw new HubRequestError(409, "That record is not waiting to be confirmed.");
  }

  /** Its owner's server moved here (§11): the machine brings the record its
   *  server before kept, once; the same record again is the same yes. */
  async moveIn(device: HubDevice, value: unknown): Promise<{ ok: true }> {
    if (device.role !== "machine") throw new HubRequestError(403, "Only a machine brings its disk key record.");
    const body = value as Partial<MachineDiskKeyMoveRequest> | undefined;
    if (!body || !isMachineDiskKeyRecord(body.record)) throw new HubRequestError(400, "Invalid disk key record.");
    if (!await this.store.adoptMoved(device.deviceId, canonicalMachineDiskKeyRecord(body.record), this.iso())) {
      throw new HubRequestError(409, "This server keeps another disk key record for this machine.");
    }
    return { ok: true };
  }

  /** The machine moved to another server: this one never releases its key. */
  async forget(device: HubDevice): Promise<{ ok: true }> {
    if (device.role !== "machine") throw new HubRequestError(403, "Only a machine gives up its disk key record.");
    await this.store.forget(device.deviceId);
    return { ok: true };
  }

  /** The starts that wait for the owner, and copies that tried to start. */
  async starts(device: HubDevice): Promise<MachineStartsResponse> {
    confirmer(device);
    const now = this.deps.now();
    const reads = await this.deps.options.storage.hubOps().cursorTimes().catch(() => new Map<string, { updatedAt: string }>());
    const live = this.server.liveSockets.connectedDevices();
    const requests = await Promise.all((await this.store.openStarts(new Date(now - MACHINE_START_SHOWN_MS).toISOString())).map(async (start) => {
      const keys = await this.store.keys(start.deviceId);
      const lastSeenAt = reads.get(start.deviceId)?.updatedAt;
      const confirmed = start.confirmedAt && now - Date.parse(start.confirmedAt) < MACHINE_START_CONFIRMATION_MS ? start.confirmedAt : undefined;
      return {
        requestId: start.requestId, deviceId: start.deviceId, machineName: await this.machineName(start.deviceId), requestedAt: start.requestedAt,
        address: start.address, addressChanged: keys.lastReleaseAddress !== undefined && keys.lastReleaseAddress !== start.address, startHash: start.startHash,
        ...(keys.lastReleaseAddress ? { lastAddress: keys.lastReleaseAddress } : {}),
        ...(lastSeenAt ? { lastSeenAt } : {}), ...(confirmed ? { confirmedAt: confirmed } : {}), online: live.has(start.deviceId)
      };
    }));
    const events = await Promise.all((await this.store.events(new Date(now - MACHINE_KEY_EVENT_KEPT_MS).toISOString())).map(async (event) => ({
      ...event, machineName: await this.machineName(event.deviceId), online: live.has(event.deviceId)
    })));
    return { ok: true, requests, events, removals: await this.store.removals() };
  }

  /** The owner read a copy's event (Got it): her other devices stop showing it. */
  async dismissEvent(device: HubDevice, value: unknown): Promise<{ ok: true }> {
    confirmer(device);
    const body = value as Partial<MachineKeyEventDismissRequest> | undefined;
    if (typeof body?.eventId !== "string" || !/^[0-9a-f-]{36}$/.test(body.eventId)) throw new HubRequestError(400, "Invalid event.");
    await this.store.dismissEvent(body.eventId, this.iso());
    this.server.liveSockets.tellConfirmers();
    return { ok: true };
  }

  /**
   * The owner removes a machine where she answers its start or a copy's
   * event (agreement on disk encryption, §8: the event comes with Remove
   * machine). The server never releases its key again from now on, without
   * her computer; her computer, told by the starts, takes it off the roster
   * and erases a running machine's disk (§11) when it is next on.
   */
  async remove(device: HubDevice, value: unknown): Promise<{ ok: true }> {
    confirmer(device);
    const body = value as Partial<MachineRemoveRequest> | undefined;
    if (typeof body?.deviceId !== "string" || !DEVICE_ID.test(body.deviceId)) throw new HubRequestError(400, "Invalid machine.");
    if (!await this.store.remove(body.deviceId, device.deviceId, this.iso())) throw new HubRequestError(404, "This server knows no such machine.");
    this.deps.options.debugLog?.("hub.machine-keys.removed", { deviceId: body.deviceId, by: device.deviceId });
    this.server.liveSockets.tellConfirmers();
    return { ok: true };
  }

  /** The owner's explicit yes to one start, from a desktop or a phone that
   *  sees the whole account; the first answer counts. */
  async confirmStart(device: HubDevice, value: unknown): Promise<{ ok: true }> {
    confirmer(device);
    const body = value as Partial<MachineStartConfirmRequest> | undefined;
    if (typeof body?.requestId !== "string" || !/^machine-start-[0-9a-f-]{36}$/.test(body.requestId) || !isHex32(body.startHash)) {
      throw new HubRequestError(400, "Invalid confirmation.");
    }
    await this.refuseWhileLocked();
    const start = await this.store.startById(body.requestId);
    if (!start || start.releasedAt) throw new HubRequestError(410, "This start is no longer waiting.");
    if (!await this.store.confirm(body.requestId, body.startHash, device.deviceId, this.iso())) {
      throw new HubRequestError(409, "This start is no longer waiting.");
    }
    this.deps.options.debugLog?.("hub.machine-keys.confirmed", { deviceId: start.deviceId, requestId: start.requestId, by: device.deviceId });
    // Her other devices take the card down now, not at their next read.
    this.server.liveSockets.tellConfirmers();
    return { ok: true };
  }

  private async machineName(deviceId: string): Promise<string> {
    const device = (await this.deps.options.storage.hub().devices()).find((item) => item.deviceId === deviceId);
    return device?.name ?? await this.store.claimedName(deviceId) ?? "A machine";
  }

  private tell(notice: MachineKeyNotice): void {
    this.server.liveSockets.tellConfirmers();
    try {
      this.deps.options.onMachineKeyNotice?.(notice);
    } catch {
      // A ring that fails does not stop a start.
    }
  }
}

/** Who may confirm a start: the owner's desktops, and a phone that sees the
 *  whole account. Never a machine, never a phone of one chat. */
function confirmer(device: HubDevice): void {
  if (device.role === "owner" || device.role === "desktop") return;
  if (device.role === "phone" && device.scope?.scope === "device") return;
  throw new HubRequestError(403, "Only the owner's desktop or a phone that sees the whole account confirms a machine's start.");
}

export function machineCanConfirmStarts(device: HubDevice): boolean {
  try {
    confirmer(device);
    return true;
  } catch {
    return false;
  }
}

/** An IPv4 address as people know it: a dual-stack socket reports one as
 *  "::ffff:31.153.39.57", which the start card would show as it is. */
export function plainAddress(address: string): string {
  return address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
}

function macMatches(keyHex: string, text: string, macHex: string): boolean {
  const expected = createHmac("sha256", Buffer.from(keyHex, "hex")).update(text, "utf8").digest();
  const given = Buffer.from(macHex, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** "old-copy" is the machine's own finding (it has no pass the server takes). */
const REFUSALS: Record<Exclude<MachineUnlockRefusal, "old-copy">, { status: number; message: string }> = {
  "removed": { status: 410, message: "Its owner removed this machine; the server no longer releases its disk key." },
  "running": { status: 409, message: "This machine is running; another copy of its disk cannot start." },
  "server-restored": { status: 423, message: "The server waits for its owner's computer before it releases disk keys." }
};

function refusal(reason: Exclude<MachineUnlockRefusal, "old-copy">): HubRequestError {
  const { status, message } = REFUSALS[reason];
  return new HubRequestError(status, message);
}
