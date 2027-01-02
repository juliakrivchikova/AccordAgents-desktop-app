import path from "node:path";
import { app, dialog, MessageChannelMain, protocol, session, utilityProcess } from "electron";
import { t } from "../../shared/i18n";
import { TerminalService } from "../terminal/terminalService";
import { createQuitConfirmation, installQuitConfirmation } from "../terminal/quitConfirmation";
import { DeviceIdentityService } from "../services/deviceIdentity";
import { MobilePairingService } from "../services/mobilePairing";
import { CLAUDE_CODE_COMMAND_ENV_OPTIONS, CliAgentRunner } from "../services/cliAgents";
import { AppMcpService } from "../services/appMcp";
import { AppSkillsService } from "../services/appSkills";
import { AgentEnvironmentService } from "../services/agentEnvironment";
import { commandEnvironment, ensureLoginShellEnvPrimed, onComputerEnvironmentRead, resolveCommandPath, setCommandDebugLogger } from "../services/command";
import { LocalCliSignInService } from "../services/localCliSignIn";
import { DebugLogService } from "../services/debugLogs";
import { GitService } from "../services/git";
import { createDesktopPullRequestsService } from "../services/github/pullRequests";
import { ProviderRunner } from "../services/providers";
import { LocalFileOpenerService } from "../services/localFileOpener";
import { FilePreviewService } from "../services/filePreview";
import { ComposerDraftStore } from "../services/composerDrafts";
import { createBrowserDraftImporter, removeDraftImportCopies } from "../services/composerDraftImport";
import { browserStoreIsPrimary } from "../../shared/composerDraftCodec";
import { ProjectTreeService } from "../services/projectTree";
import { createExternalOpenLimiter, createFileEditFlusher, FILE_EDIT_FLUSH_TIMEOUT_MS } from "../services/filePanelWindow";
import { WorkspaceFileResolver } from "../services/workspaceFiles";
import { FILE_PREVIEW_PROTOCOL } from "../../shared/filePreview";
import { SettingsService } from "../services/settings";
import { StorageService } from "../services/storage";
import { ChatSearchService } from "../services/chatSearch";
import { CliImportService } from "../services/cliImport";
import { defaultLocalAppDataDir } from "../services/cliImport/claudeAppSessions";
import { resolveSqliteExecutable } from "../services/sqliteCli";
import { useSqliteExecutableForTranscripts } from "../services/cliAgents/transcripts";
import { PluginService } from "../services/plugins";
import { DesktopPluginMirror } from "../services/pluginMirror/desktopPluginMirror";
import { PluginCli, memberCommandEnvironment } from "../services/pluginMirror/pluginCli";
import { UserSkillsService } from "../services/userSkills";
import { appSkillsSourceRoot } from "./agentDetection";
import { sendToMainWindow } from "./windowState";
import { MAIN_DIRECTORY } from "../mainDirectory";
import type { DesktopApp } from "./desktopApp";

// A quit asked for with a signal (a launcher, kill, Ctrl+C in a terminal) is
// a program's, not the User's: it quits with the usual steps and asks nothing,
// as Terminal.app does. Chromium installs its own handlers while the app
// starts, after this file runs; ours go in once the app is ready, so they are
// the ones in place. Like Chromium's, they take one signal: then they step
// aside and the next signal ends the app at once, even with this process busy.
const QUIT_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

/** What every other part of the app stands on. */
export function createCoreServices(desktopApp: DesktopApp): void {
  desktopApp.gitService = new GitService();
  desktopApp.settingsService = new SettingsService();

  const logReconcileError = (error: unknown) => {
    void desktopApp.debugLogService.write("agent-environment.reconcile-error", { message: error instanceof Error ? error.message : String(error) });
  };
  desktopApp.agentEnvironmentService = new AgentEnvironmentService(desktopApp.settingsService, undefined, undefined, logReconcileError);

  // Every successful reading of this computer brings the automatic variables in
  // step, so the cloud machines follow it without the Environment page open.
  onComputerEnvironmentRead(() => {
    void desktopApp.agentEnvironmentService.reconcile().catch(logReconcileError);
  });

  desktopApp.sqliteExecutable = resolveSqliteExecutable({
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged
  });

  useSqliteExecutableForTranscripts(desktopApp.sqliteExecutable);
  desktopApp.storageService = new StorageService({ sqliteExecutable: desktopApp.sqliteExecutable });
  desktopApp.pullRequestsService = createDesktopPullRequestsService(desktopApp);
  desktopApp.debugLogService = new DebugLogService();
  desktopApp.chatSearchService = new ChatSearchService(desktopApp.storageService, desktopApp.debugLogService);
  // The User's own CLI threads on this computer, read where each CLI keeps
  // them (docs/design/cli-import/plan.md).
  desktopApp.cliImportService = new CliImportService({
    codexExecutable: async () => {
      await ensureLoginShellEnvPrimed();
      return resolveCommandPath("codex", commandEnvironment());
    },
    sqliteExecutable: desktopApp.sqliteExecutable,
    env: () => commandEnvironment(),
    appDataDir: app.getPath("appData"),
    localAppDataDir: defaultLocalAppDataDir()
  });

  // The terminal panel: shells run in their own utility process, so heavy output
  // or a crash of the native terminal module never reaches this process.
  desktopApp.terminalService = new TerminalService({
    forkHost: () => {
      const host = utilityProcess.fork(path.join(MAIN_DIRECTORY, "terminal", "terminalHost.js"), [], {
        serviceName: "AccordAgents Terminal",
        stdio: ["ignore", "ignore", "pipe"]
      });
      host.stderr?.on("data", (chunk: Buffer) => {
        void desktopApp.debugLogService.write("terminal.host-stderr", { text: chunk.toString("utf8").slice(0, 2_000) });
      });
      return host;
    },
    createChannel: () => {
      const { port1, port2 } = new MessageChannelMain();
      return { hostEnd: port1, windowEnd: port2 };
    },
    // A shell gets what local members get: the login shell's environment and
    // the variables enabled in Settings.
    environment: async () => {
      await ensureLoginShellEnvPrimed();
      return { ...commandEnvironment(), ...(await desktopApp.settingsService.getManualAgentEnvironment()).env };
    },
    log: (event, payload) => { void desktopApp.debugLogService.write(event, payload); }
  });

  /** A quit while a command runs in the terminal panel asks first, as
   *  Terminal.app does. Registered ahead of every other quit step: while the
   *  User is asked, none of them starts. An update's Restart asks the same
   *  question itself (confirmRestart) and lets its quit through. */
  desktopApp.quitConfirmation = createQuitConfirmation({
    // Not for an update's restart (asked already) nor for the re-quit after the
    // quit steps already ran: those are past asking.
    hasTerminals: () => !desktopApp.quittingForUpdate && !desktopApp.quitCleanupStarted && desktopApp.terminalService.hasLiveTerminals(),
    runningCommands: () => desktopApp.terminalService.runningCommands(),
    // A window that went away under the question is no Quit.
    ask: async (commands) => (await desktopApp.askToQuitOverRunningCommands(commands, "quit").answer) === true,
    quit: () => app.quit(),
    log: (event, payload) => { desktopApp.debugLogService.writeNow(event, payload); }
  });

  installQuitConfirmation(app, desktopApp.quitConfirmation);
  void app.whenReady().then(() => setImmediate(() => installQuitSignalHandlers(desktopApp)));
  desktopApp.workspaceFileResolver = new WorkspaceFileResolver();
  desktopApp.localFileOpenerService = new LocalFileOpenerService(desktopApp.storageService, desktopApp.settingsService, { resolver: desktopApp.workspaceFileResolver });

  desktopApp.filePreviewService = new FilePreviewService(desktopApp.storageService, desktopApp.workspaceFileResolver, app.getPath("userData"), (event) => {
    if (desktopApp.mainWindow && !desktopApp.mainWindow.isDestroyed()) desktopApp.mainWindow.webContents.send("files:changed", event);
  }, Date.now, {
    // Where the CLIs keep their files: the variables local members run with
    // (CLAUDE_CONFIG_DIR, CODEX_HOME, GROK_HOME may come from Settings).
    home: app.getPath("home"),
    env: async () => ({ ...commandEnvironment(), ...(await desktopApp.settingsService.getManualAgentEnvironment().catch(() => ({ env: {} }))).env })
  });

  // On Electron 31 the window keeps its IndexedDB current itself, and the
  // copies a newer Electron read it through are removed; a newer Electron
  // reads a copy of it (services/composerDraftImport.ts).
  const browserStoragePath = () => session.defaultSession.getStoragePath() ?? app.getPath("userData");
  const browserStorePrimary = browserStoreIsPrimary(process.versions.electron);
  if (browserStorePrimary) void app.whenReady().then(() => removeDraftImportCopies(browserStoragePath())).catch(() => undefined);
  desktopApp.composerDraftStore = new ComposerDraftStore(app.getPath("userData"), browserStorePrimary ? undefined : createBrowserDraftImporter(browserStoragePath));

  desktopApp.projectTreeService = new ProjectTreeService({
    chats: desktopApp.storageService,
    git: (cwd, args, input) => desktopApp.gitService.runGit(cwd, args, input),
    repoFiles: (root) => desktopApp.gitService.repoFilePaths(root),
    forgetRepoFiles: (root) => desktopApp.gitService.forgetRepoFiles(root),
    emit: (event) => {
      if (desktopApp.mainWindow && !desktopApp.mainWindow.isDestroyed()) desktopApp.mainWindow.webContents.send("project-tree:changed", event);
    },
    log: (event, payload) => { void desktopApp.debugLogService.write(event, payload); }
  });

  // Images and HTML pages the chat's side panel shows load through this scheme,
  // only by tokens the panel was handed for the file it opened. It has to be
  // declared before the app is ready.
  protocol.registerSchemesAsPrivileged([
    { scheme: FILE_PREVIEW_PROTOCOL, privileges: { standard: true, secure: true, stream: true } }
  ]);

  desktopApp.fileEditFlusher = createFileEditFlusher({
    send: (requestId) => {
      const window = desktopApp.mainWindow;
      if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return false;
      window.webContents.send("files:flush", requestId);
      return true;
    },
    cancel: (requestId) => {
      const window = desktopApp.mainWindow;
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("files:flush-cancelled", requestId);
    },
    log: (event, payload) => { void desktopApp.debugLogService.write(event, payload); }
  });

  desktopApp.allowFilePreviewOutsideOpen = createExternalOpenLimiter();
  desktopApp.providerRunner = new ProviderRunner();
  setCommandDebugLogger(desktopApp.debugLogService);
  void desktopApp.debugLogService.write("crash-reports.start", { ...desktopApp.crashReportingStart, teamDevice: desktopApp.teamDevice });

  process.on("uncaughtException", (error, origin) => {
    recordMainProcessRuntimeError(desktopApp, "uncaughtException", error, origin);
  });

  process.on("unhandledRejection", (reason) => {
    recordMainProcessRuntimeError(desktopApp, "unhandledRejection", reason);
  });

  desktopApp.cliAgentRunner = new CliAgentRunner(
    desktopApp.debugLogService,
    () => desktopApp.settingsService.getManualAgentEnvironment(),
    { electronAppPath: app.getAppPath() }
  );

  // A CLI's own sign-in, started from the setup panel with the environment
  // members run with, so the credentials land where they will look.
  desktopApp.localCliSignInService = new LocalCliSignInService(
    (state) => { sendToMainWindow(desktopApp, "cli-sign-in:updated", state); },
    {
      manualEnvironment: async () => (await desktopApp.settingsService.getManualAgentEnvironment()).env,
      envOptions: { "claude-code": CLAUDE_CODE_COMMAND_ENV_OPTIONS },
      onSignedIn: () => {
        desktopApp.cliAgentRunner.invalidateAgentReadiness();
        // The phone's New chat offers the Assistant on a ready CLI too.
        desktopApp.hubPhonePublisher.scheduleCatalog();
      }
    },
    desktopApp.debugLogService
  );

  void desktopApp.settingsService.getCliAgentRunTimeoutMs()
    .then((timeoutMs) => desktopApp.cliAgentRunner.setRunTimeoutMs(timeoutMs))
    .catch((error) => {
      void desktopApp.debugLogService.write("settings.cli-agent-timeout.load-error", {
        message: error instanceof Error ? error.message : String(error)
      });
    });

  desktopApp.userSkillsService = new UserSkillsService({
    internalSourceRoot: appSkillsSourceRoot()
  });

  desktopApp.pluginService = new PluginService({
    userSkills: desktopApp.userSkillsService
  });

  // Plugins installed here go on every machine this computer set up
  // (shared/pluginMirror.ts): its machines are given the set with their
  // settings, and members' live CLIs load a change before their next turn.
  desktopApp.pluginMirror = new DesktopPluginMirror({
    cli: new PluginCli({ environment: () => memberCommandEnvironment(() => desktopApp.settingsService.getManualAgentEnvironment()) }),
    machines: () => desktopApp.machineLinkService?.pluginHosts() ?? [],
    statePath: path.join(app.getPath("userData"), "plugin-commands.json"),
    onSetChanged: () => {
      void desktopApp.machineLinkService?.syncSettings().catch((error: unknown) => {
        void desktopApp.debugLogService.write("plugins.publish-error", { message: error instanceof Error ? error.message : String(error) });
      });
      sendToMainWindow(desktopApp, "plugins:changed");
    },
    onLocalPluginsChanged: () => desktopApp.cliAgentRunner.pluginsChanged(),
    log: (event, payload) => { void desktopApp.debugLogService.write(event, payload); }
  });

  desktopApp.appSkillsService = new AppSkillsService({
    sourceRoot: appSkillsSourceRoot(),
    appVersion: app.getVersion(),
    debugLogs: desktopApp.debugLogService
  });

  desktopApp.appMcpService = new AppMcpService(desktopApp.debugLogService);

  /** This computer's own key: it signs its requests to the User's server and
   *  what it seals and signs in its machines' rooms. */
  desktopApp.deviceIdentityService = new DeviceIdentityService(desktopApp.storageService);

  desktopApp.mobilePairingService = new MobilePairingService(desktopApp.deviceIdentityService);
}

function installQuitSignalHandlers(desktopApp: DesktopApp): void {
  const onQuitSignal = (signal: NodeJS.Signals): void => {
    for (const each of QUIT_SIGNALS) process.removeListener(each, onQuitSignal);
    desktopApp.debugLogService.writeNow("app-quit.signal", { signal });
    desktopApp.quitConfirmation.allow();
    app.quit();
  };
  for (const signal of QUIT_SIGNALS) process.on(signal, onQuitSignal);
}

/**
 * Asks the window to save every file open in its panel and waits for it, at
 * most FILE_EDIT_FLUSH_TIMEOUT_MS. Unsaved text is also kept in userData, so a
 * window that does not answer loses nothing; it is offered again at the next start.
 */
export function flushRendererFileEdits(desktopApp: DesktopApp, windows: "main" | "all" = "main"): Promise<void> {
  const deadline = Date.now() + FILE_EDIT_FLUSH_TIMEOUT_MS;
  desktopApp.composerDraftsDeadline = deadline;
  return Promise.all([
    desktopApp.fileEditFlusher.flush(FILE_EDIT_FLUSH_TIMEOUT_MS),
    // What is typed in the windows of papers goes with the app only.
    ...(windows === "all" ? [desktopApp.paperWindows.flush(FILE_EDIT_FLUSH_TIMEOUT_MS)] : [])
  ]).then(() => composerDraftsWritten(desktopApp, deadline));
}

/** The composer drafts the window sent (its flush sends them) are on disk,
 *  or failed, before the window closes or the app quits: within the same
 *  FILE_EDIT_FLUSH_TIMEOUT_MS as the window's save. */
function composerDraftsWritten(desktopApp: DesktopApp, deadline: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    desktopApp.composerDraftStore.idle(),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); })
  ]).finally(() => clearTimeout(timer));
}

function runtimeErrorDetails(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) {
    return {
      message: error.message,
      stack: error.stack
    };
  }
  return { message: String(error) };
}

function recordMainProcessRuntimeError(desktopApp: DesktopApp, kind: "uncaughtException" | "unhandledRejection", error: unknown, origin?: string): void {
  const details = runtimeErrorDetails(error);
  console.error(`Main process ${kind}:`, error);
  void desktopApp.debugLogService.write("main.runtime-error", {
    kind,
    origin,
    ...details
  });
  // Before the app's window is up startup failed; while only the server
  // update's loader is up, the window still comes once it is done. Once
  // startup opened the window, a failure is recorded and the app goes on,
  // also with the window closed (Cmd+W) or gone with its renderer: it used
  // to quit then, members' work and all.
  if (!desktopApp.appWindowOpened && !desktopApp.serverUpdateLoaderOpen) {
    dialog.showErrorBox(t("AccordAgents failed"), details.message);
    app.quit();
  }
}
