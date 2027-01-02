/**
 * AccordAgents machine runtime.
 *
 * A headless instance of the app: the same services the desktop runs, composed
 * without Electron, set up by one desktop through a machine pairing. It is a
 * plain client of the User's server (agreements Д1–Д13): it reads the chats
 * there, takes the turns asked there of the members whose home it is, runs
 * them with the full App MCP tool registry, and writes their replies there.
 * It meets the desktop that set it up in its room on that server only for
 * live control (status, scripts, pictures, live progress).
 *
 * Usage:
 *   node dist/main/machine/main.js --enrollment <pairing.json> [--user-data <dir>] [--name <machine name>]
 *   ACCORDAGENTS_MACHINE_ENROLLMENT=<pairing.json> node dist/main/machine/main.js
 */

import "./noInspector";
import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { artifactMembersForConversation } from "../shared/artifacts";
import { assertMobilePairingPackage, type MobilePairingPackage } from "../shared/mobilePairing";
import { deriveMachineChannelKey } from "../shared/machineChannelKey";
import { isMachineServerAddress, isMachineSettingsDocument, type MachineServerAddress } from "../shared/machineLink";
import { isMachineAgentSetupPack } from "../shared/machineAgentSetup";
import { MachineAgentSetupApplier } from "./agentSetup";
import { createMemberBrowser } from "./memberBrowser";
import { machineSystemSummary } from "./systemSummary";
import { createArtifactToolDispatcher, urgentAlertOutboxStore, wireArtifactToolHandler, wireChatAppToolHandlers, wireMemoryToolHandler, wireTaskToolHandler, wireUrgentAlertToolHandler } from "../main/appToolWiring";
import { createHeadlessPlatform, setHostPlatform, userDataPath } from "../main/platform";
import { MachineOwnerConflict, noteFreshJoinData, recordMachineOwnerOnceKnown, startForMachineOwner } from "./machineOwner";
import { AgentEnvironmentService } from "../main/services/agentEnvironment";
import { AppMcpService } from "../main/services/appMcp";
import { AppSkillsService } from "../main/services/appSkills";
import { ArtifactClient } from "../main/services/artifactClient";
import { ArtifactStore } from "../main/services/artifactStore";
import { DeviceIdentityService } from "../main/services/deviceIdentity";
import { ChatService } from "../main/services/chat";
import { CliAgentRunner } from "../main/services/cliAgents";
import { CliStartDefaultsFeed } from "../main/services/cliStartDefaultsFeed";
import { commandEnvironment, setCommandDebugLogger } from "../main/services/command";
import { CliMemorySync } from "../main/services/cliMemorySync";
import { projectsOfMachine } from "../main/services/cliMemorySync/projects";
import { DebugLogService } from "../main/services/debugLogs";
import { MachineHostService } from "../main/services/machineHost";
import { MachineServerSettings } from "../main/services/machineServerSettings";
import { openChannelPayload } from "../main/services/machineChannelSealing";
import { MachineIdlePower, assertNativeRegistryClosed } from "../main/services/machineIdlePower";
import { MachineHostPowerRegistry, type MachineHostAdmission } from "../main/services/machineHostPower";
import { NATIVE_PROCESS_REGISTRY_FILE } from "../main/services/nativeProcessRegistry";
import { hostname, uptime } from "node:os";
import { MachineMaintenance } from "../main/services/machineMaintenance";
import { nativeHostIdentity } from "../main/services/nativeHostIdentity";
import { assertAwsMachinePowerConfig, MACHINE_POWER_KEY_CHECK_MS, MACHINE_POWER_REFUSED_EXIT_CODE, MachinePowerRefusal, type AwsMachinePowerConfig } from "../shared/machinePower";
import { AwsMachinePowerClient, verifyMachinePowerKey } from "../shared/awsMachinePowerClient";
import { assertCurrentAwsMachine } from "../main/services/awsMachineIdentity";
import { PluginService } from "../main/services/plugins";
import { MachinePluginMirror } from "../main/services/pluginMirror/machinePluginMirror";
import { pluginMirrorSetFromWire } from "../shared/pluginMirror";
import { PluginCli, memberCommandEnvironment } from "../main/services/pluginMirror/pluginCli";
import { SettingsService } from "../main/services/settings";
import { StorageService } from "../main/services/storage";
import { UserSkillsService } from "../main/services/userSkills";
import { ChatScripts } from "../main/services/scriptHosts";
import { ScriptService, handleScriptsOperation } from "../main/services/scripts";
import { HubTunnelClient } from "../main/services/hubTunnelClient";
import { finishSetupCommand, runMachineJoin } from "./join";
import { parseArgs, type MachineArgs } from "./args";
import { MachineProgramUpdater } from "./programUpdate";
import { fetchConfirmedRelease } from "./programFetch";
import { commitHostReboot } from "./hostReboot";
import { machineWatchdogScript, machineWatchdogUnits, MACHINE_WATCHDOG_VERSION } from "../main/services/machineWatchdog";
import { machineRootHelperScript } from "../main/services/machineRootHelper";
import { takeWatchdog } from "./takeWatchdog";
import { isEncryptedMachine, rootHelper, rootHelperKnows, startDiskPassChanges, type DiskPassChanges } from "./diskPass";
import { startKernelChecks } from "./kernelTrial";
import { abandonCutShortMove, finishCutShortMove, forgetLeftServers, moveToServer, moveUnfinished, namesAnotherServer } from "./serverMove";
import { MachineJoinRefused } from "../main/services/machineJoinClient";
import { MACHINE_JOIN_REFUSED_EXIT_CODE } from "../shared/machineJoin";
import { HubClient } from "../main/services/hubClient";
import { ServerChatLink } from "../main/services/serverChatLink";
import { PlanUsageLink } from "../main/services/planUsageLink";
import { ScriptSecretStore, ScriptStore } from "../main/services/scriptStore";
import { machineScriptHostPhrase } from "../shared/scripts";
import { MachineOperationRunner } from "../main/services/machineOperations/runner";
import { machineOperations, applyGitIdentity, machineMaintenanceHandler, takePowerKeyFromDocument } from "./maintenance";
import { MachineProjectCopies } from "./projectCopy";

async function runMachineMaintenance(args: MachineArgs): Promise<void> {
  setHostPlatform(createHeadlessPlatform({ userDataDir: args.userDataDir }));
  const storage = new StorageService({ sqliteExecutable: "sqlite3" });
  await storage.init();
  const maintenance = new MachineMaintenance(storage.machinePower(), path.join(userDataPath(), NATIVE_PROCESS_REGISTRY_FILE),
    path.join(userDataPath(), "accordagents.sqlite3"));
  // Maintenance is work like any other on this host. Without its own claim a
  // runtime in another profile could find the instance idle and stop it in the
  // middle of an install or a mirror sync.
  const hostIdentity = await nativeHostIdentity().catch(() => undefined);
  let presence: MachineHostPowerRegistry | undefined;
  if (hostIdentity) {
    presence = new MachineHostPowerRegistry({
      profilePath: userDataPath(), bootId: hostIdentity.boot, kind: "maintenance",
      uptimeMs: () => uptime() * 1000
    });
    const admitted = await presence.admit("this maintenance command");
    if (!admitted.admitted) {
      process.stderr.write(`${admitted.reason}\n`);
      process.exit(69);
    }
  }
  const [command, ...commandArgs] = args.maintenanceCommand!;
  try {
    const code = await maintenance.run({ command, args: commandArgs, env: process.env,
      stdin: process.stdin, stdout: process.stdout, stderr: process.stderr });
    // Released only after the guardian confirmed the child is gone, which
    // `run` awaits: an unconfirmed kill keeps the host awake on purpose.
    presence?.release();
    process.exit(code);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

/** Setup only: the identity this machine signs its requests to the User's
 *  server with, created once and kept in its own database, so the desktop
 *  can name it on the server's roster (and seal its settings for it) before
 *  the runtime first connects. The private key never leaves. */
async function printDeviceIdentity(args: MachineArgs): Promise<void> {
  setHostPlatform(createHeadlessPlatform({ userDataDir: args.userDataDir }));
  const storage = new StorageService({ sqliteExecutable: "sqlite3" });
  await storage.init();
  // A key made here is a new machine's that no machine ran with yet, as
  // --join notes it: the join that follows does not take it for one.
  if (!(await storage.getDeviceIdentityRecord())) await noteFreshJoinData(args.userDataDir!);
  const identity = await new DeviceIdentityService(storage).getOrCreateDeviceIdentity();
  await finishSetupCommand({ originId: identity.originId, publicKeyDerBase64: identity.publicKeyDerBase64 });
}


const POWER_KEY_CHECK_RETRY_MS = 5_000;
/** A move to its owner's new server that could not be checked is tried again
 *  this often; the server it left is asked to forget its key this often. */
const SERVER_MOVE_RETRY_MS = 5 * 60_000;
const SERVER_MOVE_FORGET_RETRY_MS = 60 * 60_000;

/** The power key the installer pipes in: bounded, valid, and for this very
 * instance (IMDSv2). Anything wrong with it is a refusal, not a retry. */
async function readPowerConfig(): Promise<AwsMachinePowerConfig> {
  if (process.platform !== "linux") throw new Error("AWS machine power is configured on its Linux host.");
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 16 * 1024) throw new MachinePowerRefusal("The machine power setup payload is too large.");
    chunks.push(buffer);
  }
  let config: unknown;
  try { config = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new MachinePowerRefusal("The machine power setup payload is invalid JSON."); }
  try { assertAwsMachinePowerConfig(config); }
  catch (error) { throw new MachinePowerRefusal(error instanceof Error ? error.message : String(error)); }
  await assertCurrentAwsMachine(config);
  return config;
}

/** Installer-only, while the runtime still runs: asks AWS whether the key can
 * read and, as a dry run, stop this instance. A key AWS or this instance
 * refuses exits with MACHINE_POWER_REFUSED_EXIT_CODE; any other failure is
 * temporary and the installer tries the key again later. Writes nothing. */
async function checkMachinePower(): Promise<void> {
  const client = new AwsMachinePowerClient(await readPowerConfig());
  try {
    await verifyMachinePowerKey(client, { deadlineMs: MACHINE_POWER_KEY_CHECK_MS, retryMs: POWER_KEY_CHECK_RETRY_MS });
  } finally {
    client.close();
  }
  console.log("Machine power key accepted.");
}

/** Installer-only key hand-off, with the runtime drained and the key already
 * checked: the same host secret store seals it before acknowledging success.
 * Participant configuration cannot invoke this path. */
async function configureMachinePower(args: MachineArgs): Promise<void> {
  const config = await readPowerConfig();
  setHostPlatform(createHeadlessPlatform({ userDataDir: args.userDataDir }));
  await new SettingsService().saveMachinePower(config);
  console.log("Machine power configured.");
}

/** Setup only, with the runtime drained: the runtime did not come back after
 * a handover, so the key it ran with before (or none) is put back. */
async function revertMachinePower(args: MachineArgs): Promise<void> {
  setHostPlatform(createHeadlessPlatform({ userDataDir: args.userDataDir }));
  await new SettingsService().revertMachinePower();
  console.log("Machine power reverted.");
}

function readEnrollment(enrollmentPath: string): MobilePairingPackage & { hubUrl: string } {
  const raw = readFileSync(enrollmentPath, "utf8");
  const parsed = JSON.parse(raw) as unknown;
  assertMobilePairingPackage(parsed);
  if (parsed.purpose !== "machine-host") {
    throw new Error("The enrollment file is not a machine-host pairing.");
  }
  // The shared relay is gone: a machine meets its desktop and phone only on
  // the User's own server, so an enrollment without one cannot connect.
  if (!parsed.hubUrl) {
    throw new Error("This machine was set up for the shared relay, which AccordAgents no longer uses. Set up the server on the desktop, then set this machine up again from there (Cloud run in a member's settings).");
  }
  return { ...parsed, hubUrl: parsed.hubUrl };
}

function appSkillsSourceRoot(appPath: string): string {
  // Bundle layout (dist/machine/appSkills), compiled tree layout
  // (dist/main/main/appSkills), and the source tree, in that order.
  const candidates = [
    path.join(__dirname, "appSkills"),
    path.join(__dirname, "..", "main", "appSkills"),
    path.join(appPath, "src", "main", "appSkills")
  ];
  return candidates.find((candidate) => existsSync(path.join(candidate, "accord"))) ?? candidates[candidates.length - 1];
}

export async function startMachine(args: MachineArgs): Promise<() => Promise<void>> {
  const platform = createHeadlessPlatform({ userDataDir: args.userDataDir });
  setHostPlatform(platform);
  // A move to another server cut short once its boot named that server: it
  // ends before this program reaches either one, even for a release on trial
  // (until it ends, /boot and the enrollment may name different servers, and
  // it only ends a move begun before; closing review, 2026-12-20).
  await finishCutShortMove({ enrollmentPath: args.enrollmentPath, userDataDir: userDataPath(), helper: rootHelper(), log: (event, data) => console.log(`${event} ${JSON.stringify(data)}`) })
    .catch((error: unknown) => console.error(`The cut-short move to another server is not finished yet: ${error instanceof Error ? error.message : String(error)}`));
  const enrollment = readEnrollment(args.enrollmentPath);
  const ownerRecord = await startForMachineOwner(userDataPath(), enrollment.issuer.originId);

  const settingsService = new SettingsService({ profileHome: process.env.ACCORD_AGENTS_MACHINE_PROFILE_HOME });
  const storageService = new StorageService({ sqliteExecutable: "sqlite3" });
  const debugLogService = new DebugLogService();
  setCommandDebugLogger(debugLogService);
  const log = (event: string, payload: Record<string, unknown>): void => { void debugLogService.write(event, payload); };
  const agentEnvironmentService = new AgentEnvironmentService(settingsService);
  void agentEnvironmentService;
  const cliAgentRunner = new CliAgentRunner(
    debugLogService,
    () => settingsService.getManualAgentEnvironment(),
    { electronAppPath: platform.appPath() }
  );
  void settingsService.getCliAgentRunTimeoutMs()
    .then((timeoutMs) => cliAgentRunner.setRunTimeoutMs(timeoutMs))
    .catch(() => undefined);
  const userSkillsService = new UserSkillsService({ internalSourceRoot: appSkillsSourceRoot(platform.appPath()) });
  const pluginService = new PluginService({ userSkills: userSkillsService });
  void pluginService;
  // The plugins its computer has, installed here with the same CLIs' own
  // commands (shared/pluginMirror.ts); the computer hears where they stand.
  const pluginMirror = new MachinePluginMirror({
    cli: new PluginCli({ environment: () => memberCommandEnvironment(() => settingsService.getManualAgentEnvironment()) }),
    statePath: path.join(userDataPath(), "plugin-mirror.json"),
    onReports: () => hostRef?.notePluginsChanged(),
    onPluginsChanged: () => cliAgentRunner.pluginsChanged(),
    log
  });
  const appSkillsService = new AppSkillsService({
    sourceRoot: appSkillsSourceRoot(platform.appPath()),
    appVersion: platform.appVersion(),
    debugLogs: debugLogService
  });
  void appSkillsService;
  const appMcpService = new AppMcpService(debugLogService);
  // The device identity this machine signs its requests to the User's server
  // with, and what it seals and signs in its room.
  const deviceIdentityService = new DeviceIdentityService(storageService);
  const deviceIdentity = () => deviceIdentityService.getOrCreateDeviceIdentity();
  let hostRef: MachineHostService | undefined;
  const chatService = new ChatService(
    storageService,
    settingsService,
    cliAgentRunner,
    debugLogService,
    appMcpService,
    undefined,
    userSkillsService,
    (progress) => hostRef?.noteNativeProgress(progress)
  );
  // Until the User's server says which machine this is, no member belongs to
  // this runtime and nothing runs here.
  chatService.setHostMachineId(undefined);
  wireChatAppToolHandlers(appMcpService, chatService);
  const memberBrowser = createMemberBrowser({ userData: userDataPath(), storage: storageService, chat: chatService, appMcp: appMcpService, host: () => hostRef, log });
  // Documents are the User's server's (Д9): this machine keeps a copy and
  // writes every change its members make through the server, exactly as the
  // computer does for its own members.
  const artifactStore = new ArtifactStore(path.join(userDataPath(), "accordagents.sqlite3"), "sqlite3");
  const artifactService = new ArtifactClient({
    store: artifactStore,
    getMembers: async (conversationId) => {
      const opened = await storageService.openConversation(conversationId, 1);
      return opened?.conversation.kind === "chat" ? artifactMembersForConversation(opened.conversation) : undefined;
    },
    postNote: (conversationId, eventId, content, links) => chatService.postArtifactChatNote(conversationId, eventId, content, links),
    hasChat: async (conversationId) => (await storageService.openConversation(conversationId, 1))?.conversation.kind === "chat",
    logger: log
  });
  chatService.setArtifactCleanup((conversationId) => artifactService.deleteConversationArtifacts(conversationId));
  chatService.paperFiles.papers = artifactService;
  wireArtifactToolHandler(appMcpService, chatService, createArtifactToolDispatcher(artifactService), () => serverChatLink);
  // Members' memory: straight to the User's server, like documents.
  wireMemoryToolHandler(appMcpService, chatService, () => serverChatLink, undefined, (provider, cwd) => cliMemorySync.ownMemoryPlaces(provider, cwd),
    () => appSkillsSourceRoot(platform.appPath()));
  // Tasks: the same, through this machine's own device key.
  wireTaskToolHandler(appMcpService, chatService, () => serverChatLink);
  // A main session here puts its delegated tasks on the board through it too.
  chatService.tasks.setAccess(() => serverChatLink);
  // Messages to other chats and new chats: the server writes them.
  chatService.crossChat.setAccess(() => serverChatLink);
  // Urgent alerts: through the User's server, raised again until it takes
  // them (a machine shows her nothing of its own).
  wireUrgentAlertToolHandler(appMcpService, { access: () => serverChatLink, store: urgentAlertOutboxStore(storageService.hub()), serverCards: chatService.unsentAlertCards, log });

  await appMcpService.start();
  await storageService.init();
  await storageService.keepFileCompact();
  const identity = await deviceIdentity();

  let idlePower: MachineIdlePower | undefined;
  /** The switch as this machine last read it; reported in every hello. */
  let autoStopEnabled: boolean | undefined = await settingsService.getMachineAutoStopEnabled().catch(() => undefined);
  // Every runtime on this host publishes what it is doing and consults the
  // shared barrier, with or without AWS power configuration. A deployment that
  // cannot stop the instance itself must still stop another one from stopping
  // it underneath, and must refuse to start work into a stop already decided.
  const nativeProcessDbPath = path.join(userDataPath(), NATIVE_PROCESS_REGISTRY_FILE);
  let presence: MachineHostPowerRegistry | undefined;
  let presenceWarning = "This machine cannot verify host-wide admission; native work remains queued.";
  const hostIdentity = await nativeHostIdentity().catch(() => undefined);
  if (hostIdentity) {
    try {
      presence = new MachineHostPowerRegistry({
        profilePath: userDataPath(),
        bootId: hostIdentity.boot,
        uptimeMs: () => uptime() * 1000
      });
      // A crash leaves a claim whose owner is dead, and a dead owner is not
      // proof its providers died with it. Clearing it needs this profile's own
      // guardian receipts; otherwise one crash disables automatic stop until
      // the host reboots.
      const cleared = await presence.adoptOwnStaleClaims(
        () => assertNativeRegistryClosed(nativeProcessDbPath, hostIdentity)
      ).catch((error) => {
        log("machine.host-power.adopt-failed", { message: error instanceof Error ? error.message : String(error) });
        return 0;
      });
      await presence.withLock(() => presence!.publish(true));
      presenceWarning = "";
      if (cleared) log("machine.host-power.adopted", { cleared });
    } catch (error) {
      presence = undefined;
      presenceWarning = `Host-wide admission is unavailable; native work remains queued: ${error instanceof Error ? error.message : String(error)}`;
      log("machine.host-power.unavailable", { message: error instanceof Error ? error.message : String(error) });
    }
  }
  // Refused before a provider (or a scheduled script) is started, not
  // discovered when the instance disappears underneath a running turn.
  const admitHostWork = (what: string): MachineHostAdmission | Promise<MachineHostAdmission> => presence
    ? presence.admit(what)
    : { admitted: false, reason: presenceWarning || "This machine cannot confirm it is staying awake." };
  cliAgentRunner.setHostAdmission(admitHostWork);
  // The name the desktop last gave this machine, kept for a restart while the
  // desktop is away; the host name only until it first greets this machine.
  const machineLabelPath = path.join(userDataPath(), "machine-label.json");
  let storedMachineLabel = await readFile(machineLabelPath, "utf8")
    .then((text) => (JSON.parse(text) as { name?: unknown }).name)
    .then((name) => typeof name === "string" && name.trim() ? name.trim() : undefined)
    .catch(() => undefined);
  const hubUrl = enrollment.hubUrl;
  // A machine that joined by a Server link knows its server's key: every
  // request, the live link and its room wait for the server to prove it.
  const pin = enrollment.hubKey ? { hubId: enrollment.hubId, hubKey: enrollment.hubKey } : undefined;
  const hubClient = new HubClient({ url: hubUrl, identity: deviceIdentity, ...(pin ? { expect: async () => pin } : {}) });
  // Its program updates itself from the release its owner's document names,
  // with its watchdog to swap back one that does not confirm (2.6).
  const program = new MachineProgramUpdater({
    installRoot: process.cwd(), appDir: __dirname, download: (reference) => hubClient.downloadBytes(reference),
    serverVersion: async () => (await hubClient.health()).version, log, onChanged: () => hostRef?.noteReportChanged()
  });
  await program.start();
  void program.noteServer(hubUrl).catch(() => undefined);
  // The User's server owns every chat (Д1): this machine writes its members'
  // replies there and takes their turns from there, like every device (Д2).
  // It moves nothing there: the computer did that.
  // Set once the host exists (below); the link reads nothing before start.
  let goingDown = (): boolean => false;
  const serverChatLink = new ServerChatLink({
    storage: storageService,
    chat: chatService,
    readPaused: () => goingDown(),
    identity: deviceIdentity,
    hubConfig: async () => ({ url: hubUrl, ...pin }),
    machineNames: async () => [],
    movesChats: false,
    artifacts: artifactService,
    log
  });
  // Maintenance its computer asks for through the server, done here
  // (agreement «единый механизм…», 2.1); the git identity comes with its settings.
  let gitIdentity: { name?: string; email?: string } = {};
  // The agent setup its settings name, taken from the User's server.
  const agentSetup = new MachineAgentSetupApplier({
    setupRoot: path.join(process.cwd(), "agent-setup"),
    ...(process.env.ACCORD_AGENTS_MACHINE_PROFILE_HOME ? { profileHome: process.env.ACCORD_AGENTS_MACHINE_PROFILE_HOME } : {}),
    download: (reference) => hubClient.downloadBytes(reference),
    log
  });
  // The mode, model and effort its CLIs start in with this machine's own
  // config: a main session that runs here starts in them.
  const startDefaults = new CliStartDefaultsFeed(() => cliAgentRunner.cliStartDefaults());
  const copies = new MachineProjectCopies({ installRoot: process.cwd(), send: (body) => host.sendMaintenance(body) });
  const operations = new MachineOperationRunner({
    journalPath: path.join(userDataPath(), "maintenance-journal.json"),
    instanceId: () => host.runtimeInstanceId,
    handle: machineMaintenanceHandler({ installRoot: process.cwd(), userDataDir: userDataPath(), program, copies, accountChanged: (provider) => { cliAgentRunner.signInChanged(provider); startDefaults.accountChanged(); },
      ...(process.env.ACCORD_AGENTS_MACHINE_PROFILE_HOME ? { profileHome: process.env.ACCORD_AGENTS_MACHINE_PROFILE_HOME } : {}) }, () => gitIdentity, agentSetup),
    send: (body) => host.sendMaintenance(body),
    changeRefused: () => host.goingDown() ? "The machine is stopping; try again once it is back."
      : program.inTrial() ? "The machine is starting a new version of its program; try again in a few minutes." : undefined,
    onChanged: () => host.noteReportChanged()
  });
  /** The stop key this program's idle stop runs with, and the last one it
   *  refused, as its hello says (ids only). */
  let heldPowerKeyId: string | undefined;
  /** Why its last move to another server failed, for its page (its report). */
  let serverMoveFailure: { reason: string; at: string } | undefined;
  let refusedPowerKeyId: string | undefined;
  const host: MachineHostService = new MachineHostService(chatService, debugLogService, {
    pairing: enrollment,
    deviceId: identity.originId,
    machineName: args.machineName,
    appVersion: platform.appVersion(),
    publicKeyDerBase64: identity.publicKeyDerBase64,
    identity: deviceIdentity,
    // This machine meets the computer that set it up in its room on the
    // User's server, for live control only.
    createClient: (pairing: MobilePairingPackage) => new HubTunnelClient({
      hubUrl, rendezvousId: pairing.rendezvousId, role: "machine", identity: deviceIdentity,
      ...(pin ? { verify: async () => { await hubClient.health(); } } : {})
    }),
    storage: storageService,
    instancePath: path.join(userDataPath(), "machine-instance.json"),
    nativeProcessDbPath,
    // A stop another deployment has made final keeps this one from taking
    // new turns: they wait on the server for the next start.
    hostStopCommitted: () => {
      try { return !presence || presence.stopIntent()?.phase === "committed"; }
      catch { return true; }
    },
    hostStopSeen: () => {
      try { return presence?.stopIntent()?.phase === "committed"; }
      catch { return false; }
    },
    // A release on trial runs no task, not even one started by hand, and
    // keeps no change a rollback would lose (2.6).
    scriptChangesRefused: () => program.inTrial() ? "The machine is starting a new version of its program; try again in a few minutes." : undefined,
    detectProviders: () => cliAgentRunner.detectAgents(),
    startDefaults,
    onNativeActivitySettled: () => idlePower?.noteActivity() ?? Promise.resolve(),
    idleStopWarning: () => presenceWarning || idlePower?.warning(),
    autoStopEnabled: () => autoStopEnabled,
    unsentServerWrites: async () => {
      const status = await serverChatLink.status();
      return status ? { queued: status.queued, ...(status.lastError ? { lastError: status.lastError } : {}) } : undefined;
    },
    pauseServerFeed: () => serverChatLink.pauseFeed(),
    // Its members' live progress, for the phone (the server keeps none of it).
    postProgress: async (frames) => { await hubClient.postProgress(frames); },
    // These two reach `scriptService`, built below: the desktop's greeting and
    // its requests arrive only after host.start(), further down.
    onDesktopMachineName: (name) => {
      scriptService.setHostName(name, machineScriptHostPhrase(name));
      if (name !== storedMachineLabel) {
        storedMachineLabel = name;
        void writeFile(machineLabelPath, JSON.stringify({ name }), "utf8").catch(() => undefined);
      }
    },
    scripts: {
      handle: (operation) => handleScriptsOperation(scriptService, operation),
      keepsHostAwake: () => scriptService.keepsHostAwake(),
      running: () => scriptService.scriptsRunning(),
      scheduledCount: () => scriptService.scheduledCount(),
    },
    plugins: () => pluginMirror.currentReports(),
    browser: memberBrowser,
    maintenance: {
      operations: machineOperations(isEncryptedMachine(), rootHelperKnows, program.updatesItself),
      followsServer: !isEncryptedMachine() || rootHelperKnows("disk-server"),
      updatesItself: program.updatesItself,
      request: (body) => operations.request(body),
      input: (body) => operations.input(body),
      piece: (body) => copies.piece(body),
      report: () => ({
        version: 1, at: new Date().toISOString(), appVersion: platform.appVersion(),
        ...(isEncryptedMachine() ? { diskEncrypted: true } : {}), operations: operations.summaries(),
        ...(program.updatesItself ? { program: program.report() } : {}),
        system: machineSystemSummary(),
        ...(serverMoveFailure ? { serverMoveFailure } : {})
      }),
      // A release on trial keeps the machine on while it has its time to
      // confirm; past that (its server gone meanwhile) it may stop as before.
      busy: () => operations.busy() || program.trialHoldsMachine(),
      powerKey: () => ({ ...(heldPowerKeyId ? { powerKeyId: heldPowerKeyId } : {}), ...(refusedPowerKeyId ? { powerKeyRefusedId: refusedPowerKeyId } : {}) })
    }
  });
  goingDown = () => host.goingDown();
  hostRef = host;
  // Scheduled scripts that live on this machine: they run here with the lid
  // of the laptop closed, keep the instance awake while one is switched on,
  // and wake the members that run here.
  const machineLabel = storedMachineLabel ?? args.machineName ?? hostname();
  let scriptsAwake = "";
  const scriptService: ScriptService = new ScriptService({
    store: new ScriptStore(path.join(userDataPath(), "scripts")),
    secrets: new ScriptSecretStore(path.join(userDataPath(), "script-secrets.json"), platform.secrets),
    hostId: `machine:${identity.originId}`,
    hostLabel: machineLabel,
    hostPhrase: machineScriptHostPhrase(machineLabel),
    tokens: appMcpService,
    chat: {
      describeChat: (chatId) => chatService.describeChatForScripts(chatId),
      postScriptMessage: (input) => chatService.postScriptMessage({ ...input, progress: (progress) => host.noteNativeProgress(progress) })
    },
    // Settings → Environment as the computer last published it for this
    // machine (MachineServerSettings), read at every run.
    environment: {
      values: (names) => settingsService.agentEnvironmentValues(names),
      names: () => settingsService.agentEnvironmentNames()
    },
    node: { command: process.execPath, env: {} },
    admit: admitHostWork,
    debugLog: log,
    onChanged: () => {
      host.noteScriptsChanged();
      // Whether it must stay awake, and for how many scripts, is part of
      // what the desktop shows and what its automatic stop asks.
      const awake = `${scriptService.keepsHostAwake()}:${scriptService.scheduledCount()}`;
      if (awake !== scriptsAwake) {
        scriptsAwake = awake;
        void host.publishPowerStatus().catch(() => undefined);
      }
    }
  });
  chatService.setScriptHost(new ChatScripts(scriptService, (conversationId, operation) => host.desktopAsks.chatScripts(conversationId, operation)));
  // Settings → Environment is kept on the computer: a member here saves into
  // it through the machine link, sealed for the computer, through the User's
  // server; the computer's next published settings bring it back here.
  chatService.environmentSaves.setEnvironmentHost({
    save: (name, value, replace) => host.desktopAsks.environmentSave(name, value, replace),
    state: (name) => host.desktopAsks.environmentState(name)
  });
  appMcpService.setScriptApiHandler((context, _route, body) => scriptService.postFromScript(context, body));
  // A picture the User attached on the computer is read from the computer;
  // one she sent from her phone is read from her server.
  chatService.setMachineLink({
    fetchAttachment: (conversationId, attachmentId) => host.desktopAsks.attachment(conversationId, attachmentId)
  });
  chatService.setHubBlobReader((reference) => hubClient.downloadBytes(reference));
  // A member's session leaving this machine goes up from here.
  chatService.setHubBlobWriter((bytes) => hubClient.uploadBytes(bytes));
  // Where the computer's projects are on this machine (its settings for it).
  let publishedProjects: Record<string, string> = {};
  // What its members' CLIs remember on their own, kept in members' memory
  // on the User's server too, as the computer does (shared/cliMemory.ts).
  const cliMemorySync = new CliMemorySync({
    access: () => serverChatLink,
    serverId: () => serverChatLink.serverId(),
    database: () => storageService.sqlExecutor(),
    env: async () => ({ ...commandEnvironment(), ...(await settingsService.getManualAgentEnvironment()).env }),
    projects: async () => projectsOfMachine(publishedProjects, await storageService.chatProjectPaths()),
    homeOverride: process.env.ACCORDAGENTS_CLI_MEMORY_HOME,
    log
  });
  /** A new stop key was saved: the program restarts once nothing runs, so
   *  its idle stop runs with it (the service manager starts it again). */
  let restartWhenIdle = false;
  /** Its owner's server moved: once it moved, this program starts again on
   *  the new one when idle; a move that could not be checked is tried again. */
  let moving: Promise<void> | undefined;
  /** It moved and starts again on the new server: a release staged against
   *  the one it left is not switched to on the way (never newer than its server). */
  let movedServer = false;
  /** The server its latest document names: a move tried again goes there. */
  let moveTarget: MachineServerAddress | undefined;
  /** An encrypted VM's pass changes, started once it is identified: a move
   *  waits for that, so it holds them. */
  let diskPassChanges: DiskPassChanges | undefined;
  let markIdentified: () => void = () => undefined;
  // The servers it left forget its disk key record: started once a release
  // is confirmed, asked again every hour until they did (§11, 2.6).
  const leftServers = forgetLeftServers({
    userDataDir: userDataPath(), enrollmentPath: args.enrollmentPath, connectedTo: enrollment.hubUrl, identity: deviceIdentity, log, retryMs: SERVER_MOVE_FORGET_RETRY_MS
  });
  const identified = new Promise<void>((resolve) => { markIdentified = resolve; });
  /** Follows the latest document's server, one step at a time: another one
   *  is moved to; the one it is on gives up a move cut short. A release on
   *  trial does either once confirmed: /boot is not put back (2.6). */
  const followServer = (): void => {
    if (moving || restartWhenIdle) return;
    moving = (async () => {
      await identified;
      await new Promise<void>((resolve) => program.whenConfirmed(resolve));
      // What the latest document names, read once it may go (closing review, 2026-12-20).
      const target = moveTarget;
      if (!target) {
        await abandonCutShortMove({ enrollmentPath: args.enrollmentPath, userDataDir: userDataPath(), helper: rootHelper(), log });
        leftServers.poke();
        moving = undefined;
        if (moveTarget) followServer();
        return;
      }
      // The record it copies is the last one on the server it leaves: no
      // change of pass there from now on, until it starts on the new one.
      const release = await diskPassChanges?.hold();
      try {
        await moveToServer({
          target, enrollmentPath: args.enrollmentPath, userDataDir: userDataPath(), identity: deviceIdentity, current: hubClient,
          encrypted: isEncryptedMachine(), helper: rootHelper(), log
        });
      } catch (error) {
        release?.();
        throw error;
      }
      movedServer = true;
      restartWhenIdle = true;
      serverMoveFailure = undefined;
      hostRef?.noteReportChanged();
    })().catch((error: unknown) => {
      log("machine.server-move.failed", { message: error instanceof Error ? error.message : String(error) });
      serverMoveFailure = { reason: error instanceof Error ? error.message : String(error), at: new Date().toISOString() };
      hostRef?.noteReportChanged();
      setTimeout(() => { moving = undefined; if (moveTarget || moveUnfinished(userDataPath())) followServer(); }, SERVER_MOVE_RETRY_MS).unref?.();
    });
  };
  const refusedPowerKeys = new Set<string>();
  // The settings the computer published for this machine on the User's
  // server, sealed for it alone.
  const machineSettings = new MachineServerSettings({
    read: (since) => hubClient.machineSettings(since),
    open: async (sealed) => {
      const document = await openChannelPayload<unknown>(sealed, deriveMachineChannelKey(await deviceIdentity(), enrollment.issuer.publicKeyDerBase64, enrollment.rendezvousId));
      if (!isMachineSettingsDocument(document)) throw new Error("The settings published for this machine are not readable by this runtime.");
      return document;
    },
    apply: async (document) => {
      // Its owner's server moved: the machine goes there first, and reads
      // its settings there (agreement «единый механизм…», 2.2).
      const server = document.maintenance?.server;
      if (isMachineServerAddress(server) && namesAnotherServer(enrollment, server)) {
        moveTarget = server;
        followServer();
        return;
      }
      moveTarget = undefined;
      // It names the server this machine is on again: a move cut short is given up.
      if (moveUnfinished(userDataPath())) followServer();
      program.want(document.maintenance?.runtime);
      await cliAgentRunner.rememberPlanUsageEnvironment();
      await settingsService.importMachineSettingsSnapshot(document.settings);
      chatService.setMachineDocument(document);
      memberBrowser.apply(document.browser);
      publishedProjects = { ...document.projects };
      cliMemorySync.projectsChanged();
      // Plugins, the git identity and the agent setup change files a rollback
      // does not put back: a release on trial applies the latest document's
      // once it is confirmed (2.6; closing review, 2026-12-20).
      const outside = (): void => {
        // Installs take minutes: they run on their own, not before the turn.
        void pluginMirror.setWanted(pluginMirrorSetFromWire(document.plugins));
        gitIdentity = document.maintenance?.gitIdentity ?? {};
        // Fetching and unpacking can take minutes: on its own, not before the turn.
        agentSetup.want(isMachineAgentSetupPack(document.maintenance?.agentSetup) ? document.maintenance.agentSetup : undefined);
        void applyGitIdentity(gitIdentity).catch((error: unknown) => log("machine.git-identity.error", { message: error instanceof Error ? error.message : String(error) }));
      };
      program.whenConfirmedLatest("document", outside);
      // A stop key the setup command made, for an instance that joined the
      // server by itself: taken, then this program restarts once idle.
      void takePowerKeyFromDocument(document.maintenance?.power, {
        current: () => settingsService.getMachinePower(), save: (config) => settingsService.saveMachinePower(config), refused: refusedPowerKeys, log,
        onRefused: (keyId) => { refusedPowerKeyId = keyId; void host.publishPowerStatus().catch(() => undefined); }
      }).then((taken) => { if (taken) restartWhenIdle = true; }, (error: unknown) => log("machine.power-key.error", { message: error instanceof Error ? error.message : String(error) }));
    },
    onImported: async () => {
      cliAgentRunner.setRunTimeoutMs(await settingsService.getCliAgentRunTimeoutMs());
      // The variables Settings → Environment gives members came with them: a
      // member process holding other values is replaced as soon as it holds
      // no work, as on the computer.
      await cliAgentRunner.environmentChanged();
      // A task here that waits for one of them is shown as it now is.
      scriptService.environmentChanged();
      // The User's automatic-stop switch arrives with the settings. Switched
      // on again, idle counts from now; either way the desktop is told what
      // this machine now has, so the two cannot silently disagree.
      const enabled = await settingsService.getMachineAutoStopEnabled().catch(() => undefined);
      if (enabled === autoStopEnabled) return;
      // The new idle start is written before the switch reads on here: a
      // failed write keeps it off, and the next import tries again.
      if (enabled === true && autoStopEnabled === false) await idlePower?.switchedOn();
      autoStopEnabled = enabled;
      void host.publishPowerStatus().catch(() => undefined);
    },
    log
  });
  // Before a member here starts a turn the server asked of it: nothing new
  // while this machine stops; its settings and its project folder as the
  // computer last published them.
  chatService.setServerTurnPreparation(async (turn) => {
    // A release on trial takes no turns: they wait on the server (2.6).
    if (program.inTrial()) return false;
    if (!host.takesNewWork()) {
      host.noteWorkDeclined();
      return false;
    }
    // A refresh that failed does not hold the turn (it runs on what this
    // machine has), but whether the machine takes work is asked again.
    try {
      await machineSettings.refresh("turn");
      await chatService.refreshMachineRepository(turn.conversationId);
    } catch (error) {
      log("machine.server-turn.prepare-error", { conversationId: turn.conversationId, message: error instanceof Error ? error.message : String(error) });
    }
    if (!host.takesNewWork()) {
      host.noteWorkDeclined();
      return false;
    }
    return true;
  });
  host.onFenceLifted(() => {
    void chatService.resumeServerTurns().catch((error) => log("machine.server-turns.resume-error", { message: error instanceof Error ? error.message : String(error) }));
    // Answers to its members' cards that waited while it took nothing new.
    void chatService.resumeServerCards({ messages: false }).catch((error) => log("machine.server-cards.resume-error", { message: error instanceof Error ? error.message : String(error) }));
  });
  const powerConfig = await settingsService.getMachinePower();
  heldPowerKeyId = powerConfig?.credentials.accessKeyId;
  if (!powerConfig) {
    const priorPower = await storageService.machinePower().read();
    if (priorPower && await storageService.machinePower().stopFence(priorPower.bootId)) {
      const hostIdentity = await nativeHostIdentity();
      if (!hostIdentity || hostIdentity.boot === priorPower.bootId) {
        throw new Error("This machine has an unresolved idle stop but its power configuration is missing; native work remains held.");
      }
      await storageService.machinePower().write({ version: 1, bootId: hostIdentity.boot, idleSinceMs: null });
    }
  }
  if (powerConfig) {
    idlePower = new MachineIdlePower({ config: powerConfig, store: storageService.machinePower(), host,
      runner: cliAgentRunner, nativeProcessDbPath: nativeProcessDbPath,
      ...(presence ? { presence } : {}),
      // The User's switch as this machine took it from the desktop's settings.
      enabled: async () => {
        if (autoStopEnabled === undefined) throw new Error("Settings could not be read; automatic stop waits until they can.");
        return autoStopEnabled;
      },
      log });
    await idlePower.start();
  }
  await host.start();
  // Its members' plan usage on the User's server, where the computer reads it
  // for their rings (as it reads its own CLIs' for local members).
  const planUsageLink = new PlanUsageLink({ runner: cliAgentRunner, client: () => hubClient, readsMachines: false, log });
  planUsageLink.start();
  // The server's live word: its settings changed, read the plan usage again
  // (or the link came back and a word may have been missed).
  const stopLive = hubClient.live((connected) => {
    if (connected) void machineSettings.refresh("reconnected");
    if (connected) planUsageLink.reconnected();
  }, (frame) => {
    if (frame.type === "settings") void machineSettings.refresh("published");
    planUsageLink.handleLiveFrame(frame);
  });
  // Which machine this is, as the server's roster says (its members are the
  // ones whose home is that machine), then its settings, then its chats and
  // turns. A machine the roster does not name yet runs nothing and asks again.
  let stopping = false;
  let stopMachine: (() => Promise<void>) | undefined;
  let stopDiskPass: (() => void) | undefined;
  const linking = (async () => {
    for (let attempt = 1; !stopping; attempt += 1) {
      try {
        const me = await hubClient.me();
        if (me.role !== "machine" || !me.machineId) throw new Error(`The server knows this device as ${me.role}, not as a machine.`);
        chatService.setHostMachineId(me.machineId);
        log("machine.server.identified", { machineId: me.machineId, attempt });
        // An encrypted VM's pass changes once it is in, and every hour; the
        // kernel it started on is the one that boots, a newer one gets its trial.
        // Each changes /boot or a server's record, which a rollback does not
        // put back: a release on trial does them once confirmed (2.6).
        program.whenConfirmed(() => {
          if (stopping) return;
          leftServers.start();
          if (!isEncryptedMachine()) return;
          const passChanges = startDiskPassChanges({ hub: () => hubClient, log, paused: () => moveUnfinished(userDataPath()) });
          diskPassChanges = passChanges;
          const stopKernel = startKernelChecks({ log });
          stopDiskPass = () => { passChanges.stop(); stopKernel(); };
        });
        markIdentified();
        break;
      } catch (error) {
        log("machine.server.identify-failed", { attempt, message: error instanceof Error ? error.message : String(error) });
        await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, 2_000 * 2 ** Math.min(5, attempt - 1))).unref?.());
      }
    }
    if (stopping) return;
    // Old data without an owner record is recorded only now: this server
    // admitted this machine's key, so the enrollment is truly its owner's.
    if (ownerRecord === "unrecorded") {
      try {
        await recordMachineOwnerOnceKnown(userDataPath(), enrollment.issuer.originId);
        log("machine.owner.recorded", {});
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log("machine.owner.record-failed", { message });
        if (error instanceof MachineOwnerConflict) {
          console.error(message);
          // The same shutdown as SIGTERM, once this step has returned (the
          // shutdown waits for it), then a failed exit for the service manager.
          setImmediate(() => void stopMachine?.().then(() => process.exit(1), (stopError: unknown) => {
            console.error(`Machine shutdown is not complete: ${stopError instanceof Error ? stopError.message : String(stopError)}`);
            process.exit(1);
          }));
          return;
        }
        // It serves on; the next start tries again. Until then `--join` in
        // this directory refuses, so say why here, where it can be seen.
        console.error(`This machine's owner could not be recorded in ${userDataPath()}: ${message}`);
      }
    }
    await machineSettings.refresh("start");
    machineSettings.start();
    if (stopping) return;
    // It waits for the link itself, and runs whether or not the link starts now.
    cliMemorySync.start();
    await serverChatLink.start();
    // The tasks that waited when the program ended (a restart does not wait for them).
    program.whenConfirmed(() => void chatService.requestSettling.lookAtWaitingTasks().catch((error) => log("machine.waiting-tasks.look-error", { message: error instanceof Error ? error.message : String(error) })));
    // Its members' decided removals a restart left waiting (Д2: made here).
    program.whenConfirmed(() => void chatService.resumeQueuedMemberRemovals().catch((error) => log("machine.member-removal.resume-error", { message: error instanceof Error ? error.message : String(error) })));
  })().catch((error) => log("machine.server.link-error", { message: error instanceof Error ? error.message : String(error) }));
  // Scheduled tasks, its turns and its members' cards wait for a release on
  // trial to confirm (2.6); one swapped back never ran them.
  program.whenConfirmed(() => void scriptService.start().catch((error) => debugLogService.write("scripts.start.error", { message: String(error) })));
  if (program.inTrial()) {
    program.whenConfirmed(() => {
      void chatService.resumeServerTurns().catch((error) => log("machine.server-turns.resume-error", { message: error instanceof Error ? error.message : String(error) }));
      void chatService.resumeServerCards({ messages: false }).catch((error) => log("machine.server-cards.resume-error", { message: error instanceof Error ? error.message : String(error) }));
    });
    void program.confirmWhenReady(identified).catch((error: unknown) => log("machine.program.confirm-error", { message: error instanceof Error ? error.message : String(error) }));
  }
  program.whenConfirmed(() => memberBrowser.keepUpdated());
  idlePower?.ready();
  // A runtime with no AWS key is still an equal deployment on this host: it
  // publishes both busy and idle, and may veto another runtime's stop.
  let presenceRefresh: Promise<void> = Promise.resolve();
  let refreshing = false;
  let presenceClosed = false;
  const presenceTimer = !idlePower && presence ? setInterval(() => {
    if (refreshing || presenceClosed) return;
    refreshing = true;
    presenceRefresh = (async () => {
      const busy = await host.hasWorkForIdleStop() || cliAgentRunner.hasActiveNativeWork();
      if (!presenceClosed) presence!.publish(busy);
    })().catch(error => {
      presenceWarning = `Host-wide idle state cannot be saved; the machine stays awake: ${error instanceof Error ? error.message : String(error)}`;
      void host.publishPowerStatus().catch(() => undefined);
    }).finally(() => { refreshing = false; });
  }, 30_000) : undefined;
  presenceTimer?.unref();
  console.log(`AccordAgents machine ${identity.originId} connected to ${enrollment.hubUrl} (user data: ${userDataPath()})`);

  // One stop, whoever asks for it (the service manager's SIGTERM): a second
  // request waits for the first instead of running the shutdown again. A stop
  // that failed may be asked for again.
  let stopRequest: Promise<void> | undefined;
  const stopOnce = async (): Promise<void> => {
    stopping = true;
    leftServers.stop();
    presenceClosed = true;
    if (presenceTimer) clearInterval(presenceTimer);
    await presenceRefresh;
    try { presence?.publish(true); } catch (error) {
      log("machine.host-power.shutdown-claim-failed", { message: String(error) });
    }
    program.stop();
    await scriptService.stop();
    // Nothing new is taken from here on; the members running now end, and
    // what they wrote last (their replies, their turns' ends) is queued for
    // the server while the link still stands.
    await host.shutdown(() => cliAgentRunner.shutdownWarmAgents());
    await memberBrowser.quit();
    await linking;
    await cliMemorySync.stop();
    await serverChatLink.waitUntilSent(5_000);
    // An unreachable server gets what is left at the next start.
    await serverChatLink.stop();
    machineSettings.stop();
    pluginMirror.close();
    stopLive();
    stopDiskPass?.();
    planUsageLink.stop();
    idlePower?.close();
    await idlePower?.releaseAfterShutdown();
    // The registration outlives the idle scheduler: it is released only once
    // this runtime's own native work is proven closed, so a neighbour never
    // reads a shutdown in progress as an idle host.
    if (presence && hostIdentity && !idlePower) {
      if (cliAgentRunner.hasActiveNativeWork()) throw new Error("Native work has not finished shutting down.");
      await assertNativeRegistryClosed(nativeProcessDbPath, hostIdentity);
      presence.release();
    }
    await appMcpService.stop();
  };
  stopMachine = () => {
    stopRequest ??= stopOnce().catch((error: unknown) => {
      stopRequest = undefined;
      throw error;
    });
    return stopRequest;
  };
  let restartHeldBy: string | undefined;
  const restartTimer = setInterval(() => {
    // A new stop key, a server it moved to, or a release of its program
    // staged: it restarts once idle, its outbox sent (2.6).
    if ((!restartWhenIdle && !program.readyToSwitch()) || stopping) {
      if (!stopping) scriptService.holdStarts(false);
      return;
    }
    void host.workGoingOn(true).then(async (busy) => {
      if (busy !== restartHeldBy) log("machine.restart.waits", { for: busy });
      restartHeldBy = busy;
      // Nothing but tasks going, or nothing at all: no new task starts, so
      // frequent ones cannot put the restart off for good, nor start in its
      // way (closing review, 2026-12-20).
      scriptService.holdStarts(!busy);
      if (busy || stopping || scriptService.scriptsRunning()) return;
      // Committed from here: no run starts, Run now included (closing review, 2026-12-20).
      scriptService.closeForRestart(true);
      // Restarting anyway (a new stop key): the staged release goes with it.
      const update = !movedServer && program.readyToSwitch();
      if (update) await program.requestSwitch();
      log("machine.restart.when-idle", { update: Boolean(update) });
      await stopMachine!();
      process.exit(0);
    }).catch((error: unknown) => {
      scriptService.holdStarts(false);
      scriptService.closeForRestart(false);
      log("machine.restart.error", { message: error instanceof Error ? error.message : String(error) });
    });
  }, 30_000);
  restartTimer.unref();
  return stopMachine;
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  (args.maintenanceCommand ? runMachineMaintenance(args).then(() => undefined) :
    args.deviceIdentity ? printDeviceIdentity(args).then(() => undefined) :
    args.rootHelper ? finishSetupCommand({ script: machineRootHelperScript() }) :
    args.watchdog ? finishSetupCommand({ script: machineWatchdogScript(), version: MACHINE_WATCHDOG_VERSION, units: machineWatchdogUnits() }) :
    args.takeWatchdog ? takeWatchdog(args.takeWatchdog) :
    args.fetchRelease ? fetchConfirmedRelease({ userDataDir: args.userDataDir!, enrollmentPath: args.enrollmentPath, installRoot: process.cwd() }).then(() => undefined) :
    args.hostReboot ? commitHostReboot(args.userDataDir!).then((code) => process.exit(code)) :
    args.join ? runMachineJoin({ ...args, enrollmentPath: args.enrollmentPath ? path.resolve(args.enrollmentPath) : undefined }).then(() => undefined) :
    args.configurePower ? configureMachinePower(args).then(() => undefined) :
    args.checkPower ? checkMachinePower().then(() => undefined) :
    args.revertPower ? revertMachinePower(args).then(() => undefined) : startMachine(args))
    .then((stop) => {
      if (!stop) return;
      let stopping = false;
      const shutdown = (): void => {
        if (stopping) return;
        stopping = true;
        void stop().then(() => process.exit(0), (error) => {
          stopping = false;
          console.error(`Machine shutdown is not complete: ${error instanceof Error ? error.message : String(error)}`);
        });
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(error instanceof MachinePowerRefusal ? MACHINE_POWER_REFUSED_EXIT_CODE
        : error instanceof MachineJoinRefused ? MACHINE_JOIN_REFUSED_EXIT_CODE : 1);
    });
}
