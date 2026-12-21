import type { AwsSetupStep } from "./awsWorker";

/**
 * Virtual machines on this Mac (Settings → Machines → Hosted, mockups A1–A7):
 * Lima runs them under a hidden service account, each connects to the server
 * of the link it was created with, and this Mac only creates, sizes and
 * deletes them (the User, 2026-12-17).
 */

/** Preparing this Mac once (mockup A2). */
export type HostedPrepareStepId = "check" | "virtualization" | "service" | "network";

export interface HostedPrepareStep extends Omit<AwsSetupStep, "id"> {
  id: HostedPrepareStepId;
}

export interface HostedPrepareSnapshot {
  operationId: string;
  phase: "running" | "done" | "error";
  message: string;
  steps: HostedPrepareStep[];
}

/** What is in place on this Mac for its machines. */
export interface HostedHostStatus {
  /** Everything the machines need is in place. */
  prepared: boolean;
  /** Prepared for another account of this Mac: this one cannot manage its machines. */
  otherAccount?: boolean;
  /** What the preparation would add or fix; empty once prepared. */
  missing: string[];
  /** The command and Lima are there, an older command included: the
   *  machines can be read and changed while this Mac waits to be prepared again. */
  installed: boolean;
}

/** Where a machine on this Mac stands. "setting-up" covers creation up to
 *  its server accepting it; the guest's own lines say which step. */
export type HostedVmState =
  | "creating"
  | "setting-up"
  | "waiting-link"
  | "waiting-owner"
  | "running"
  | "starting"
  | "stopped"
  | "failed"
  // Its encrypted disk, as its unlock program says while it boots
  // (agreement on disk encryption, §12):
  /** Its owner has not confirmed this start yet. */
  | "waiting-start"
  /** Its owner's server cannot be reached or did not prove itself. */
  | "waiting-server"
  /** Its owner removed it: the server no longer releases its key. */
  | "removed"
  /** The disk is older than its server's record of its key. */
  | "old-copy"
  /** Another copy of this machine is connected to its owner's server. */
  | "copy-running"
  /** Its encrypted disk could not be made: it is deleted and made again. */
  | "disk-failed";

export interface HostedVm {
  /** Lima's name for it. */
  id: string;
  /** What the admin called it ("Build VM"). */
  name: string;
  system: string;
  memoryBytes: number;
  cpus: number;
  diskBytes: number;
  /** Space its disk takes on this Mac. */
  diskUsedBytes?: number;
  /** Memory the machine itself says it uses, when it said so. */
  memoryUsedBytes?: number;
  state: HostedVmState;
  /** What the machine said last, for a step or a failure. */
  detail?: string;
  createdAt?: string;
}

/** How this Mac's memory and disk are shared (This machine, mockup A5). */
export interface HostedCapacity {
  memoryBytes: number;
  /** Memory left to macOS, never given to machines. */
  keptMemoryBytes: number;
  diskBytes: number;
  /** Disk left to macOS and this Mac's own files. */
  keptDiskBytes: number;
  /** Disk a new machine may still be given. */
  freeDiskBytes: number;
  /** How far the disk is below what stays free, when it is: none can be given. */
  missingDiskBytes?: number;
  cores: number;
}

export interface HostedMachinesView {
  host: HostedHostStatus;
  vms: HostedVm[];
  capacity: HostedCapacity;
  /** Lima could not be asked: the machines are not listed. */
  error?: string;
}

/** A Server link checked before a machine is created with it (A3). */
export type HostedLinkCheck =
  | { ok: true; expiresAt: string; hubUrl: string }
  | { ok: false; error: string };

export interface CreateHostedVmRequest {
  link: string;
  name: string;
  memoryGiB: number;
  cpus: number;
  diskGiB: number;
}

/** Creating one machine (mockups A4, E1, E2): its disk is encrypted, and its
 *  first start from it waits for its owner, as every start does. */
export type HostedCreateStepId = "create" | "system" | "encrypt" | "program" | "confirm" | "connect";

export interface HostedCreateStep extends Omit<AwsSetupStep, "id"> {
  id: HostedCreateStepId;
}

export interface HostedCreateSnapshot {
  operationId: string;
  vmId: string;
  name: string;
  memoryGiB: number;
  cpus: number;
  diskGiB: number;
  phase: "running" | "done" | "error";
  message: string;
  steps: HostedCreateStep[];
}

export interface ResizeHostedVmRequest {
  vmId: string;
  memoryGiB: number;
  cpus: number;
  diskGiB: number;
}

/** What a machine on this Mac may be given now (A3, A7): the least is what
 *  it uses, its disk only grows; the most is what this Mac has free. */
export interface HostedSizeLimits {
  minMemoryGiB: number;
  maxMemoryGiB: number;
  minCpus: number;
  maxCpus: number;
  minDiskGiB: number;
  maxDiskGiB: number;
  /** Why the disk may not be larger: what always stays free for macOS, and what the other machines' disks may still grow by. */
  reserveDiskGiB: number;
  heldDiskGiB: number;
  /** What to free on this Mac before the smallest new machine fits (0 when it does). */
  freeMoreDiskGiB: number;
}
