/**
 * A virtual machine's disk is encrypted (agreement «шифрование диска
 * виртуальных машин на Mac», v6). The machine makes the disk's key K itself;
 * its owner's server keeps it only wrapped, as K⊕W, and cannot read it. W and
 * the confirm key C come from a pass P the machine keeps on its open boot
 * partition and changes after every unlock and every hour:
 *
 *   C = HKDF-SHA256(P, info "accordagents-disk-confirm-v1:<g>")
 *   W = HKDF-SHA256(P, info "accordagents-disk-wrap-v1:<g>")
 *
 * where g is the pass's generation. Every start of the machine asks the
 * server for K⊕W with a narrow request bound to a secret L the boot made in
 * memory, and the server releases it only once the owner confirmed that start
 * on a desktop or a phone.
 *
 * Every value is lowercase hex, so the machine's unlock program (shell and
 * openssl in the initramfs) reads and writes them without anything else.
 */

/** The record a machine files with its claim, and every new one after. */
export interface MachineDiskKeyRecord {
  generation: number;
  /** C, 32 bytes. */
  confirmKey: string;
  /** K⊕W, 32 bytes. */
  wrappedKey: string;
}

/** POST /v1/machine/unlock/nonce, unsigned: a one-time number for one start. */
export interface MachineUnlockNonceRequest {
  deviceId: string;
  /** sha256 hex of L (as its hex text). */
  startHash: string;
}

export interface MachineUnlockNonceResponse {
  ok: true;
  nonce: string;
  /** The generations the server takes now: the current one, and during a
   *  change of pass also the next. */
  generations: number[];
}

/** POST /v1/machine/unlock, unsigned: one poll of a start. */
export interface MachineUnlockRequest {
  deviceId: string;
  generation: number;
  nonce: string;
  /** L itself: only the boot that made it can show it. */
  start: string;
  /** HMAC-SHA256 with C over machineUnlockText. */
  mac: string;
}

/** How a poll stands. Refusals are HTTP errors with one of the reasons in
 *  MachineUnlockRefusal. */
export type MachineUnlockResponse =
  /** No request id while another boot of the same machine holds the request. */
  | { ok: true; state: "waiting-owner"; requestId?: string }
  | { ok: true; state: "released"; generation: number; wrappedKey: string };

/** Why the server refuses a start; the machine shows each as its own state. */
export type MachineUnlockRefusal =
  /** The owner removed it (or never kept it): the server holds no key. */
  | "removed"
  /** The machine is connected right now: this is another copy of its disk. */
  | "running"
  /** The server was restored from a snapshot and waits for its owner's
   *  computer to check its roster. */
  | "server-restored"
  /** No pass for a generation the server takes: an old copy. */
  | "old-copy";

/** GET /v1/machine/disk-key (the machine, signed): its own record. */
export interface MachineDiskKeyState {
  ok: true;
  current: MachineDiskKeyRecord;
  /** A change of pass that is not confirmed yet. */
  next?: MachineDiskKeyRecord;
}

/** PUT /v1/machine/disk-key (the machine, signed): a new pass's record. */
export interface MachineDiskKeyNextRequest {
  basedOn: number;
  next: MachineDiskKeyRecord;
}

/** POST /v1/machine/disk-key/confirm (the machine, signed): it read the new
 *  record back and opened K with it. */
export interface MachineDiskKeyConfirmRequest {
  generation: number;
  /** HMAC-SHA256 with the new C over machineDiskKeyConfirmText. */
  mac: string;
}

/** PUT /v1/machine/disk-key/move (the machine, signed, on this server's
 *  roster): the record its owner's server before kept, kept here as it was
 *  (§11, its owner's server moved). DELETE /v1/machine/disk-key (signed):
 *  the server it moved from forgets it. */
export interface MachineDiskKeyMoveRequest {
  record: MachineDiskKeyRecord;
}

/** A start waiting for the owner, as her devices list it. */
export interface MachineStartRequestView {
  requestId: string;
  deviceId: string;
  machineName: string;
  requestedAt: string;
  /** The address the request came from. */
  address: string;
  /** Not the address of the last start the server released. */
  addressChanged: boolean;
  /** The address of that last released start, when there was one. */
  lastAddress?: string;
  /** When the machine last read the server, if it ever did. */
  lastSeenAt?: string;
  startHash: string;
  /** Someone confirmed it; it waits for the machine to take its key. */
  confirmedAt?: string;
  /** The machine is connected to the server now (what its Remove says); a
   *  server from before leaves it out. */
  online?: boolean;
}

/** A copy of a running machine tried to start. */
export interface MachineKeyEventView {
  eventId: string;
  deviceId: string;
  machineName: string;
  kind: "copy-while-running";
  at: string;
  address: string;
  online?: boolean;
}

/** The owner removed a machine from a phone: the server releases its key no
 *  more, and her computer finishes the removal when it is next on. */
export interface MachineRemovalView {
  deviceId: string;
  requestedAt: string;
}

export interface MachineStartsResponse {
  ok: true;
  requests: MachineStartRequestView[];
  events: MachineKeyEventView[];
  /** A server from before the phone could remove a machine leaves it out. */
  removals?: MachineRemovalView[];
}

/** What this computer shows of them, each with the machine it knows by that
 *  device and whether that machine is connected now (what its Remove says). */
export interface MachineStartsView {
  requests: Array<MachineStartRequestView & MachineStartsLocal>;
  events: Array<MachineKeyEventView & MachineStartsLocal>;
}

/** The start of one machine that waits for confirmation, if one does. */
export const machineStartWaiting = (view: MachineStartsView, machineId: string): MachineStartsView["requests"][number] | undefined =>
  view.requests.find((request) => !request.confirmedAt && request.machineId === machineId);

export interface MachineStartsLocal {
  machineId?: string;
  online?: boolean;
}

/** POST /v1/machine-starts/confirm: the owner's explicit yes to one start. */
export interface MachineStartConfirmRequest {
  requestId: string;
  startHash: string;
}

/** POST /v1/machine-starts/dismiss: the owner read a copy's event (Got it). */
export interface MachineKeyEventDismissRequest {
  eventId: string;
}

/** POST /v1/machine-starts/remove: the owner removes a machine where she
 *  answers its start or a copy's event; from a phone her computer is not
 *  needed for its key to be released no more. */
export interface MachineRemoveRequest {
  deviceId: string;
}

/** A live word to the owner's devices: read the starts again. */
export interface HubLiveMachineStarts {
  type: "machine-starts";
}

export const MACHINE_UNLOCK_NONCE_PATH = "/v1/machine/unlock/nonce";
export const MACHINE_UNLOCK_PATH = "/v1/machine/unlock";
export const MACHINE_DISK_KEY_PATH = "/v1/machine/disk-key";
export const MACHINE_DISK_KEY_CONFIRM_PATH = "/v1/machine/disk-key/confirm";
export const MACHINE_DISK_KEY_MOVE_PATH = "/v1/machine/disk-key/move";
export const MACHINE_STARTS_PATH = "/v1/machine-starts";
export const MACHINE_STARTS_CONFIRM_PATH = "/v1/machine-starts/confirm";
export const MACHINE_STARTS_DISMISS_PATH = "/v1/machine-starts/dismiss";
export const MACHINE_STARTS_REMOVE_PATH = "/v1/machine-starts/remove";

/** How often a waiting machine asks. */
export const MACHINE_UNLOCK_POLL_MS = 5_000;
/** How long the owner's yes holds for the start it was given to. */
export const MACHINE_START_CONFIRMATION_MS = 15 * 60_000;
/** A start nobody polled for this long is no longer shown. */
export const MACHINE_START_SHOWN_MS = 2 * 60_000;
/** How long a copy's event is kept and shown. */
export const MACHINE_KEY_EVENT_KEPT_MS = 7 * 24 * 60 * 60_000;

const HEX32 = /^[0-9a-f]{64}$/;

export function isHex32(value: unknown): value is string {
  return typeof value === "string" && HEX32.test(value);
}

export function isMachineDiskKeyRecord(value: unknown): value is MachineDiskKeyRecord {
  const record = value as Partial<MachineDiskKeyRecord> | undefined;
  return Boolean(record) && Number.isSafeInteger(record!.generation) && record!.generation! >= 1 &&
    isHex32(record!.confirmKey) && isHex32(record!.wrappedKey);
}

/** Only the fields the protocol names. */
export function canonicalMachineDiskKeyRecord(record: MachineDiskKeyRecord): MachineDiskKeyRecord {
  return { generation: record.generation, confirmKey: record.confirmKey, wrappedKey: record.wrappedKey };
}

/** What a record's hash is taken over: lines a shell prints with printf. */
export function machineDiskKeyRecordText(deviceId: string, record: MachineDiskKeyRecord): string {
  return `accordagents-disk-key-v1\n${deviceId}\n${record.generation}\n${record.confirmKey}\n${record.wrappedKey}\n`;
}

/** What one poll's HMAC is taken over. */
export function machineUnlockText(deviceId: string, generation: number, nonce: string, startHash: string): string {
  return `accordagents-disk-unlock-v1\n${deviceId}\n${generation}\n${nonce}\n${startHash}\n`;
}

/** What the machine's yes to a new record is taken over. */
export function machineDiskKeyConfirmText(deviceId: string, generation: number, recordHash: string): string {
  return `accordagents-disk-rotate-v1\n${deviceId}\n${generation}\n${recordHash}\n`;
}

/** HKDF info for C and W of a generation. */
export function machineDiskConfirmInfo(generation: number): string {
  return `accordagents-disk-confirm-v1:${generation}`;
}

export function machineDiskWrapInfo(generation: number): string {
  return `accordagents-disk-wrap-v1:${generation}`;
}
