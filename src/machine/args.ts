import path from "node:path";

/** What the machine program was started for: serving (the default) or one
 *  setup or watchdog step. */
export interface MachineArgs {
  enrollmentPath: string;
  userDataDir?: string;
  machineName?: string;
  configurePower?: boolean;
  /** Setup only: ask AWS whether the key on stdin works, writing nothing. */
  checkPower?: boolean;
  /** Setup only: put back the power key the last configure replaced (a
   *  runtime that did not come back after the handover). */
  revertPower?: boolean;
  maintenanceCommand?: string[];
  /** Setup only: print this machine's device identity (creating it once). */
  deviceIdentity?: boolean;
  /** Setup only: join the User's server by the Server link on stdin. */
  join?: boolean;
  /** With --join: an encrypted VM's first disk key record (a JSON file). */
  diskKeyPath?: string;
  /** Setup only: print the root helper this program uses, for its loader to install. */
  rootHelper?: boolean;
  /** Setup only: print the watchdog and its units, for its loader to install. */
  watchdog?: boolean;
  /** Setup only, as root: install this environment's root helper and
   *  watchdog (the one-time move of a machine set up over SSH, takeWatchdog.ts). */
  takeWatchdog?: { user: string; serviceName: string; installRoot: string; userDataDir: string; awsEnvironments?: boolean };
  /** Watchdog only: download this environment's confirmed release from its
   *  server into its program folder (programUpdate.ts). */
  fetchRelease?: boolean;
  /** Watchdog only: make the host's restart final when no environment on it
   *  is busy (hostReboot.ts). */
  hostReboot?: boolean;
}

export function parseArgs(argv: string[]): MachineArgs {
  let enrollmentPath = process.env.ACCORDAGENTS_MACHINE_ENROLLMENT?.trim() ?? "";
  let userDataDir = process.env.ACCORDAGENTS_USER_DATA_DIR?.trim() || undefined;
  let machineName = process.env.ACCORDAGENTS_MACHINE_NAME?.trim() || undefined;
  let configurePower = false;
  let checkPower = false;
  let revertPower = false;
  let deviceIdentity = false;
  let join = false;
  let diskKeyPath: string | undefined;
  let maintenance = false;
  let maintenanceCommand: string[] | undefined;
  let fetchRelease = false;
  let hostReboot = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = (): string => {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new Error(`${arg} requires a value.`);
      }
      index += 1;
      return value;
    };
    if (arg === "--" && maintenance) {
      maintenanceCommand = argv.slice(index + 1);
      break;
    } else if (arg === "--maintenance") {
      maintenance = true;
    } else if (arg === "--enrollment") {
      enrollmentPath = next();
    } else if (arg === "--user-data") {
      userDataDir = next();
    } else if (arg === "--name") {
      machineName = next();
    } else if (arg === "--configure-power") {
      configurePower = true;
    } else if (arg === "--check-power") {
      checkPower = true;
    } else if (arg === "--revert-power") {
      revertPower = true;
    } else if (arg === "--device-identity") {
      deviceIdentity = true;
    } else if (arg === "--join") {
      join = true;
    } else if (arg === "--disk-key") {
      diskKeyPath = next();
    } else if (arg === "--root-helper") {
      return { enrollmentPath: "", rootHelper: true };
    } else if (arg === "--watchdog") {
      return { enrollmentPath: "", watchdog: true };
    } else if (arg === "--take-watchdog") {
      return { enrollmentPath: "", takeWatchdog: takeWatchdogArgs(argv.slice(index + 1)) };
    } else if (arg === "--fetch-release") {
      fetchRelease = true;
    } else if (arg === "--host-reboot") {
      hostReboot = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: accordagents-machine --enrollment <pairing.json> [--user-data <dir>] [--name <machine name>]\nSetup only: accordagents-machine --check-power (bounded JSON on stdin; asks AWS, writes nothing)\nSetup only: accordagents-machine --configure-power --user-data <dir> (bounded JSON on stdin; keys never in argv)\nSetup only: accordagents-machine --revert-power --user-data <dir> (puts back the key the last --configure-power replaced)\nSetup only: accordagents-machine --join --user-data <dir> [--name <machine name>] [--enrollment <path>] [--disk-key <record.json>] (the Server link on stdin; waits until its owner accepts this machine)");
      process.exit(0);
    }
  }
  if ([configurePower, revertPower, checkPower].filter(Boolean).length > 1) throw new Error("--check-power, --configure-power and --revert-power cannot be combined.");
  if (maintenance && (!maintenanceCommand?.length || !userDataDir || configurePower || revertPower || checkPower)) {
    throw new Error("Maintenance requires --user-data <dir> -- <command> [args] and cannot configure power at the same time.");
  }
  if ((deviceIdentity || join) && !userDataDir) {
    throw new Error("Setup commands require --user-data <dir>.");
  }
  if (diskKeyPath && !join) throw new Error("--disk-key goes with --join.");
  if ((fetchRelease || hostReboot) && !userDataDir) throw new Error("--fetch-release and --host-reboot require --user-data <dir>.");
  if (fetchRelease) return { enrollmentPath: path.resolve(enrollmentPath || "enrollment.json"), userDataDir, fetchRelease };
  if (hostReboot) return { enrollmentPath: "", userDataDir, hostReboot };
  if (join) return { enrollmentPath, userDataDir, machineName, join, ...(diskKeyPath ? { diskKeyPath: path.resolve(diskKeyPath) } : {}) };
  if (!enrollmentPath && !configurePower && !revertPower && !checkPower && !maintenance && !deviceIdentity) {
    throw new Error("A machine enrollment file is required (--enrollment <pairing.json> or ACCORDAGENTS_MACHINE_ENROLLMENT).");
  }
  return { enrollmentPath: path.resolve(enrollmentPath || "."), userDataDir, machineName, configurePower, checkPower, revertPower, maintenanceCommand,
    deviceIdentity };
}

/** `--take-watchdog --user <name> --service <unit> --install-root <dir> --user-data <dir> [--aws-environments]`. */
function takeWatchdogArgs(argv: string[]): NonNullable<MachineArgs["takeWatchdog"]> {
  const value = (flag: string, pattern: RegExp): string => {
    const at = argv.indexOf(flag);
    const given = at >= 0 ? argv[at + 1] : undefined;
    if (given === undefined || given.startsWith("-") || !pattern.test(given)) throw new Error(`--take-watchdog needs ${flag} <value>.`);
    return given;
  };
  const dir = /^\/[A-Za-z0-9._/+@-]+$/;
  return {
    user: value("--user", /^[a-z_][a-z0-9_-]{0,31}$/), serviceName: value("--service", /^[A-Za-z0-9_.@-]+$/),
    installRoot: value("--install-root", dir), userDataDir: value("--user-data", dir),
    ...(argv.includes("--aws-environments") ? { awsEnvironments: true } : {})
  };
}
