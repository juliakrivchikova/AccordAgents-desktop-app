import { existsSync } from "node:fs";

/** How a launch that found the app running was started. It tells the running
 *  copy (requestSingleInstanceLock), which opens the app the same way when it
 *  is quitting itself (desktopApp/quit.ts). */
export interface SecondLaunch {
  execPath: string;
  args: string[];
}

export function describeThisLaunch(appPath: string): SecondLaunch {
  const args = process.argv.slice(1);
  // `electron .`: the folder is relative to where that launch was made.
  return { execPath: process.execPath, args: process.defaultApp ? [appPath, ...args.filter((arg) => arg.startsWith("-"))] : args };
}

/** What app.relaunch gets for it: nothing (this copy opens again) when that
 *  launch's program is gone meanwhile, as one run from a disk image that was
 *  ejected or from the temporary folder macOS runs a downloaded app in. */
export function relaunchOptions(launch: SecondLaunch): SecondLaunch | undefined {
  return existsSync(launch.execPath) ? launch : undefined;
}
