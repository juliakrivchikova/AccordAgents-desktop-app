import { closeSync, constants, existsSync, mkdirSync, openSync, readlinkSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import { desktopUserDataDirOverride } from "./platform";
import { backgroundTestCopy } from "./services/backgroundTestCopy";

/** How a launch that found the app running was started. It tells the running
 *  copy (requestSingleInstanceLock), which opens the app the same way when it
 *  is quitting itself (desktopApp/quit.ts). */
export interface SecondLaunch {
  execPath: string;
  args: string[];
  /** The data folder its environment named, in full. */
  userDataDir: string | undefined;
  background: boolean;
}

export function describeThisLaunch(): SecondLaunch {
  const args = process.argv.slice(1);
  // `electron .`: the folder is relative to where that launch was made.
  return {
    execPath: process.execPath,
    args: process.defaultApp ? [app.getAppPath(), ...args.filter((arg) => arg.startsWith("-"))] : args,
    userDataDir: desktopUserDataDirOverride(),
    background: backgroundTestCopy()
  };
}

/** Whether a running process holds a data folder's lock on macOS: Chromium's
 *  link there names it (`<computer>-<pid>`). */
export function lockHeld(userData: string): boolean {
  try {
    const holder = /-(\d+)$/.exec(readlinkSync(path.join(userData, "SingletonLock")))?.[1];
    return holder !== undefined && process.kill(Number(holder), 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

// <sys/fcntl.h> on macOS; Node has no name for it. The open waits until no
// other process holds the folder, and closing it, or the end of the process,
// lets the next one in.
const O_EXLOCK = 0x20;

/** Runs `ask` while no other launch does for the same data folder on macOS.
 *  Of two at the same moment the one that got the lock could be left without
 *  its links (Electron 45), as if nobody held it: both opened. */
export function oneLaunchAtATime<T>(userData: string, ask: () => T): T {
  let folder: number | undefined;
  try {
    // As Electron makes it: a new profile is readable to its user only.
    mkdirSync(userData, { recursive: true, mode: 0o700 });
    folder = openSync(userData, constants.O_RDONLY | O_EXLOCK);
  } catch {
    // A disk that takes no locks: ask without waiting for anyone.
  }
  try {
    return ask();
  } finally {
    if (folder !== undefined) closeSync(folder);
  }
}

/** Opens the app the way `launch` did once this copy has ended. When that
 *  launch's program is gone meanwhile, as one run from a disk image that was
 *  ejected or from the temporary folder macOS runs a downloaded app in, this
 *  copy opens again. */
export function openAsLaunched(launch: SecondLaunch): void {
  // The app starts with this copy's environment. A development copy's page
  // server is not for it, and ends with that copy.
  delete process.env.VITE_DEV_SERVER_URL;
  if (!existsSync(launch.execPath)) {
    app.relaunch();
    return;
  }
  setOrDelete("ACCORDAGENTS_USER_DATA_DIR", launch.userDataDir);
  setOrDelete("ACCORDAGENTS_QA_BACKGROUND", launch.background ? "1" : undefined);
  app.relaunch({ execPath: launch.execPath, args: launch.args });
}

function setOrDelete(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
