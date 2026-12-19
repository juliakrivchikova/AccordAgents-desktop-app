import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { MACHINE_ROOT_HELPER_PATH, machineRootHelperSudoers } from "../main/services/machineRootHelper";
import type { MachineInstallLayout } from "../main/services/machineInstallScripts";
import { MACHINE_WATCHDOG_CONFIG_DIR, MACHINE_WATCHDOG_PATH, MACHINE_WATCHDOG_UNIT, machineWatchdogConfig } from "../main/services/machineWatchdog";
import { MACHINE_PROGRAM_DIR, MACHINE_PROGRAM_SERVER_FILE, MACHINE_PROGRAM_WATCHED_FILE } from "../shared/machineProgram";
import { run } from "./loaderSteps";

/**
 * What a machine's maintenance needs from root, installed as root: the root
 * helper and the watchdog with its timer and this environment's file
 * (machineRootHelper.ts, machineWatchdog.ts). The loader of a new machine
 * installs them (loader.ts), and so does the one-time move of a machine set
 * up over SSH (`--take-watchdog`, agreement «единый механизм…», 2.9).
 */

/** A script every environment on this machine shares, never replaced by an
 *  older one (another owner's older program joining beside a newer one). */
export async function installShared(file: string, script: string, marker: string): Promise<void> {
  const version = (text: string): number => Number(new RegExp(`^# ${marker}: (\\d+)$`, "m").exec(text)?.[1] ?? 0);
  const installed = await readFile(file, "utf8").catch(() => "");
  if (version(installed) > version(script)) return;
  await writeFile(`${file}.new`, script, { mode: 0o755 });
  await rename(`${file}.new`, file);
}

/** The only root this machine's maintenance uses, with the line that lets
 *  its user run it without a password. */
export async function installRootHelper(user: string, script: string): Promise<void> {
  if (!script.startsWith("#!/bin/bash\n")) throw new Error("The machine program gave no root helper.");
  await mkdir(path.dirname(MACHINE_ROOT_HELPER_PATH), { recursive: true, mode: 0o755 });
  await installShared(MACHINE_ROOT_HELPER_PATH, script, "accordagents-helper-version");
  await writeFile(`/etc/sudoers.d/91-accordagents-helper-${user}`, machineRootHelperSudoers(user), { mode: 0o440 });
}

export interface WatchdogInstall {
  user: string;
  layout: MachineInstallLayout;
  nodePath: string;
  encrypted: boolean;
  script: string;
  units: { timer: string; service: string };
  /** Its server, for the watchdog's check that it answers; a program that
   *  updates itself notes it again when it connects. */
  hubUrl?: string;
}

/** The watchdog, its timer and this environment's file: it switches, swaps
 *  back and repairs the program of every environment here (2.6-2.7). */
export async function installWatchdog(options: WatchdogInstall): Promise<void> {
  const { script, units, layout } = options;
  if (!script.startsWith("#!/bin/bash\n") || !units.timer || !units.service) throw new Error("The machine program gave no watchdog.");
  await installShared(MACHINE_WATCHDOG_PATH, script, "accordagents-watchdog-version");
  await writeFile(`/etc/systemd/system/${MACHINE_WATCHDOG_UNIT}.timer`, units.timer, { mode: 0o644 });
  await writeFile(`/etc/systemd/system/${MACHINE_WATCHDOG_UNIT}.service`, units.service, { mode: 0o644 });
  await mkdir(MACHINE_WATCHDOG_CONFIG_DIR, { recursive: true, mode: 0o755 });
  await writeFile(`${MACHINE_WATCHDOG_CONFIG_DIR}/${layout.serviceName}.env`, machineWatchdogConfig({
    service: layout.serviceName, user: options.user, installRoot: layout.installRoot, userDataDir: layout.userDataDir,
    enrollmentPath: layout.enrollmentPath, nodePath: options.nodePath, encrypted: options.encrypted
  }), { mode: 0o644 });
  const dir = path.join(layout.installRoot, MACHINE_PROGRAM_DIR);
  await run("install", ["-d", "-o", options.user, "-g", options.user, "-m", "700", dir]);
  const files: Array<[string, string]> = [[MACHINE_PROGRAM_WATCHED_FILE, `${layout.serviceName}\n`]];
  if (options.hubUrl) files.push([MACHINE_PROGRAM_SERVER_FILE, `${options.hubUrl}\n`]);
  for (const [name, text] of files) {
    await writeFile(path.join(dir, name), text, { mode: 0o600 });
    await run("chown", [`${options.user}:${options.user}`, path.join(dir, name)]);
  }
}
