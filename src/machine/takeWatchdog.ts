import { copyFile, mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { MACHINE_ENVS_UNIT, MACHINE_LOADER_PATH, machineEnvsUnits } from "../main/services/machineBootstrap";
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
  /** An AWS instance: it also takes another computer's environment from
   *  its tags from now on, as a new AWS machine does (the User, 2026-12-18). */
  awsEnvironments?: boolean;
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
  if (args.awsEnvironments) await installEnvironmentsFromTags(args.user, path.join(layout.currentLink, "accordagents-loader-aws.cjs"));
  await run("systemctl", ["daemon-reload"]);
  await run("systemctl", ["enable", "--now", `${MACHINE_WATCHDOG_UNIT}.timer`]);
  if (args.awsEnvironments) await run("systemctl", ["enable", "--now", `${MACHINE_ENVS_UNIT}.timer`]);
  await finishSetupCommand({ ok: true });
}

/** The loader this release came with, where a new AWS machine keeps it, and
 *  the unit that runs it every minute for the environments the instance's
 *  tags ask for (machineBootstrap.ts). The instance reads its tags only once
 *  its computer lets it (sshCleanup.ts): until then it finds none. */
async function installEnvironmentsFromTags(user: string, loader: string): Promise<void> {
  await mkdir(path.dirname(MACHINE_LOADER_PATH), { recursive: true, mode: 0o755 });
  await copyFile(loader, `${MACHINE_LOADER_PATH}.new`);
  await run("chmod", ["644", `${MACHINE_LOADER_PATH}.new`]);
  await rename(`${MACHINE_LOADER_PATH}.new`, MACHINE_LOADER_PATH);
  const units = machineEnvsUnits(user);
  await writeFile(`/etc/systemd/system/${MACHINE_ENVS_UNIT}.service`, units.service, { mode: 0o644 });
  await writeFile(`/etc/systemd/system/${MACHINE_ENVS_UNIT}.timer`, units.timer, { mode: 0o644 });
}
