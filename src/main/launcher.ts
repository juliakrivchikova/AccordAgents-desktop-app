import { app } from "electron";
import { desktopUserDataDirOverride } from "./platform";
import { describeThisLaunch } from "./secondLaunch";
import { backgroundTestCopy } from "./services/backgroundTestCopy";

if (require("electron-squirrel-startup")) {
  app.quit();
} else if (process.argv.includes("--accordagents-native-supervisor")) {
  // Use the signed app's fixed entrypoint, not ELECTRON_RUN_AS_NODE (disabled
  // in packaged builds). Never initialize the desktop or its real profile here.
  if (!process.connected || typeof process.send !== "function") process.exit(1);
  app.disableHardwareAcceleration();
  app.dock?.hide();
  // macOS quits every instance of the app's bundle at once (Quit & Reopen
  // after a privacy permission changes, logout), this one too, and Electron
  // turns a SIGTERM into the same quit. Without this it left at once and
  // closed nothing (2026-12-07). It ends with its app instead: the app stops
  // its members through it as it quits, and its disconnect closes the rest.
  app.on("before-quit", (event) => event.preventDefault());
  require("./services/nativeProcessSupervisor").runNativeProcessSupervisor();
} else if (process.argv.includes("--accordagents-gemini-mcp-proxy")) {
  app.dock?.hide();
  require("./services/geminiMcpProxy").runGeminiMcpProxy();
} else if ((process.platform === "win32" || process.platform === "darwin") && !holdsSingleInstanceLock()) {
  process.stderr.write(`AccordAgents is already running with ${app.getPath("userData")}: this launch leaves it to that copy. ACCORDAGENTS_USER_DATA_DIR starts another profile.\n`);
  app.quit();
} else {
  // The bundle starts without a Dock icon (LSUIElement in forge.config.ts) so
  // that its helpers above never show one. The desktop takes its Dock icon
  // and menu bar before macOS finishes launching it. A background test copy
  // never becomes the active app (backgroundTestCopy.ts).
  if (process.platform === "darwin") app.setActivationPolicy(backgroundTestCopy() ? "prohibited" : "regular");
  require("./main");
}

/** Windows starts a new process for every launch, also while the app keeps
 *  running in the notification area. macOS does for a copy of the app in
 *  another folder (one opened from the disk image, then the one in
 *  Applications) and for its program run directly: two copies on one profile
 *  took each other's turns (2026-12-28). The running one opens its window
 *  (`second-instance`), and this one leaves before it touches the profile.
 *  The lock lives in the profile, so separate profiles run side by side. */
function holdsSingleInstanceLock(): boolean {
  const userDataDirOverride = desktopUserDataDirOverride();
  if (userDataDirOverride) {
    app.setPath("userData", userDataDirOverride);
  }
  return app.requestSingleInstanceLock({ ...describeThisLaunch(app.getAppPath()) });
}
