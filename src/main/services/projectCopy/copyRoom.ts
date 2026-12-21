import path from "node:path";
import type { MachineCopyRoom } from "../../../shared/machineSharing";
import type { MachineMaintenanceOperation } from "../../../shared/machineMaintenance";
import { isMirrorEntrySkipped } from "../projectMirror";
import { collectEntries } from "./entries";

/** Room a machine keeps free beside a copy it receives (src/machine/projectCopy.ts). */
const MACHINE_RESERVE_BYTES = 512 * 1024 * 1024;
const NO_INDEX = { tracked: new Set<string>(), executables: new Set<string>() };

/** What a copy of the project carries to a machine: its files as its
 *  snapshot counts them (snapshot.ts), with each one's archive header. */
export async function projectCopyBytes(localPath: string, signal?: AbortSignal): Promise<number> {
  const { entries, totalBytes } = await collectEntries(path.resolve(localPath), isMirrorEntrySkipped, NO_INDEX, signal);
  return totalBytes + entries.length * 1024;
}

/** The room a machine needs for these copies, made one after another: each
 *  lands as an archive beside its unpacked copy, then the archive goes. */
export function machineRoomNeeded(sizes: readonly number[]): number {
  return sizes.length ? sizes.reduce((sum, bytes) => sum + bytes, 0) + Math.max(...sizes) + MACHINE_RESERVE_BYTES : 0;
}

/** The free space on a machine's disk, as its program measures it. */
export async function machineFreeBytes(operate: ((operation: MachineMaintenanceOperation) => Promise<unknown>) | undefined): Promise<number | undefined> {
  const answer = await operate?.({ op: "disk", request: { mode: "list", arg: "@mirrors" } }) as { space?: { availableBytes?: unknown } } | undefined;
  const free = answer?.space?.availableBytes;
  return typeof free === "number" && Number.isFinite(free) ? free : undefined;
}

/**
 * Whether the projects chosen for a machine fit on it together (the User,
 * 2026-12-20): what each carries, what they need there at most (one the
 * machine has a copy of already is kept, so it needs none), and what the
 * machine has free, which is unknown when it cannot say.
 */
export async function machineCopyRoom(projects: readonly string[], free: () => Promise<number | undefined>,
  copied: () => Promise<Record<string, string>> = async () => ({})): Promise<MachineCopyRoom> {
  const [sizes, availableBytes, there] = await Promise.all([
    Promise.all(projects.map((project) => projectCopyBytes(project).catch(() => 0))),
    free().catch(() => undefined),
    copied().catch(() => ({}) as Record<string, string>)
  ]);
  const needed = sizes.filter((_size, index) => !there[projects[index]!]);
  return { sizes: Object.fromEntries(projects.map((project, index) => [project, sizes[index]!])), neededBytes: machineRoomNeeded(needed), availableBytes };
}

/** "6.6 GB": decimal, as Finder and the choice dialog say sizes. */
export function roomText(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}
