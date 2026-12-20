import { existsSync, readFileSync } from "node:fs";
import { CommandError, runCommand } from "../main/services/command";
import type { HubClient } from "../main/services/hubClient";
import { HubHttpError } from "../main/services/hubClient";
import { MACHINE_DISK_STATE_DIR } from "../main/services/machineDiskScripts";
import { MACHINE_ROOT_HELPER_PATH } from "../main/services/machineRootHelper";
import { isHex32, isMachineDiskKeyRecord, type MachineDiskKeyRecord } from "../shared/machineDiskKey";

/**
 * An encrypted VM's pass, changed after every unlock and every hour
 * (agreement «шифрование диска виртуальных машин на Mac», §6), so a copy of
 * the disk older than the last change gets no key. Each step goes to the
 * server signed by the machine's own identity, which lives only on the
 * encrypted disk; what needs the pass or the key is done by the root helper,
 * the only one that reads them (/boot's pass, K in /run).
 *
 * The steps, each checked before the next:
 * 1. the helper saves the next pass on /boot and gives its record;
 * 2. the record goes to the server beside the current one;
 * 3. the record the server stored is read back, and the helper checks that
 *    it opens K with the pass on /boot, then gives the machine's yes;
 * 4. the server makes it current and forgets the one before;
 * 5. the helper marks the passes before it as ended (kept 7 days).
 * Cut short anywhere, the next run goes on from what the server holds: until
 * step 4 both generations open the disk, and both passes are on /boot.
 */

export const DISK_PASS_CHANGE_MS = 60 * 60_000;

export type DiskPassHub = Pick<HubClient, "machineDiskKey" | "putMachineDiskKeyNext" | "confirmMachineDiskKey">;

/** Runs one action of the root helper; its output. */
export type DiskPassHelper = (args: string[]) => Promise<string>;

export class DiskPassRefused extends Error {}
/** The helper stopped part-way through writing /boot: it may name either server. */
export class DiskStateUnsure extends Error {}

export function rootHelper(): DiskPassHelper {
  return async (args) => {
    try {
      return (await runCommand("sudo", ["-n", MACHINE_ROOT_HELPER_PATH, ...args], { timeoutMs: 60_000, primeLoginShellEnv: false })).stdout;
    } catch (error) {
      // Exit 4: what the server holds does not open this disk's key.
      if (error instanceof CommandError && error.result.exitCode === 4) throw new DiskPassRefused(error.result.stderr.trim() || error.message);
      if (error instanceof CommandError && error.result.exitCode === 5) throw new DiskStateUnsure(error.result.stderr.trim() || error.message);
      throw error instanceof CommandError ? new Error(error.result.stderr.trim() || error.message) : error;
    }
  };
}

/** Whether the root helper this machine has knows an action: one installed
 *  with an older program lacks the newer ones until it is installed again. */
export function rootHelperKnows(action: string, helperPath = MACHINE_ROOT_HELPER_PATH): boolean {
  try {
    return readFileSync(helperPath, "utf8").includes(`\n  ${action})`);
  } catch {
    return false;
  }
}

/** Whether this machine's disk is one the agreement encrypts. */
export function isEncryptedMachine(): boolean {
  return existsSync(MACHINE_DISK_STATE_DIR);
}

function parseRecord(output: string): MachineDiskKeyRecord {
  const [generation, confirmKey, wrappedKey] = output.trim().split(/\s+/);
  const record = { generation: Number(generation), confirmKey, wrappedKey };
  if (!isMachineDiskKeyRecord(record)) throw new Error("The root helper gave no disk key record.");
  return record;
}

/** One change of pass; "none" for a machine whose server keeps no record. */
export async function changeDiskPass(hub: DiskPassHub, helper: DiskPassHelper): Promise<"changed" | "none"> {
  let state;
  try {
    state = await hub.machineDiskKey();
  } catch (error) {
    if (error instanceof HubHttpError && error.status === 404) return "none";
    throw error;
  }
  // A change whose last step was cut short: the passes before it end now.
  await helper(["disk-pass-done", String(state.current.generation)]);
  let next = state.next;
  let filed = false;
  for (;;) {
    if (!next) {
      const record = parseRecord(await helper(["disk-pass-next", String(state.current.generation)]));
      await hub.putMachineDiskKeyNext(state.current.generation, record);
      filed = true;
      state = await hub.machineDiskKey();
      next = state.next;
      if (!next) throw new Error("The server did not keep the new disk key record.");
    }
    let mac: string;
    try {
      mac = (await helper(["disk-pass-check", String(next.generation), next.confirmKey, next.wrappedKey])).trim();
    } catch (error) {
      // What the server holds does not open the key with this disk's pass:
      // never confirmed; filed again from the pass on /boot, once.
      if (!(error instanceof DiskPassRefused) || filed) throw error;
      next = undefined;
      continue;
    }
    if (!isHex32(mac)) throw new Error("The root helper gave no confirmation.");
    await hub.confirmMachineDiskKey(next.generation, mac);
    await helper(["disk-pass-done", String(next.generation)]);
    return "changed";
  }
}

/** The pass changes of a running machine. */
export interface DiskPassChanges {
  stop(): void;
  /** No change starts until the release it gives; it resolves once none runs
   *  (a move to another server copies a record no change may follow). */
  hold(): Promise<() => void>;
}

/** After the machine starts (its disk was just unlocked), then every hour.
 *  A server out of reach puts the change off. */
export function startDiskPassChanges(options: {
  hub: () => DiskPassHub;
  helper?: DiskPassHelper;
  log: (event: string, data: Record<string, unknown>) => void;
  everyMs?: number;
  /** No change while it says so: a move to another server is not finished,
   *  and /boot may name either server (closing review, 2026-12-20). */
  paused?: () => boolean;
}): DiskPassChanges {
  const helper = options.helper ?? rootHelper();
  let current: Promise<void> | undefined;
  let stopped = false;
  let holds = 0;
  const run = (): void => {
    if (current || stopped || holds || options.paused?.()) return;
    current = changeDiskPass(options.hub(), helper).then(
      (result) => options.log(result === "changed" ? "machine.disk-pass.changed" : "machine.disk-pass.none", {}),
      (error: unknown) => options.log("machine.disk-pass.failed", { message: error instanceof Error ? error.message : String(error) })
    ).finally(() => { current = undefined; });
  };
  run();
  const timer = setInterval(run, options.everyMs ?? DISK_PASS_CHANGE_MS);
  timer.unref?.();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
    hold: async () => {
      holds += 1;
      await current;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds -= 1;
      };
    }
  };
}
