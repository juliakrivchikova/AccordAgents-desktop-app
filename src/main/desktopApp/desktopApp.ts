import { ChatWindowUpdates } from "./chatWindowUpdates";
import type { PaperWindows } from "./paperWindows";
import type { HubInstaller } from "../services/hubInstaller";
import type { UpdateRestartRequestOutcome } from "../services/appUpdater";
import type { AppUpdateState } from "../../shared/types";
import type { SpeechToTextService } from "../services/speechToText";
import type { CloudRunPreparationService } from "../services/cloudRunPreparation";
import type { BrowserWindow, Tray } from "electron";
import type { TerminalService } from "../terminal/terminalService";
import type { BrowserService } from "../services/browser/browserService";
import type { ArtifactClient } from "../services/artifactClient";
import type { ArtifactStore } from "../services/artifactStore";
import type { ScriptService } from "../services/scripts";
import type { ScriptHub } from "../services/scriptHub";
import type { ScriptMoves } from "../services/scriptMoves";
import type { HubClient } from "../services/hubClient";
import type { PlanUsageLink } from "../services/planUsageLink";
import type { MachineStartsWatch } from "../services/machineStartsWatch";
import type { ServerChatLink } from "../services/serverChatLink";
import type { MemoryMirror } from "../services/memoryMirror";
import type { DesktopTasks } from "../services/desktopTasks";
import type { CliMemorySync } from "../services/cliMemorySync";
import type { HubPhonePublisher } from "../services/hubPhonePublisher";
import type { HubMemberRulesPublisher } from "../services/hubMemberRules";
import type { DeviceIdentityService } from "../services/deviceIdentity";
import type { ChatService } from "../services/chat";
import type { MobilePairingService } from "../services/mobilePairing";
import type { MachineLinkService } from "../services/machineLink";
import type { MachineInstallerService } from "../services/machineInstaller";
import type { MachinePowerHandoffService } from "../services/machinePowerHandoff";
import type { MachineInactivityQuestions } from "../services/machineInactivityQuestions";
import type { ChatCardAppliers } from "../services/chatCards";
import type { MachineInstallRecord } from "../../shared/machineInstall";
import type { CliAgentRunner } from "../services/cliAgents";
import type { AppMcpService } from "../services/appMcp";
import type { AppSkillsService } from "../services/appSkills";
import type { AvatarStudioService } from "../services/avatarStudio";
import type { AgentEnvironmentService } from "../services/agentEnvironment";
import type { UsageMilestones } from "../services/usageMilestones";
import type { MachineAccountSignIns } from "../services/machineAccountSignIns";
import type { MachineSignIns } from "../services/machineSignIns";
import type { RemoteVmSetup } from "../services/remoteVmSetup";
import type { HostedMachines } from "../services/hostedMachines/hostedMachines";
import type { HostedPreparation } from "../services/hostedMachines/hostedPrepare";
import type { CloudRunSetupSession } from "../services/cloudRunSetupSession";
import type { LocalCliSignInService } from "../services/localCliSignIn";
import type { CloudRunAwsService } from "../services/cloudRunAws";
import type { AwsWorkerSetupService } from "../services/awsWorkerSetup";
import type { DebugLogService } from "../services/debugLogs";
import type { GitService } from "../services/git";
import type { PullRequestsService } from "../services/github/pullRequests";
import type { ProviderRunner } from "../services/providers";
import type { MachineAgentSetupPublisher } from "../services/machineAgentSetup/publisher";
import type { LocalFileOpenerService } from "../services/localFileOpener";
import type { FilePreviewService } from "../services/filePreview";
import type { ComposerDraftStore } from "../services/composerDrafts";
import type { ProjectTreeService } from "../services/projectTree";
import type { createFileEditFlusher } from "../services/filePanelWindow";
import type { WorkspaceFileResolver } from "../services/workspaceFiles";
import type { SettingsService } from "../services/settings";
import type { StorageService } from "../services/storage";
import type { CliImportService } from "../services/cliImport";
import type { ChatSearchService } from "../services/chatSearch";
import type { PluginService } from "../services/plugins";
import type { DesktopPluginMirror } from "../services/pluginMirror/desktopPluginMirror";
import type { UserSkillsService } from "../services/userSkills";
import type { ArtifactToolDispatcher } from "../appToolWiring";
import type { SecondLaunch } from "../secondLaunch";
import type { CrashReportingStartResult } from "../services/crashReporting";
import type { QuitConfirmation, QuitQuestion } from "../terminal/quitConfirmation";

export interface DesktopAppUpdates {
  state: () => AppUpdateState;
  restart: () => Promise<UpdateRestartRequestOutcome>;
  setBetaUpdates: (enabled: boolean) => void;
}

/** The running desktop app: its services, its window and what it is doing. main.ts fills it in, in order. */
export interface DesktopApp {
  mainWindow: BrowserWindow | undefined;
  /** The task board's own window, while open (one at a time). */
  boardWindow?: BrowserWindow;
  /** Papers in windows of their own, and their tabs. */
  paperWindows: PaperWindows;
  /** Latest synced window background color so new windows match the active theme. */
  windowBackgroundColor?: string;
  /** A chat the board asked the main window to show, until its page takes it. */
  pendingTaskChat?: import("../../shared/tasks").TaskChatTarget;
  quitCleanupStarted: boolean;
  quitCleanupFinished: boolean;
  /** A quit that closed every window has not ended the app seconds later. */
  quitStuck: boolean;
  quittingForUpdate: boolean;
  /** The restart for an update has not ended the app half a minute later. */
  updateRestartStalled: boolean;
  updateRestartRequested: boolean;
  serverUpdateLoaderOpen: boolean;
  backgroundTray: Tray | undefined;
  appWindowOpened: boolean;
  userDataDirOverride: string | undefined;
  profileUsedBeforeLaunch: boolean;
  teamDevice: boolean;
  crashReportingStart: CrashReportingStartResult | { active: false; error?: string };
  gitService: GitService;
  pullRequestsService: PullRequestsService;
  settingsService: SettingsService;
  agentEnvironmentService: AgentEnvironmentService;
  sqliteExecutable: string;
  storageService: StorageService;
  debugLogService: DebugLogService;
  chatSearchService: ChatSearchService;
  cliImportService: CliImportService;
  terminalService: TerminalService;
  /** The browser in the chats' right panel and the projects' dev servers. */
  browserService: BrowserService;
  quitConfirmation: QuitConfirmation;
  workspaceFileResolver: WorkspaceFileResolver;
  localFileOpenerService: LocalFileOpenerService;
  filePreviewService: FilePreviewService;
  composerDraftStore: ComposerDraftStore;
  projectTreeService: ProjectTreeService;
  fileEditFlusher: ReturnType<typeof createFileEditFlusher>;
  allowFilePreviewOutsideOpen: () => boolean;
  providerRunner: ProviderRunner;
  cliAgentRunner: CliAgentRunner;
  localCliSignInService: LocalCliSignInService;
  userSkillsService: UserSkillsService;
  pluginService: PluginService;
  /** This computer's plugins, Install and Remove, and machines that follow them. */
  pluginMirror: DesktopPluginMirror;
  appSkillsService: AppSkillsService;
  appMcpService: AppMcpService;
  deviceIdentityService: DeviceIdentityService;
  mobilePairingService: MobilePairingService;
  machineLinkService: MachineLinkService | undefined;
  machineLinkStartedAt: number | undefined;
  usageMilestones: UsageMilestones | undefined;
  chatService: ChatService;
  chatWindowUpdates: ChatWindowUpdates;
  /** Sign-ins on machines that joined the server by themselves, through it. */
  machineSignIns: MachineSignIns;
  /** The accounts of the CLIs on a machine, switched from its page. */
  machineAccountSignIns: MachineAccountSignIns;
  /** Finish setup of the remote VMs, through the server. */
  remoteVmSetup: RemoteVmSetup;
  /** Virtual machines on this Mac (Hosted) and preparing the Mac for them. */
  hostedPreparation: HostedPreparation;
  hostedMachines: HostedMachines;
  cloudRunSetupSession: CloudRunSetupSession;
  hubClient: HubClient | undefined;
  /** The plan usage rings: this computer's CLI accounts and the machines' through the server. */
  planUsageLink: PlanUsageLink;
  /** Virtual machines' starts waiting for confirmation, and their copies' events. */
  machineStartsWatch: MachineStartsWatch;
  hubRosterPublish: Promise<void> | undefined;
  hubRosterAgain: boolean;
  hubRosterRetry: ReturnType<typeof setTimeout> | undefined;
  hubRosterRetryMs: number;
  hubOwnerConfirmed: boolean;
  artifactStore: ArtifactStore;
  artifactService: ArtifactClient;
  memoryMirror: MemoryMirror;
  /** Tasks and boards on the User's server, and the windows told of changes. */
  desktopTasks: DesktopTasks;
  /** Open tasks' plan and live state kept current from this computer's chats. */
  taskSync: import("../services/taskSync").TaskSync;
  cliMemorySync: CliMemorySync;
  serverChatLink: ServerChatLink;
  /** Members' urgent alerts its server has not taken yet (their cards here). */
  urgentAlertOutbox?: import("../services/urgentAlertTools").UrgentAlertOutbox;
  serverChatLinkStarted: boolean;
  lastNewChatOptions: import("../../shared/hubProtocol").HubNewChatOptions | undefined;
  hubMemberRulesPublisher: HubMemberRulesPublisher;
  hubPhonePublisher: HubPhonePublisher;
  hubPhoneRosterTimer: ReturnType<typeof setTimeout> | undefined;
  hubFeedReadsCache: { at: number; value?: Map<string, string> };
  hubProgramUpdateTimer: ReturnType<typeof setTimeout> | undefined;
  hubProgramUpdateTries: Map<string, number>;
  hubProgramUpdatingBeforeOpening: boolean;
  hubInstaller: HubInstaller;
  serverAddressCheck: import("../services/serverAddressCheck").ServerAddressCheck;
  speechToTextService: SpeechToTextService;
  markMachineLinkReady: () => void;
  machineLinkReady: Promise<void>;
  cloudRunAwsService: CloudRunAwsService;
  awsWorkerSetupService: AwsWorkerSetupService;
  machineInactivityQuestions: MachineInactivityQuestions;
  /** The agent setup for machines that take it through the server. */
  machineAgentSetup: MachineAgentSetupPublisher;
  machineInstallerService: MachineInstallerService;
  evaluateMachineUpdates: (() => void) | undefined;
  /** The desktop's own update: the sidebar's Update button and the Beta
   *  updates switch reach it here; undefined until the updater starts. */
  appUpdates: DesktopAppUpdates | undefined;
  retryMachineUpdate: ((machineId: string) => Promise<void>) | undefined;
  cloudRunPreparation: CloudRunPreparationService;
  machinePowerHandoffService: MachinePowerHandoffService;
  scriptsUpdatedTimer: ReturnType<typeof setTimeout> | undefined;
  scriptService: ScriptService;
  scriptHub: ScriptHub;
  scriptMoves: ScriptMoves;
  scriptsRefresh: Set<string> | undefined;
  scriptsBroadcastSeq: number;
  avatarStudioService: AvatarStudioService;
  dispatchArtifactTool: ArtifactToolDispatcher;
  runtimeIdentity: Promise<{ runtimeId: string; pid: number; startedAt: string }> | undefined;
  cardAppliers: Promise<ChatCardAppliers> | undefined;
  activeReviews: Map<string, AbortController>;
  activeChatCreations: Set<AbortController>;
  askToQuitOverRunningCommands: (commands: Array<string | null> | undefined, by: "quit" | "restart") => QuitQuestion;
  quitCancelTimer: NodeJS.Timeout | undefined;
  quitCleanupRun: Promise<void> | undefined;
  mainWindowLetGoByQuit: BrowserWindow | undefined;
  /** The app was opened again while it quits (macOS): it opens once the quit
   *  has ended, or shows its window when the quit does not happen. */
  launchDuringQuit: SecondLaunch | undefined;
  /** When the composer drafts' last write before a close, quit or update
   *  stops being waited for (flushRendererFileEdits). */
  composerDraftsDeadline: number | undefined;
  /** The app's data was deleted while it ran: it quits (vanishedDatabase.ts). */
  dataVanished: "profile" | "file" | undefined;
}

export function createDesktopApp(): DesktopApp {
  return { chatWindowUpdates: new ChatWindowUpdates() } as DesktopApp;
}
