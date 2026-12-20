import { createHash } from "node:crypto";
import type { MachineMaintenanceOp, MachineMaintenanceOperation, MachineOperationProgress } from "../../../shared/machineMaintenance";
import type { MachineMirrorBootstrapResult, MachineMirrorInspection } from "../../../shared/machineInstall";
import { COPY_PIECE_BYTES, type MachineProjectCopy } from "../../../shared/machineProjectCopy";
import { existingMirrorResult, MIRROR_CREATED_MESSAGE } from "./existingCopy";
import { remoteMirrorSlug } from "../projectMirror";
import { ProjectCopySender, type CopyLink } from "./sender";
import { removeProjectSnapshot, writeProjectSnapshot } from "./snapshot";

/** The link's operations, as a copy uses them (machineLink/machineOperations.ts). */
export interface ProjectCopyLink extends CopyLink {
  supports(machineId: string, op: MachineMaintenanceOp): boolean;
  operate(machineId: string, operation: MachineMaintenanceOperation, call?: {
    onProgress?: (progress: MachineOperationProgress) => void; signal?: AbortSignal; silenceMs?: number;
  }): Promise<unknown>;
}

export interface ProjectCopyOptions {
  link: ProjectCopyLink;
  /** Where this computer keeps a snapshot while it is sent. */
  snapshots: string;
  /** Waits until the machine is connected again, or gives up (false). */
  waitForConnected?(machineId: string, timeoutMs: number): Promise<boolean>;
  retryDelayMs?: number;
}

/** A copy cut off (the machine restarted, the link dropped) is asked again
 *  this many times, each going on from what the machine has. */
const ATTEMPTS = 6;
/** Unpacking a large project says nothing for a while. */
const SILENCE_MS = 15 * 60_000;

/**
 * The first copy of a project to a machine through its owner's server
 * (agreement «единый механизм…», 2.5): the machine says whether it has the
 * project; if not, this computer writes one snapshot of it and sends it, and
 * the machine publishes it where there is no copy. An existing copy is never
 * touched.
 */
export async function copyProjectThroughServer(options: ProjectCopyOptions, machineId: string, localPath: string,
  signal?: AbortSignal, progress?: (message: string) => void): Promise<MachineMirrorBootstrapResult> {
  const { link } = options;
  const slug = remoteMirrorSlug(localPath);
  progress?.("Checking the cloud copy of your project…");
  const existing = existingMirrorResult(await attempt(options, machineId, signal,
    () => link.operate(machineId, { op: "project.inspect", slug }, { signal }) as Promise<MachineMirrorInspection>));
  if (existing) return existing;
  const snapshot = await writeProjectSnapshot(localPath, options.snapshots, signal, (percent) => {
    progress?.(`Reading your project · ${percent}%`);
  });
  const copy: MachineProjectCopy = {
    copyId: copyIdOf(slug, snapshot.sha256), slug, bytes: snapshot.bytes, sha256: snapshot.sha256, pieceBytes: COPY_PIECE_BYTES,
    ...(snapshot.lineEndsFromGit ? { lineEndsFromGit: true } : {})
  };
  let shown = -1;
  const sender = new ProjectCopySender(link, machineId, copy, snapshot.file, {
    onAcked: (received) => {
      const percent = Math.min(99, Math.floor(received / copy.bytes * 100));
      if (percent !== shown && !signal?.aborted) { shown = percent; progress?.(`Copying your project to the cloud · ${percent}%`); }
    }
  });
  // The copy ends when its sending fails (the snapshot here changed or could
  // not be read): the machine would only wait for pieces that never come.
  const stop = new AbortController();
  const stopWith = (reason: unknown): void => { if (!stop.signal.aborted) stop.abort(reason); };
  const onAbort = (): void => stopWith(signal?.reason);
  if (signal?.aborted) onAbort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const sending = sender.run().catch((error: unknown) => stopWith(error instanceof Error ? error : new Error(String(error))));
  try {
    progress?.("Copying your project to the cloud for the first time…");
    const result = await attempt(options, machineId, stop.signal, () => link.operate(machineId, { op: "project.copy", copy }, {
      signal: stop.signal, silenceMs: SILENCE_MS,
      onProgress: (step) => {
        if (step.phase !== "Receiving the project" && step.phase !== "Waiting for another change on this machine to finish") {
          progress?.(step.message ?? `${step.phase}…`);
        }
      }
    }) as Promise<{ inspection: MachineMirrorInspection; copied: boolean }>);
    if (!result.copied) return existingMirrorResult(result.inspection) ?? { inspection: result.inspection, action: "refused", message: "The machine's copy of this project could not be read; it was left untouched." };
    return { inspection: result.inspection, action: "created", message: MIRROR_CREATED_MESSAGE };
  } catch (error) {
    // Stopped by the failed sending: its reason, not "Stopped.".
    if (stop.signal.aborted && !signal?.aborted && stop.signal.reason instanceof Error) throw stop.signal.reason;
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    sender.stop();
    await sending;
    await removeProjectSnapshot(snapshot.file);
  }
}

/** A copy is named by what it carries: the same project, unchanged, asked
 *  again after this app restarted goes on from what the machine has. */
export function copyIdOf(slug: string, sha256: string): string {
  return createHash("sha256").update(`${slug}\n${sha256}`).digest("hex").slice(0, 32);
}

/** Runs `work`, and again after the link dropped or the machine's program
 *  restarted, while the machine comes back. */
async function attempt<T>(options: ProjectCopyOptions, machineId: string, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await work();
    } catch (error) {
      signal?.throwIfAborted();
      const message = error instanceof Error ? error.message : String(error);
      if (tries >= ATTEMPTS || !cutOff(message)) throw error;
      const back = await options.waitForConnected?.(machineId, 5 * 60_000) ?? true;
      if (!back) throw error;
      await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? 3_000));
    }
  }
}

/** The copy was cut off rather than refused: the link, the machine's program
 *  restarting, or the machine silent for a while. */
function cutOff(message: string): boolean {
  return /not connected|restarted|has not said anything|Its computer stopped sending|interrupted|was stopped by a restart/i.test(message);
}
