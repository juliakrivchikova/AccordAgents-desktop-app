import { mkdirSync } from "node:fs";
import { uptime } from "node:os";
import path from "node:path";
import { assertNativeRegistryClosed } from "../main/services/machineIdlePower";
import { MACHINE_HOST_POWER_DIR, MachineHostPowerRegistry } from "../main/services/machineHostPower";
import { NATIVE_PROCESS_REGISTRY_FILE } from "../main/services/nativeProcessRegistry";
import { nativeHostIdentity } from "../main/services/nativeHostIdentity";

/** `--host-reboot` exits with this when an environment on the machine is busy. */
export const HOST_REBOOT_BUSY_EXIT_CODE = 3;

/**
 * `--host-reboot`, run by the watchdog before it restarts the machine (step 4
 * of the repair ladder, agreement «единый механизм…», 2.7): under the lock
 * every environment on the machine admits its work with, it checks that none
 * of them is busy and makes the restart final, as an idle stop is made final
 * (machineHostPower.ts), so no environment starts work into it. The failing
 * environment's own claims count only while work it started still runs.
 * Exit 0: final; HOST_REBOOT_BUSY_EXIT_CODE: busy; anything else: unknown.
 */
export async function commitHostReboot(userDataDir: string): Promise<number> {
  const host = await nativeHostIdentity();
  if (!host) throw new Error("This machine's boot cannot be told.");
  // No folder: nothing ran on this machine since it booted.
  mkdirSync(MACHINE_HOST_POWER_DIR, { recursive: true, mode: 0o777 });
  const registry = new MachineHostPowerRegistry({
    profilePath: userDataDir, bootId: host.boot, uptimeMs: () => uptime() * 1000, kind: "maintenance"
  });
  try {
    await registry.adoptOwnStaleClaims(() => assertNativeRegistryClosed(path.join(userDataDir, NATIVE_PROCESS_REGISTRY_FILE), host));
  } catch (error) {
    console.error(`Work this environment started may still run: ${error instanceof Error ? error.message : String(error)}`);
    return HOST_REBOOT_BUSY_EXIT_CODE;
  }
  const reason = registry.blockingReason();
  if (reason) {
    console.error(reason);
    return HOST_REBOOT_BUSY_EXIT_CODE;
  }
  if (!await registry.beginStop({ minIdleMs: 0, ownIdleSinceUptimeMs: uptime() * 1000 }) || !await registry.commitStop()) {
    console.error("Another environment on this machine started work or is stopping it.");
    return HOST_REBOOT_BUSY_EXIT_CODE;
  }
  console.log(JSON.stringify({ ok: true }));
  return 0;
}
