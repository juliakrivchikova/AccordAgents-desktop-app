import type { DeviceEventBlobReference } from "./deviceEventBlobs";
import type { MachineRuntimeOffer } from "./machineJoin";

/**
 * A machine's program updates itself, with a rollback (agreement «единый
 * механизм обслуживания машин через сервер», 2.6–2.7). Its owner's document
 * names the release; the machine stages it beside the one it runs, and once
 * it is idle asks its watchdog (machineWatchdog.ts, root, outside the
 * releases) to switch. The new release runs on trial: it takes no turns and
 * runs no scheduled tasks until it is confirmed; one that does not confirm in
 * time is swapped back with the state copied before the switch.
 *
 * The files below live in `<install root>/program/`, beside `releases/` and
 * `current`, and are what the program and the watchdog say to each other.
 */
export const MACHINE_PROGRAM_DIR = "program";
/** Program → watchdog: switch to this staged release at the next start. */
export const MACHINE_PROGRAM_UPDATE_FILE = "update.json";
/** Watchdog → program: the release that runs now is on trial. */
export const MACHINE_PROGRAM_TRIAL_FILE = "trial.json";
/** Watchdog → program: the last release that was swapped back, and why. */
export const MACHINE_PROGRAM_ROLLED_BACK_FILE = "rolled-back.json";
/** Watchdog → program: a switch that could not be made (no room for the copy
 *  of the state, a release that is not whole). */
export const MACHINE_PROGRAM_SWITCH_FAILED_FILE = "switch-failed.json";
/** Program → watchdog: the server it is on, for the watchdog's /health. */
export const MACHINE_PROGRAM_SERVER_FILE = "server";
/** Loader → program: this environment's service has a watchdog (its name). */
export const MACHINE_PROGRAM_WATCHED_FILE = "watched";
/** Watchdog: starts since the program last said it was up. */
export const MACHINE_PROGRAM_STARTS_FILE = "starts";
/** The archives of the confirmed release (and of one being staged), by sha256. */
export const MACHINE_PROGRAM_ARCHIVES_DIR = "archives";
/** sha256sum lists of each release's files, for the watchdog to check them
 *  without Node. */
export const MACHINE_PROGRAM_SUMS_DIR = "sums";

/** A release on trial is swapped back when it has not confirmed by then
 *  (with its server answering), or has failed to start this many times. */
export const MACHINE_PROGRAM_TRIAL_MS = 10 * 60_000;
export const MACHINE_PROGRAM_TRIAL_STARTS = 3;
/** How long a release on trial runs, in on its server, before it confirms. */
export const MACHINE_PROGRAM_CONFIRM_AFTER_MS = 2 * 60_000;

/** A release as the program and its watchdog name it. */
export interface MachineProgramRelease {
  /** Its folder in `releases/` (releaseName). */
  release: string;
  version: string;
  digest: string;
  /** The archive it came from, when known (the server keeps it for the
   *  machine while its document names it). */
  archive?: DeviceEventBlobReference;
}

/** What `install-state.json` says: the release confirmed last. */
export interface MachineProgramInstallState {
  version: string;
  digest: string;
  release: string;
  installedAt: string;
  confirmedAt?: string;
  archive?: DeviceEventBlobReference;
}

export interface MachineProgramUpdateRequest extends MachineProgramRelease {
  requestedAt: string;
}

export interface MachineProgramTrial extends MachineProgramRelease {
  previous: MachineProgramRelease;
  /** Seconds since the epoch, as the watchdog writes them. */
  startedAt: number;
  starts: number;
}

export interface MachineProgramRollback extends MachineProgramRelease {
  reason: string;
  /** The end of the service's log when it was swapped back. */
  log?: string;
  at: number;
}

export interface MachineProgramSwitchFailure extends MachineProgramRelease {
  reason: string;
  at: number;
}

/** What the machine's report says about its program (MachineReport.program). */
export interface MachineProgramReport {
  /** The release that runs. */
  running: { version: string; digest: string };
  /** On trial since then (ISO): it takes no turns until it confirms. */
  trialSince?: string;
  /** The release confirmed last, with its archive: the server keeps it while
   *  the machine is in the roster, for the watchdog to install it again. */
  confirmed?: MachineProgramRelease;
  /** The release its owner's document names, when it is not running yet, and
   *  what it waits for. */
  pending?: {
    version: string; digest: string; state: "downloading" | "installing" | "ready" | "waiting"; reason?: string;
    /** What a waiting release waits for, when its page says it in its own words. */
    waitsFor?: "server" | "space";
  };
  /** The last release that was swapped back; it is not installed again by
   *  itself ("Try again" is the operation program.retry). */
  rolledBack?: { version: string; digest: string; reason: string; log?: string; at: string };
  /** A switch or a staging that failed (no room, a release not whole). */
  failed?: { version: string; digest: string; reason: string; at: string };
}

export function isMachineRuntimeOffer(value: unknown): value is MachineRuntimeOffer {
  if (!value || typeof value !== "object") return false;
  const offer = value as Partial<MachineRuntimeOffer>;
  const archive = offer.archive as Partial<DeviceEventBlobReference> | undefined;
  return typeof offer.version === "string" && /^[0-9A-Za-z.+-]{1,64}$/.test(offer.version)
    && typeof offer.digest === "string" && /^[0-9a-f]{64}$/.test(offer.digest)
    && Boolean(archive) && archive!.type === "device.event.blob"
    && typeof archive!.blobHash === "string" && /^sha256:[0-9a-f]{64}$/.test(archive!.blobHash)
    && Number.isSafeInteger(archive!.byteLength) && archive!.byteLength! > 0
    && Number.isSafeInteger(archive!.fragments) && archive!.fragments! > 0;
}
