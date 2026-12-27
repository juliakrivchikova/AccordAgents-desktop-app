import type { HostedCapacity, HostedSizeLimits, HostedVm, HostedVmState } from "../../../shared/types";
import { HOSTED_IMAGE, isHostedVmId } from "./hostLayout";

/**
 * The machines on this Mac as the machines' command reports them
 * (hostScripts.ts, `status`): Lima's list, the space each disk takes, what
 * the admin called each one, and the lines each machine wrote on its
 * console. A machine's lines are its own words: read strictly, cut short,
 * never trusted for more than its state.
 */

const GIB = 1024 ** 3;

/** What `--join` says while its owner's computer has not accepted it yet
 *  (src/machine/join.ts). */
export const MACHINE_WAITING_OWNER_LINE = "Waiting for its owner's computer to accept this machine.";

/** What the admin's app keeps with a machine (in its folder, through the command). */
export interface HostedVmMeta {
  name: string;
  hubUrl: string;
  system: string;
  createdAt: string;
}

interface Collected {
  lima?: { status?: string; cpus?: number; memory?: number; disk?: number };
  usedKiB?: number;
  alive?: boolean;
  meta?: HostedVmMeta;
  lines: string[];
}

export function parseHostedStatus(output: string): HostedVm[] {
  const byId = new Map<string, Collected>();
  const of = (id: string): Collected => {
    let found = byId.get(id);
    if (!found) byId.set(id, found = { lines: [] });
    return found;
  };
  for (const raw of output.split("\n")) {
    const line = raw.trimEnd();
    if (line.startsWith("{")) {
      try {
        const parsed = JSON.parse(line) as { name?: unknown; status?: unknown; cpus?: unknown; memory?: unknown; disk?: unknown };
        if (isHostedVmId(parsed.name)) {
          of(parsed.name).lima = {
            status: typeof parsed.status === "string" ? parsed.status : undefined,
            cpus: number(parsed.cpus), memory: number(parsed.memory), disk: number(parsed.disk)
          };
        }
      } catch { /* not Lima's */ }
      continue;
    }
    const match = /^(used|alive|meta|line) (aa-[a-z0-9]{10})(?: (.*))?$/.exec(line);
    if (!match) continue;
    const [, kind, id, rest = ""] = match;
    const vm = of(id!);
    if (kind === "used") vm.usedKiB = Number.parseInt(rest, 10) || 0;
    else if (kind === "alive") vm.alive = true;
    else if (kind === "meta") vm.meta = readMeta(rest);
    else vm.lines.push(rest);
  }
  return [...byId.entries()]
    .filter(([, vm]) => vm.lima || vm.meta)
    .map(([id, vm]) => toVm(id, vm))
    .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id));
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function readMeta(base64: string): HostedVmMeta | undefined {
  try {
    const parsed = JSON.parse(Buffer.from(base64, "base64").toString("utf8")) as Partial<HostedVmMeta>;
    const text = (value: unknown, max: number): string => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : "";
    return {
      name: text(parsed.name, 60), hubUrl: text(parsed.hubUrl, 300),
      system: text(parsed.system, 60) || HOSTED_IMAGE.system, createdAt: text(parsed.createdAt, 40)
    };
  } catch {
    return undefined;
  }
}

/** A machine's line: "accordagents-<kind> <text>", its text shown as words only. */
function said(line: string): { kind: string; text: string } | undefined {
  const match = /^accordagents-(state|step|say|usage) ?(.*)$/.exec(line);
  if (!match) return undefined;
  return { kind: match[1]!, text: match[2]!.replace(/[^\p{L}\p{N}\p{P}\p{Zs}+=<>$^`|~]/gu, "").trim().slice(0, 300) };
}

/** Where the machine's own lines leave it since it last started. */
export function guestProgress(lines: string[]): { state?: string; detail?: string; step?: string; memoryUsedBytes?: number; diskUsedBytes?: number } {
  const result: ReturnType<typeof guestProgress> = {};
  for (const line of lines) {
    const entry = said(line);
    if (!entry) continue;
    if (entry.kind === "state") {
      const [state = "", ...words] = entry.text.split(" ");
      result.state = state;
      result.detail = words.join(" ") || undefined;
    } else if (entry.kind === "step") {
      result.step = entry.text.split(" ")[0];
      result.state = undefined;
    } else if (entry.kind === "say") {
      result.detail = entry.text || result.detail;
    } else {
      const memory = /memory=(\d{1,15})/.exec(entry.text)?.[1];
      const disk = /disk=(\d{1,16})/.exec(entry.text)?.[1];
      if (memory) result.memoryUsedBytes = Number(memory);
      if (disk) result.diskUsedBytes = Number(disk);
    }
  }
  return result;
}

/** What its disk's unlock program says while it boots
 *  (machineDiskScripts.ts, disk-unlock), as the machine's state. */
const DISK_STATES = {
  "waiting-start": "waiting-start",
  "waiting-server": "waiting-server",
  removed: "removed",
  "old-copy": "old-copy",
  running: "copy-running",
  unlocked: "starting"
} as const satisfies Record<string, HostedVmState>;

function toVm(id: string, vm: Collected): HostedVm {
  const progress = guestProgress(vm.lines);
  const running = vm.alive || vm.lima?.status === "Running";
  let state: HostedVmState;
  let detail = progress.detail;
  if (!vm.lima) {
    state = "creating";
  } else if (!running) {
    state = vm.lima.status === "Broken" ? "failed" : "stopped";
    detail = vm.lima.status === "Broken" ? "Lima cannot start this machine." : undefined;
  } else if (progress.state === "ready") {
    state = "running";
  } else if (progress.state === "waiting-link") {
    state = "waiting-link";
  } else if (progress.state === "refused") {
    state = "failed";
    detail = "Its owner's server did not accept it.";
  } else if (progress.detail === MACHINE_WAITING_OWNER_LINE) {
    state = "waiting-owner";
  } else if (progress.state && Object.hasOwn(DISK_STATES, progress.state)) {
    state = DISK_STATES[progress.state as keyof typeof DISK_STATES];
    detail = undefined;
  } else if (progress.state === "disk-failed") {
    state = "disk-failed";
  } else if (progress.state === "failed") {
    state = "setting-up";
  } else if (progress.step === "unlock") {
    // Every start of an encrypted machine opens its disk first: it starts, it is not set up again.
    state = "starting";
  } else if (progress.step) {
    state = "setting-up";
  } else {
    state = "starting";
  }
  return {
    id,
    name: vm.meta?.name || id,
    system: vm.meta?.system || HOSTED_IMAGE.system,
    memoryBytes: vm.lima?.memory ?? 0,
    cpus: vm.lima?.cpus ?? 0,
    diskBytes: vm.lima?.disk ?? 0,
    ...(vm.usedKiB !== undefined ? { diskUsedBytes: vm.usedKiB * 1024 } : {}),
    ...(progress.memoryUsedBytes !== undefined ? { memoryUsedBytes: progress.memoryUsedBytes } : {}),
    state,
    ...(detail ? { detail } : {}),
    ...(vm.meta?.createdAt ? { createdAt: vm.meta.createdAt } : {})
  };
}

/**
 * How this Mac is shared. Memory: what macOS keeps (a sixteenth of it, at
 * least 8 GB) is never given; the rest is free unless a machine has it.
 * Disk: a machine's disk only takes on this Mac what it holds, but may grow
 * to its size; a tenth of the disk (at least 64 GB) stays free for macOS.
 */
export function hostedCapacity(input: {
  memoryBytes: number; cores: number; diskBytes: number; diskFreeBytes: number; vms: HostedVm[];
}): HostedCapacity {
  const keptMemoryBytes = Math.max(8 * GIB, Math.round(input.memoryBytes / 16));
  const given = input.vms.reduce((sum, vm) => sum + vm.diskBytes, 0);
  const room = input.diskFreeBytes - diskGrowth(input.vms) - diskReserve(input.diskBytes);
  const freeDiskBytes = Math.max(0, room);
  return {
    memoryBytes: input.memoryBytes,
    keptMemoryBytes,
    diskBytes: input.diskBytes,
    keptDiskBytes: Math.max(0, input.diskBytes - given - freeDiskBytes),
    freeDiskBytes,
    ...(room < 0 ? { missingDiskBytes: -room } : {}),
    cores: input.cores
  };
}

/** A tenth of the disk, at least 64 GB, always stays free for macOS. */
function diskReserve(diskBytes: number): number {
  return Math.max(64 * GIB, Math.round(diskBytes / 10));
}

/** What the machines' disks may still grow by: each takes on this Mac only what it holds. */
function diskGrowth(vms: HostedVm[]): number {
  return vms.reduce((sum, vm) => sum + Math.max(0, vm.diskBytes - (vm.diskUsedBytes ?? 0)), 0);
}

export const HOSTED_MIN_MEMORY_GIB = 2;
/** The encrypted disk takes its system twice while it is made (Accord 2, §5). */
export const HOSTED_MIN_DISK_GIB = 20;

/** What a new machine (no `vm`) or one being resized may be given. */
export function hostedSizeLimits(capacity: HostedCapacity, vms: HostedVm[], vm?: HostedVm): HostedSizeLimits {
  const others = vms.filter((item) => item.id !== vm?.id);
  const memoryForMachines = capacity.memoryBytes - capacity.keptMemoryBytes - others.reduce((sum, item) => sum + item.memoryBytes, 0);
  const maxMemoryGiB = Math.max(0, Math.floor(memoryForMachines / GIB));
  const current = vm ? Math.ceil(vm.diskBytes / GIB) : 0;
  const used = vm?.memoryUsedBytes ? Math.ceil(vm.memoryUsedBytes / GIB) : 0;
  return {
    minMemoryGiB: Math.max(HOSTED_MIN_MEMORY_GIB, used),
    maxMemoryGiB,
    minCpus: 1,
    maxCpus: capacity.cores,
    // The disk only grows (the User, 2026-12-17).
    minDiskGiB: vm ? current : HOSTED_MIN_DISK_GIB,
    maxDiskGiB: current + Math.floor(capacity.freeDiskBytes / GIB),
    reserveDiskGiB: Math.round(diskReserve(capacity.diskBytes) / GIB),
    heldDiskGiB: Math.round(diskGrowth(others) / GIB),
    // From what is really free, not the clamped figure: 50 GB short of the
    // reserve needs those 50 GB freed too.
    freeMoreDiskGiB: vm ? 0 : Math.max(0, Math.ceil((HOSTED_MIN_DISK_GIB * GIB + (capacity.missingDiskBytes ?? 0) - capacity.freeDiskBytes) / GIB))
  };
}
