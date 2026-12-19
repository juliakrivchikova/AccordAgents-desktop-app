import { machineInstallLayout } from "../main/services/machineInstallScripts";
import { machineRootHelperScript } from "../main/services/machineRootHelper";
import { MACHINE_WATCHDOG_UNIT, machineWatchdogScript, machineWatchdogUnits } from "../main/services/machineWatchdog";
import { finishSetupCommand } from "./join";
import { run } from "./loaderSteps";
import { installRootHelper, installWatchdog } from "./watchdogSetup";

/** Where the environment that takes the watchdog lives. */
export interface TakeWatchdogArgs {
  user: string;
  serviceName: string;
  installRoot: string;
  userDataDir: string;
}

/**
 * `--take-watchdog`, run as root once over SSH by the one-time move of a
 * machine its computer set up over SSH (agreement «единый механизм
 * обслуживания машин через сервер», 2.9): this program's root helper and
 * watchdog, installed as a new machine's loader installs them, so from its
 * next start the program updates itself and its watchdog looks after it.
 * Its identity, pairing, data and service stay as they are. The computer
 * runs it after writing the service's watchdog line and before starting the
 * service, so the watchdog meets this environment only with the program
 * that counts its own starts.
 */
export async function takeWatchdog(args: TakeWatchdogArgs): Promise<void> {
  if (process.getuid?.() !== 0) throw new Error("--take-watchdog installs root's files: run it as root (sudo).");
  const layout = machineInstallLayout({
    installRoot: args.installRoot, userDataDir: args.userDataDir, serviceName: args.serviceName, serviceScope: "system"
  });
  await installRootHelper(args.user, machineRootHelperScript());
  await installWatchdog({
    user: args.user, layout, nodePath: process.execPath, encrypted: false, script: machineWatchdogScript(), units: machineWatchdogUnits()
  });
  await run("systemctl", ["daemon-reload"]);
  await run("systemctl", ["enable", "--now", `${MACHINE_WATCHDOG_UNIT}.timer`]);
  await finishSetupCommand({ ok: true });
}
