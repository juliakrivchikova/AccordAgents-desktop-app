import type { ChatCommentsRequest, ChatCommentsResult } from "./chatComments";
import type { WindowAppearanceSync } from "../appearance";
import type { AppLanguage } from "../language";
import type { AgentsAfterRestart, CutMember } from "../cutMembers";
import type { CreateTerminalRequest, TerminalHostStateEvent, TerminalListResult, TerminalSummary } from "../terminal";
import type { BrowserChatState, BrowserCommand, BrowserDevServers, BrowserEvent, BrowserPreferences, BrowserPreferencesUpdate, BrowserServerCommand, BrowserShow, BrowserSlot, BrowserStill } from "../browser";
import type { MachinePageAsk, MachinePageEvent } from "../pageView";
import type {
  CreateMachineRequest, CreateMachineResult, MachineEnrollmentRequest, MachineListResult, MachineTrustedDevicesResult,
  SaveTrustedDeviceRequest, RemoveMachineRequest, MachineInactivityQuestion, AnswerMachineInactivityRequest
} from "../machineLink";
import type { MachineInstallRecord, MachineInstallSnapshot } from "../machineInstall";
import type { AvatarStudioTurnRequest, AvatarStudioTurnResult, ReadCustomAvatarResult, SaveCustomAvatarRequest } from "../avatarStudio";
import type {
  AgentEnvironmentSnapshot, DeleteAgentEnvironmentVariableRequest, SaveAgentEnvironmentVariableRequest
} from "./agentEnvironment";
import type { AgentDetectionRequest, AgentHealth, CliSignInKind, CliSignInState } from "./agents";
import type {
  ArtifactDiffResult, ArtifactDraftContent, ArtifactDraftSummary, ArtifactDraftView, ArtifactReadResult, ArtifactResult,
  ArtifactSummary, ArtifactsUpdatedEvent, CollectingArtifactReadResult, CreateArtifactRequest, DiffArtifactRequest,
  AddArtifactFileInput, AddedArtifactFile, RemoveArtifactFileRequest,
  ListArtifactDraftsRequest, ListArtifactsRequest, LockArtifactTextRequest, PublishArtifactRequest, PublishedArtifactReadResult, ReadArtifactDraftRequest,
  ReadArtifactRequest, RenameArtifactRequest, ReplaceArtifactDraftRequest, ReviseArtifactRequest, RewordArtifactRequest, SaveArtifactDraftRequest,
  SetArtifactArchivedRequest, SignArtifactRequest, SubmitArtifactDraftRequest, UndoArtifactLockRequest, UnlockArtifactTextRequest, UpdateArtifactAccessRequest,
  UpdateArtifactDraftRosterRequest, WithdrawArtifactDraftRequest
} from "./artifacts";
import type {
  AnswerDecisionRequest, DecidePaperChangeRequest, DeclinePaperSignatureRequest, PaperViewRequest, PublishPaperRequest, SetPaperSignableRequest
} from "./papers";
import type { OpenPaperRequest, PaperChat, PapersInWindows, PaperTabsChange, PaperWindowState } from "./paperWindows";
import type {
  AwsDiskChangeResult, AwsDiskChosenWork, AwsDiskCleanCategory, AwsDiskListing, AwsDiskReport, AwsInstanceProjectProgress,
  AwsInstanceProjects
} from "./awsDisk";
import type {
  AwsWorkerOperationSnapshot, AwsWorkerStartRequest, AwsWorkerStartResult, AwsWorkerStatus, ConnectAwsWorkerRequest,
  SetAwsAutoStopRequest
} from "./awsWorker";
import type {
  AddChatParticipantRequest, ChatPinState, ChatTitleState, CloseAccordCardRequest, CompactChatParticipantRequest,
  CreateChatConversationRequest, DeleteChatConversationRequest, DismissConversationWarningsRequest,
  DismissTurnFinishedNoteRequest, EditQueuedMessageRequest, EditQueuedMessageResult, ChatFeedPicture, ListChatAttachmentsRequest, ListChatAttachmentsResult, ListChatFeedPicturesRequest, ReadChatAttachmentRequest, ReadChatAttachmentResult, RemoveChatParticipantRequest,
  RenameChatConversationRequest, ResolveChatAttachmentPathRequest, ResolveChatAttachmentPathResult, RespondToChatAppToolApprovalRequest, RespondToChatChoiceRequest, RespondToChatMentionsRequest,
  RestartChatParticipantRequest, SendChatMessageRequest, SetChatArchivedRequest, SetChatPinnedRequest,
  StartChatAccordRequest, StartChatAccordResult, ToggleChatReactionRequest, UpdateChatParticipantRuntimeRequest
} from "./chatRequests";
import type { ChatProviderSwitchCheck, CheckChatProviderSwitchRequest, SwitchChatParticipantProviderRequest } from "./sessionTransfer";
import type { SubagentDefaultUpdate, UpdateChatSubagentProvidersRequest, UpdateChatSubagentProvidersResult } from "./subagentProviders";
import type { StopWaitingTaskRequest } from "./memberRequests";
import type { ChatSearchRequest, ChatSearchResponse } from "./chatSearch";
import type { CliImportListResult, CliImportRequest, CliImportResult } from "./cliImport";
import type {
  CloudRunsSettingsUpdate, CloudRunWorkerDoctorReport, CloudRunWorkerSetupProgress
} from "./cloudRuns";
import type {
  ChatPromptSuggestion, ChatPromptSuggestionsUpdate, ChatRunningMessageTarget, Conversation, ConversationMessagePage,
  ConversationMessagePageRequest, ConversationOpenResult, ConversationSummary, ConversationUpdate
} from "./conversations";
import type {
  FileOpenTargets, FilePreview, FilePreviewChangedEvent, InspectLocalFileRequest, InspectLocalFileResult, OpenLocalFileRequest,
  OpenLocalFileResult, ReadFilePreviewRequest, RepoFileOpenAction, UnsavedFileEdit,
  WriteFilePreviewRequest, WriteFilePreviewResult
} from "./files";
import type { ChatBackgroundTask, ChatBackgroundTasksEvent, Given } from "./messages";
import type {
  OpenLocalFolderRequest, OpenLocalFolderResult, ProjectTreeCloseRequest, ProjectTreeEvent, ProjectTreeFilterRequest,
  ProjectTreeFilterResult, ProjectTreeGitState, ProjectTreeIgnoredRequest, ProjectTreeListing, ProjectTreeListRequest
} from "./projectTree";
import type { CreatePhoneInviteRequest, CreatePhoneInviteResult, RevokePhoneInviteResult } from "./phoneInvites";
import type { ChatProviderKind, CliProviderHostUpdate, ProviderKind, ProviderModelCatalog, ProviderSettingsUpdate } from "./providers";
import type {
  GitDiffRequest, GitDiffResult, GitRepoInfo, GitSwitchBranchRequest, RepoFileSearchRequest, RepoFileSearchResult
} from "./repositories";
import type { ListChatPullRequestsRequest, ListChatPullRequestsResult } from "./pullRequests";
import type { StartReviewResult } from "./reviews";
import type { ChatBehaviorRuleConfigUpdate, ChatParticipantConfigUpdate, ChatRoleConfigUpdate, ChatSavedPromptConfigUpdate } from "./roles";
import type { AppSettings, ChatPromptContextSettings, ClaudeChromeSetting, NewChatDefaultsUpdate } from "./settings";
import type {
  PluginListRequest, PluginListResult, UserSkillDiagnostics, UserSkillDiagnosticsRequest, UserSkillListRequest,
  UserSkillListResult, UserSkillSearchRequest, UserSkillSearchResult
} from "./skills";
import type { AppUpdateState } from "./appUpdate";
import type { DisableSpeechToTextRequest, SetSpeechModelRequest, SpeechToTextState, TranscribeSpeechRequest, TranscribeSpeechResult } from "./speechToText";

export interface CancelReviewOptions {
  /** True when stopping the member (composer Stop, member panel Stop, Stop all)
   *  rather than taking one waiting message back by its ×. */
  memberStop?: boolean;
}

export interface AppBridge {
  getAppVersion(): Promise<string>;
  /** Whether the window is in full screen, where macOS hides its traffic lights. */
  isFullScreen(): Promise<boolean>;
  onFullScreenChanged(callback: (fullScreen: boolean) => void): () => void;
  /** Whether the app's window shows what needs room beside the chat: it is then at least as wide as that asks. */
  setWindowNeedsRoom(needed: boolean): void;
  /** The downloaded update the sidebar's Update button offers. */
  getAppUpdateState(): Promise<AppUpdateState>;
  onAppUpdateState(callback: (state: AppUpdateState) => void): () => void;
  /** The Update button: restarts into the newest release, asking first when
   *  members are working. Resolves once the restart is under way or set to
   *  wait, or the question went unanswered. */
  restartToUpdate(): Promise<void>;
  openExternal(url: string): Promise<void>;
  inspectLocalFile(request: InspectLocalFileRequest): Promise<InspectLocalFileResult>;
  openLocalFile(request: OpenLocalFileRequest): Promise<OpenLocalFileResult>;
  /** A folder of the chat's project in an editor, the file manager, or shown in its parent. */
  openLocalFolder(request: OpenLocalFolderRequest): Promise<OpenLocalFolderResult>;
  listFileOpenTargets(): Promise<FileOpenTargets>;
  /** One folder of the chat's project (the side panel's project files); with `watch`, kept open until closed. */
  listProjectTree(request: ProjectTreeListRequest): Promise<ProjectTreeListing>;
  closeProjectTreeFolder(request: ProjectTreeCloseRequest): Promise<void>;
  /** The tree of this project (its real path) closed: every folder, watch and list of it is let go. */
  closeProjectTree(root: string): Promise<void>;
  /** Open folders are read again and git asked again (the window came back). */
  refreshProjectTree(conversationId: string): Promise<void>;
  readProjectTreeGit(conversationId: string): Promise<ProjectTreeGitState>;
  /** Which of a folder's entries git ignores. */
  readProjectTreeIgnored(request: ProjectTreeIgnoredRequest): Promise<string[]>;
  filterProjectTree(request: ProjectTreeFilterRequest): Promise<ProjectTreeFilterResult>;
  onProjectTreeChanged(callback: (event: ProjectTreeEvent) => void): () => void;
  setRepoFileOpenPreference(action: RepoFileOpenAction | null): Promise<AppSettings>;
  readFilePreview(request: ReadFilePreviewRequest): Promise<FilePreview>;
  readVisualization(file: string): Promise<string | null>;
  writeFilePreview(request: WriteFilePreviewRequest): Promise<WriteFilePreviewResult>;
  watchFilePreview(request: ReadFilePreviewRequest): Promise<void>;
  unwatchFilePreview(realPath: string): Promise<void>;
  /** Releases the protocol tokens of a file the panel no longer shows. */
  releaseFilePreview(realPath: string): Promise<void>;
  onFilePreviewChanged(callback: (event: FilePreviewChangedEvent) => void): () => void;
  saveUnsavedFileEdit(edit: UnsavedFileEdit): Promise<void>;
  clearUnsavedFileEdit(realPath: string): Promise<void>;
  listUnsavedFileEdits(): Promise<UnsavedFileEdit[]>;
  /** The composer's unsent drafts, kept in the profile (main/services/composerDrafts.ts). */
  /** An Electron 31 window passes what its IndexedDB holds. */
  loadComposerDrafts(browser?: import("./composerDrafts").BrowserDraftSnapshot, page?: string): Promise<import("./composerDrafts").LoadedComposerDrafts>;
  /** Resolves with the drafts that could not be written. */
  writeComposerDrafts(writes: import("./composerDrafts").ComposerDraftWrite[], page?: string): Promise<string[]>;
  /** A closing window's last changes, sent without waiting for an answer. */
  writeComposerDraftsOnClose(writes: import("./composerDrafts").ComposerDraftWrite[], page?: string): void;
  /** The saved drafts, for a window opened beside the app's, whose start settled them. */
  readComposerDrafts(): Promise<import("./composerDrafts").ComposerDraftEntry[]>;
  /** What is typed in this window, for the others that show it. */
  shareComposerDraft(draft: import("./composerDrafts").SharedDraft): void;
  onComposerDraftShared(callback: (draft: import("./composerDrafts").SharedDraft) => void): () => void;
  /** The main process asks the window to save every open panel file before it closes or quits. */
  onFlushFileEdits(callback: (requestId: string) => void): () => void;
  fileEditsFlushed(requestId: string): void;
  /** The close, quit or update the window saved for (onFlushFileEdits) did not happen. */
  onFileEditsFlushCancelled(callback: (requestId: string) => void): () => void;
  setBetaUpdates(enabled: boolean): Promise<AppSettings>;
  setLanguage(language: AppLanguage): Promise<AppSettings>;
  onLanguageChanged(callback: (language: AppLanguage) => void): () => void;
  setAgentsAfterRestart(choice: AgentsAfterRestart): Promise<AppSettings>;
  /** The members whose work the app's last end cut and the User has not
   *  decided on: once the app runs (CutMembers). */
  cutMembers(): Promise<CutMember[]>;
  /** Her answer for all of them; returns those that could not go on. */
  answerCutMembers(restart: boolean): Promise<CutMember[]>;
  /** There may be more of them: a quit that did not happen cut their work. */
  onCutMembersChanged(callback: () => void): () => void;
  /** Off takes effect at once; on applies from the next launch. */
  setCrashReports(enabled: boolean): Promise<AppSettings>;
  /** Settings → General → Claude reports progress every minute
   *  (shared/claudeSilentTurnReminder.ts). */
  setClaudeSilentTurnReminderEveryMinute(enabled: boolean): Promise<AppSettings>;
  dismissCrashReportsNotice(): Promise<AppSettings>;
  /** Whether this window was opened with reports running, so the renderer
   *  starts its half of the SDK only then. */
  readonly crashReportsActive: boolean;
  /** Which screen the window shows (windowScreenName), for a crash report;
   *  sent only while reports are on. */
  reportWindowScreen(screen: string): void;
  /** Sync Electron nativeTheme and BrowserWindow backgroundColor with the active appearance. */
  setWindowAppearance(appearance: WindowAppearanceSync): void;
  setCliAgentRunTimeoutMs(timeoutMs: number): Promise<AppSettings>;
  setChatParticipantRequestMaxDepth(maxDepth: number): Promise<AppSettings>;
  setChatParticipantRequestPromptMaxChars(maxChars: number): Promise<AppSettings>;
  setChatAutoWatchWakeLimit(limit: number): Promise<AppSettings>;
  setChatPromptContext(settings: ChatPromptContextSettings): Promise<AppSettings>;
  saveCloudRunsSettings(update: CloudRunsSettingsUpdate): Promise<AppSettings>;
  /** The checks of this computer's machine on the AWS instance. */
  diagnoseCloudRunWorker(): Promise<CloudRunWorkerDoctorReport>;
  /** Installs what is missing there; it signs nobody in (Accounts does). */
  setupCloudRunWorker(): Promise<CloudRunWorkerDoctorReport>;
  getCloudRunSetupProgress(): Promise<CloudRunWorkerSetupProgress | null>;
  submitCloudRunAuthCode(request: { requestId: string; code: string }): Promise<void>;
  cancelCloudRunAuth(requestId: string): Promise<void>;
  isCloudRunAuthActive(requestId: string): Promise<boolean>;
  onCloudRunSetupProgress(callback: (progress: CloudRunWorkerSetupProgress) => void): () => void;
  getAwsWorkerBootstrapCommand(region: string, recoveryOperationId?: string): Promise<string>;
  connectAwsWorker(request: ConnectAwsWorkerRequest): Promise<AwsWorkerStatus>;
  startAwsWorker(request: AwsWorkerStartRequest): Promise<AwsWorkerStartResult>;
  onAwsWorkerProgress(callback: (progress: AwsWorkerOperationSnapshot) => void): () => void;
  getAwsWorkerStatus(): Promise<AwsWorkerStatus>;
  /** The automatic-stop switch; returns the status it leads to. */
  setAwsAutoStop(request: SetAwsAutoStopRequest): Promise<AwsWorkerStatus>;
  /** Sets the program on the instance's cloud machine up again, the way
   *  choosing Cloud run does, so it can stop the instance by itself. */
  reconnectAwsMachine(machineId?: string): Promise<AwsWorkerStatus>;
  /** The running instance's disk, measured on it (a slow, low-priority pass)
   *  or the last measurement when it is recent; never starts the instance. */
  getAwsInstanceDisk(options?: { refresh?: boolean }): Promise<AwsDiskReport>;
  cleanAwsInstanceDisk(category: AwsDiskCleanCategory): Promise<AwsDiskChangeResult>;
  /** A folder on the instance, largest first. "@runs" and "@mirrors" name the
   *  cloud run files and the project copies; nothing means the home folder. */
  listAwsInstanceFiles(path?: string): Promise<AwsDiskListing>;
  /** Removes only what the instance itself confirms is safe at that moment.
   *  `withWork` names the chosen project copies the User deletes with their
   *  members' work, with the kinds of work she saw on each; a copy that
   *  holds any other kind by then stays. */
  deleteAwsInstanceFiles(paths: string[], options?: { withWork?: AwsDiskChosenWork }): Promise<AwsDiskChangeResult>;
  /** Settings → Machines → AWS instance → Projects: the project copies on the instance and this
   *  computer's projects that could be added. */
  listAwsInstanceProjects(): Promise<AwsInstanceProjects>;
  /** Copies one of this computer's projects to the instance; resolves when
   *  the copy is there. A copy already there is kept as it is. */
  addAwsInstanceProject(localPath: string): Promise<void>;
  /** Stops a copy `addAwsInstanceProject` is making; nothing half-copied stays. */
  cancelAwsInstanceProjectAdd(localPath: string): Promise<void>;
  onAwsInstanceProjectProgress(callback: (progress: AwsInstanceProjectProgress) => void): () => void;
  stopAwsWorker(): Promise<AwsWorkerStatus>;
  deleteAwsWorker(): Promise<AwsWorkerStatus>;
  getAgentEnvironment(): Promise<AgentEnvironmentSnapshot>;
  saveAgentEnvironmentVariable(request: SaveAgentEnvironmentVariableRequest): Promise<AgentEnvironmentSnapshot>;
  deleteAgentEnvironmentVariable(request: DeleteAgentEnvironmentVariableRequest): Promise<AgentEnvironmentSnapshot>;
  /** Reads this computer's variables again and brings the automatic ones in step. */
  refreshAgentEnvironment(): Promise<AgentEnvironmentSnapshot>;
  saveCliProviderHost(update: CliProviderHostUpdate): Promise<AppSettings>;
  deleteCliProviderHost(id: string): Promise<AppSettings>;
  getSettings(): Promise<AppSettings>;
  setAssistantProviderKind(kind: ChatProviderKind): Promise<AppSettings>;
  setNewChatDefaults(update: NewChatDefaultsUpdate): Promise<AppSettings>;
  setSubagentDefault(update: SubagentDefaultUpdate): Promise<AppSettings>;
  updateProviderSettings(update: ProviderSettingsUpdate): Promise<AppSettings>;
  saveChatRoleConfig(update: ChatRoleConfigUpdate): Promise<AppSettings>;
  archiveChatRoleConfig(id: string): Promise<AppSettings>;
  saveChatBehaviorRuleConfig(update: ChatBehaviorRuleConfigUpdate): Promise<AppSettings>;
  deleteChatBehaviorRuleConfig(id: string): Promise<AppSettings>;
  saveChatSavedPromptConfig(update: ChatSavedPromptConfigUpdate): Promise<AppSettings>;
  deleteChatSavedPromptConfig(id: string): Promise<AppSettings>;
  saveChatParticipantConfig(update: ChatParticipantConfigUpdate): Promise<AppSettings>;
  runAvatarStudioTurn(request: AvatarStudioTurnRequest): Promise<AvatarStudioTurnResult>;
  cancelAvatarStudioTurn(studioId: string): Promise<void>;
  closeAvatarStudio(studioId: string): Promise<void>;
  saveCustomAvatar(request: SaveCustomAvatarRequest): Promise<AppSettings>;
  readCustomAvatar(id: string): Promise<ReadCustomAvatarResult>;
  deleteChatParticipantConfig(id: string): Promise<AppSettings>;
  updateLastRepoPath(repoPath: string): Promise<AppSettings>;
  /** `hostId`: list the models of a member on that added provider when its
   *  CLI's list depends on the credential (Antigravity on a Gemini API key). */
  listProviderModels(kind: ProviderKind, hostId?: string): Promise<ProviderModelCatalog>;
  detectAgents(request?: AgentDetectionRequest): Promise<AgentHealth[]>;
  /** Runs the CLI's own sign-in on this computer (`claude auth login`,
   *  `codex login`); a second start while one runs returns that one. */
  startCliSignIn(kind: CliSignInKind): Promise<CliSignInState>;
  listCliSignIns(): Promise<CliSignInState[]>;
  submitCliSignInCode(request: { requestId: string; code: string }): Promise<void>;
  cancelCliSignIn(requestId: string): Promise<void>;
  onCliSignInUpdated(callback: (state: CliSignInState) => void): () => void;
  openTerminal(): Promise<void>;
  /** The terminal panel. Output and input go over a MessagePort the window
   *  gets after connectTerminals(); these only manage the terminals. */
  listTerminals(): Promise<TerminalListResult>;
  createTerminal(request?: CreateTerminalRequest): Promise<TerminalSummary>;
  killTerminal(terminalId: string): Promise<void>;
  connectTerminals(): Promise<boolean>;
  restartTerminals(): Promise<TerminalListResult>;
  terminalWorkspaceRoot(repoPath?: string): Promise<string | null>;
  /** The path of a file dropped on a terminal ("" when it has none). */
  terminalPathForFile(file: unknown): string;
  onTerminalHostState(callback: (event: TerminalHostStateEvent) => void): () => void;
  /** The browser in a chat's right panel (shared/browser.ts). Its pages are
   *  drawn by the main process, over the slot the panel reports. */
  browserState(conversationId: string): Promise<BrowserChatState>;
  browserCommand(conversationId: string, command: BrowserCommand): Promise<void>;
  setBrowserSlot(slot?: BrowserSlot): Promise<void>;
  browserStill(conversationId: string): Promise<BrowserStill | undefined>;
  /** The picture of a page this chat opened, for its card. */
  browserPicture(conversationId: string, url: string): Promise<string | undefined>;
  /** `machineId`: of the project's copy on that machine. */
  browserServers(conversationId: string, machineId?: string): Promise<BrowserDevServers>;
  browserServerCommand(conversationId: string, command: BrowserServerCommand, machineId?: string): Promise<void>;
  browserPreferences(): Promise<BrowserPreferences>;
  updateBrowserPreferences(update: BrowserPreferencesUpdate): Promise<BrowserPreferences>;
  /** `machineId`: of the browser there. */
  clearBrowserData(machineId?: string): Promise<void>;
  /** The chats members opened pages in whose panel did not come up yet. */
  browserShows(): Promise<BrowserShow[]>;
  /** The chat's panel came up, or has nothing left to show. */
  browserShown(conversationId: string): Promise<void>;
  /** The machines that have a browser of their own. */
  browserMachines(): Promise<string[]>;
  /** What the User does on the page of a machine's tab, and its live picture (shared/pageView.ts). */
  /** `files`: the File objects she dropped. */
  askMachinePage(tabId: string, ask: MachinePageAsk, files?: unknown[]): Promise<void>;
  onMachinePageEvent(callback: (event: MachinePageEvent) => void): () => void;
  onBrowserEvent(callback: (event: BrowserEvent) => void): () => void;
  selectRepoDirectory(): Promise<string | undefined>;
  inspectRepo(repoPath: string): Promise<GitRepoInfo>;
  /** Switches a folder to one of its own branches (`git switch`); rejects
   *  with git's words when it refuses. Returns the folder as it is after. */
  switchGitBranch(request: GitSwitchBranchRequest): Promise<GitRepoInfo>;
  getDiff(request: GitDiffRequest): Promise<GitDiffResult>;
  listChatPullRequests(request: ListChatPullRequestsRequest): Promise<ListChatPullRequestsResult>;
  searchRepoFiles(request: RepoFileSearchRequest): Promise<RepoFileSearchResult[]>;
  searchUserSkills(request: UserSkillSearchRequest): Promise<UserSkillSearchResult>;
  getUserSkillDiagnostics(request?: UserSkillDiagnosticsRequest): Promise<UserSkillDiagnostics>;
  listUserSkills(request?: UserSkillListRequest): Promise<UserSkillListResult>;
  listPlugins(request?: PluginListRequest): Promise<PluginListResult>;
  refreshPlugins(request?: PluginListRequest): Promise<PluginListResult>;
  installPlugin(request: import("./skills").PluginInstallRequest): Promise<import("./skills").PluginChangeResult>;
  removePlugin(request: import("./skills").PluginRemoveRequest): Promise<import("./skills").PluginChangeResult>;
  /** Where plugins stand changed (installed here, or a machine reported). */
  onPluginsChanged(callback: () => void): () => void;
  listConversations(): Promise<ConversationSummary[]>;
  searchChats(request: ChatSearchRequest): Promise<ChatSearchResponse>;
  /** The User's own CLI threads on this computer (docs/design/cli-import/plan.md). */
  listCliImportThreads(): Promise<CliImportListResult>;
  /** Each thread as a chat that goes on in its CLI session; a thread a chat
   *  already holds is not imported again (that chat is returned). */
  importCliThreads(request: CliImportRequest): Promise<CliImportResult>;
  getConversation(id: string): Promise<Conversation | undefined>;
  openConversation(id: string, limit?: number, selectWindow?: boolean): Promise<ConversationOpenResult | undefined>;
  /** A history merge that the selected chat accepted. Omit the neighbour for isolated delta insertions. */
  acknowledgeConversationPage?(id: string, messageIds: string[], nextMessageId?: string | null): void;
  listConversationMessages(request: ConversationMessagePageRequest): Promise<ConversationMessagePage>;
  /** The member's message that is in progress right now, searched in the
   *  whole chat (an open chat holds only its latest page). */
  findRunningParticipantMessage(conversationId: string, participantId: string): Promise<ChatRunningMessageTarget | undefined>;
  /** Newest reply in the whole chat with recorded file changes (may be off-page). */
  findLatestFileChangesMessage(conversationId: string): Promise<import("./messages").ChatMessage | undefined>;
  createChatConversation(request: CreateChatConversationRequest): Promise<StartReviewResult>;
  renameChatConversation(request: RenameChatConversationRequest): Promise<ChatTitleState | undefined>;
  setChatArchived(request: SetChatArchivedRequest): Promise<Conversation | undefined>;
  /** The User's Stop of a member that waits, its turn over, on requests it
   *  made answering a task; without a member, every such task of the chat
   *  (Stop all). */
  stopWaitingTask(request: StopWaitingTaskRequest): Promise<void>;
  setChatPinned(request: SetChatPinnedRequest): Promise<ChatPinState | undefined>;
  deleteChatConversation(request: DeleteChatConversationRequest): Promise<boolean>;
  startChatAccord(request: StartChatAccordRequest): Promise<StartChatAccordResult>;
  dismissConversationWarnings(request: DismissConversationWarningsRequest): Promise<Conversation | undefined>;
  addChatParticipant(request: AddChatParticipantRequest): Promise<Conversation | undefined>;
  updateChatParticipantRuntime(request: UpdateChatParticipantRuntimeRequest): Promise<Conversation | undefined>;
  /** What each provider and model would be for a member's session now (docs/design/provider-switch). */
  checkChatProviderSwitch(request: CheckChatProviderSwitchRequest): Promise<ChatProviderSwitchCheck>;
  /** Moves a member's session to another provider and model. */
  switchChatParticipantProvider(request: SwitchChatParticipantProviderRequest): Promise<Conversation | undefined>;
  /** A change to the chat's Agents list (side panel), for this chat only. */
  updateChatSubagentProviders(request: UpdateChatSubagentProvidersRequest): Promise<UpdateChatSubagentProvidersResult>;
  removeChatParticipant(request: RemoveChatParticipantRequest): Promise<Conversation | undefined>;
  compactChatParticipant(request: CompactChatParticipantRequest): Promise<StartReviewResult>;
  getClaudeChromeSetting(): Promise<ClaudeChromeSetting>;
  setClaudeChromeEnabledByDefault(enabled: boolean): Promise<ClaudeChromeSetting>;
  /** The chat itself arrives as a snapshot update; nothing is returned, so a
   *  large chat is not sent twice. */
  restartChatParticipant(request: RestartChatParticipantRequest): Promise<void>;
  sendChatMessage(request: SendChatMessageRequest): Promise<StartReviewResult>;
  chatImagePreviewUrl(request: ReadChatAttachmentRequest): Promise<string>;
  readChatAttachment(request: ReadChatAttachmentRequest): Promise<ReadChatAttachmentResult>;
  resolveChatAttachmentPath(request: ResolveChatAttachmentPathRequest): Promise<ResolveChatAttachmentPathResult>;
  listChatAttachments(request: ListChatAttachmentsRequest): Promise<ListChatAttachmentsResult>;
  listChatFeedPictures(request: ListChatFeedPicturesRequest): Promise<ChatFeedPicture[]>;
  toggleChatReaction(request: ToggleChatReactionRequest): Promise<Conversation | undefined>;
  dismissTurnFinishedNote(request: DismissTurnFinishedNoteRequest): Promise<void>;
  editQueuedMessage(request: EditQueuedMessageRequest): Promise<EditQueuedMessageResult>;
  /** The User's comments on files and changes: the batch, and sending. */
  chatComments(request: ChatCommentsRequest): Promise<ChatCommentsResult>;
  closeAccordCard(request: CloseAccordCardRequest): Promise<void>;
  respondToChatMentions(request: RespondToChatMentionsRequest): Promise<StartReviewResult>;
  respondToChatChoice(request: RespondToChatChoiceRequest): Promise<StartReviewResult>;
  respondToChatAppToolApproval(request: RespondToChatAppToolApprovalRequest): Promise<Conversation | undefined>;
  /** A one-time code a phone pairs with the User's server by. */
  createPhoneInvite(request?: CreatePhoneInviteRequest): Promise<CreatePhoneInviteResult>;
  /** Revokes a phone code: unused, it stops working; used, its phone is removed. */
  revokePhoneInvite(request: { inviteId: string }): Promise<RevokePhoneInviteResult>;
  /** The User's own hub: what is set up, the command that creates its server,
   *  and the installation from the line that command prints. */
  getHubSetupState(): Promise<import("../hubSetup").HubSetupState>;
  /** Urgent alerts on the User's server: Settings → Alerts, and closing an
   *  alert's card (shared/urgentAlerts.ts). */
  urgentAlertRequest(request: import("../urgentAlerts").UrgentAlertUserRequest): Promise<import("../urgentAlerts").HubAlertResult<unknown>>;
  /** Settings → Alerts → Add to contacts: opens a contact card for the number
   *  alert calls come from (shared/alertCallContact.ts) with the system. */
  openAlertCallContact(): Promise<import("../alertCallContactText").OpenAlertCallContactResult>;
  /** Settings → Alerts → Save logo: the same picture as a PNG, where she chooses. */
  saveAlertCallLogo(): Promise<import("../alertCallContactText").SaveAlertCallLogoResult>;
  getHubSetupCommand(request: import("../hubSetup").HubSetupCommandRequest): Promise<import("../hubSetup").HubSetupCommandResult>;
  installHub(request: import("../hubSetup").HubInstallRequest): Promise<import("../hubSetup").HubSetupState>;
  onHubSetupProgress(callback: (state: import("../hubSetup").HubSetupState) => void): () => void;
  /** Speech to text: dictation recognized on this computer by a downloaded
   *  speech model. Off until the User turns it on in General settings. */
  getSpeechToTextState(): Promise<SpeechToTextState>;
  /** Turns it on and downloads the model, or resumes an interrupted download. */
  enableSpeechToText(): Promise<SpeechToTextState>;
  /** Stops a download in progress and removes what was downloaded; turns it
   *  off unless another model was working meanwhile. */
  cancelSpeechToTextDownload(): Promise<SpeechToTextState>;
  disableSpeechToText(request: DisableSpeechToTextRequest): Promise<SpeechToTextState>;
  /** Changes the speech model; the one in use works until the other is here. */
  setSpeechToTextModel(request: SetSpeechModelRequest): Promise<SpeechToTextState>;
  /** The key held to dictate while the app is in front. */
  setSpeechToTextHoldKey(holdKey: import("../speechToText").SpeechHoldKey): Promise<SpeechToTextState>;
  /** Starts loading the speech model as she begins to dictate; returns at once. */
  prepareSpeechToText(): Promise<void>;
  /** Recognizes one recording, or one piece of a long one (16 kHz mono
   *  16-bit WAV), optionally given the text before it and its language. */
  transcribeSpeech(request: TranscribeSpeechRequest): Promise<TranscribeSpeechResult>;
  /** Asks the system for the microphone; false when it is refused or off. */
  requestMicrophoneAccess(): Promise<boolean>;
  onSpeechToTextState(callback: (state: SpeechToTextState) => void): () => void;
  cancelReview(runId: string, options?: CancelReviewOptions): Promise<void>;
  /** Send now on a message waiting behind the member's running reply `runId`
   *  (the CLI's send-now): the one waiting as `waitingRunId`, or every one. */
  sendNowChatRun(runId: string, waitingRunId?: string): Promise<void>;
  listArtifacts(request: ListArtifactsRequest): Promise<ArtifactResult<ArtifactSummary[]>>;
  readArtifact(request: ReadArtifactRequest): Promise<ArtifactResult<ArtifactReadResult>>;
  /** The id of the chat a paper was written in, by the paper's id alone. */
  artifactChat(artifactId: string): Promise<ArtifactResult<string>>;
  diffArtifactVersions(request: DiffArtifactRequest): Promise<ArtifactResult<ArtifactDiffResult>>;
  createArtifact(request: CreateArtifactRequest): Promise<ArtifactResult<ArtifactReadResult>>;
  /** Changed text that the User locked is saved once she confirmed that it is she. */
  reviseArtifact(request: ReviseArtifactRequest): Promise<ArtifactResult<ArtifactReadResult>>;
  /** The next version, with words the User changed where she reads them. */
  rewordArtifact(request: RewordArtifactRequest): Promise<ArtifactResult<ArtifactReadResult>>;
  renameArtifact(request: RenameArtifactRequest): Promise<ArtifactResult<ArtifactSummary>>;
  signArtifact(request: SignArtifactRequest): Promise<ArtifactResult<ArtifactSummary>>;
  updateArtifactAccess(request: UpdateArtifactAccessRequest): Promise<ArtifactResult<ArtifactSummary>>;
  setArtifactArchived(request: SetArtifactArchivedRequest): Promise<ArtifactResult<ArtifactSummary>>;
  lockArtifactText(request: LockArtifactTextRequest): Promise<ArtifactResult<ArtifactReadResult>>;
  /** After the User's finger or password; error "not_confirmed" without it. */
  unlockArtifactText(request: UnlockArtifactTextRequest): Promise<ArtifactResult<ArtifactReadResult>>;
  /** ⌘Z on a lock. One she took off stands again. One she set is taken off as above, but without her finger in the
   *  first minute; the locks it had joined stand again. */
  undoArtifactLock(request: UndoArtifactLockRequest): Promise<ArtifactResult<ArtifactReadResult>>;
  /** Error "server_unavailable": not confirmed, it may still arrive. */
  addArtifactFile(request: AddArtifactFileInput): Promise<ArtifactResult<AddedArtifactFile>>;
  removeArtifactFile(request: RemoveArtifactFileRequest): Promise<ArtifactResult<ArtifactReadResult>>;
  /** Saves a paper's file where the User says in the system's window. */
  saveArtifactFile(request: ReadChatAttachmentRequest): Promise<void>;
  /** The User read what was undone in her locked text (ArtifactSummary.restored). */
  artifactRestoredSeen(request: { conversationId: string; artifactId: string }): Promise<void>;
  listArtifactDrafts(request: ListArtifactDraftsRequest): Promise<ArtifactResult<ArtifactDraftView[]>>;
  readArtifactDraft(request: ReadArtifactDraftRequest): Promise<ArtifactResult<ArtifactDraftContent>>;
  saveArtifactDraft(request: SaveArtifactDraftRequest): Promise<ArtifactResult<ArtifactDraftContent>>;
  submitArtifactDraft(request: SubmitArtifactDraftRequest): Promise<ArtifactResult<ArtifactDraftContent>>;
  replaceArtifactDraft(request: ReplaceArtifactDraftRequest): Promise<ArtifactResult<ArtifactDraftContent>>;
  withdrawArtifactDraft(request: WithdrawArtifactDraftRequest): Promise<ArtifactResult<ArtifactDraftSummary>>;
  updateArtifactDraftRoster(request: UpdateArtifactDraftRosterRequest): Promise<ArtifactResult<CollectingArtifactReadResult>>;
  publishArtifact(request: PublishArtifactRequest): Promise<ArtifactResult<PublishedArtifactReadResult>>;
  /** Her pick on a question's card, kept in the paper at once; sent with chatComments. */
  answerPaperDecision(request: AnswerDecisionRequest): Promise<ArtifactResult<ArtifactReadResult>>;
  /** Publish with nothing to send; with something, chatComments does both. */
  publishPaper(request: PublishPaperRequest): Promise<ArtifactResult<ArtifactReadResult>>;
  setPaperSignable(request: SetPaperSignableRequest): Promise<ArtifactResult<ArtifactSummary>>;
  /** Not now, to a member's request for her signature. */
  declinePaperSignature(request: DeclinePaperSignatureRequest): Promise<ArtifactResult<ArtifactSummary>>;
  /** Accept or Decline, to a member's change of the Draft she has open. */
  decidePaperChange(request: DecidePaperChangeRequest): Promise<ArtifactResult<ArtifactReadResult>>;
  /** The Draft is on this window's screen, or its text is being edited there; told again every PAPER_VIEW_RENEW_MS, and once it ends. */
  paperView(request: PaperViewRequest): Promise<void>;
  onArtifactsUpdated(callback: (event: ArtifactsUpdatedEvent) => void): () => void;
  // Papers in windows of their own (paperWindows.ts).
  /** Opens it as a tab; one that stands in a window already is shown there. */
  openPaperWindow(request: OpenPaperRequest): Promise<void>;
  /** The tabs of this window; none where it is no window of papers. */
  getPaperWindow(): Promise<PaperWindowState | undefined>;
  onPaperWindow(callback: (state: PaperWindowState) => void): () => void;
  changePaperTabs(change: PaperTabsChange): void;
  /** The papers that stand in a window of their own. */
  getPapersInWindows(): Promise<PapersInWindows>;
  onPapersInWindows(callback: (papers: PapersInWindows) => void): () => void;
  /** None: the chat is gone. */
  getPaperChat(conversationId: string): Promise<PaperChat | undefined>;
  onPaperChat(callback: (chat: PaperChat) => void): () => void;
  // Scheduled scripts on this desktop.
  listScripts(): Promise<import("../scripts").ScheduledScriptSummary[]>;
  getScriptRevision(request: import("../scripts").GetScriptRevisionRequest): Promise<import("../scripts").ScriptRevisionContent>;
  getScriptRuns(request: import("../scripts").ScriptIdRequest): Promise<import("../scripts").ScriptRunRow[]>;
  setScriptSecret(request: import("../scripts").SetScriptSecretRequest): Promise<import("../scripts").ScheduledScriptSummary>;
  deleteScriptSecret(request: import("../scripts").DeleteScriptSecretRequest): Promise<import("../scripts").ScheduledScriptSummary>;
  setScriptEnabled(request: import("../scripts").SetScriptEnabledRequest): Promise<import("../scripts").ScheduledScriptSummary>;
  runScriptNow(request: import("../scripts").ScriptIdRequest): Promise<void>;
  deleteScript(request: import("../scripts").ScriptIdRequest): Promise<void>;
  releaseHeldScriptMessages(request: import("../scripts").ScriptIdRequest): Promise<void>;
  discardHeldScriptMessages(request: import("../scripts").ScriptIdRequest): Promise<void>;
  onScriptsUpdated(callback: (event: import("../scripts").ScriptsUpdatedEvent) => void): () => void;
  // Members' long-term memory on the User's server (Settings → Memory: look, assign scope and delete).
  listMemoryNotes(request: import("../memory").MemorySettingsListRequest): Promise<import("../memory").MemorySettingsListResult>;
  readMemoryNote(request: import("../memory").MemoryNoteIdRequest): Promise<import("../memory").MemoryResult<import("../memory").MemoryNote>>;
  setMemoryNoteScope(request: import("../memory").MemorySetScopeRequest): Promise<import("../memory").MemoryResult<import("../memory").MemoryNote>>;
  deleteMemoryNote(request: import("../memory").MemoryNoteIdRequest): Promise<import("../memory").MemoryResult<{ deleted: boolean }>>;
  setMemoryNoteFullContent(request: import("../memory").MemoryFullContentRequest): Promise<import("../memory").MemoryResult<import("../memory").MemoryNote>>;
  // Tasks and boards on the User's server (shared/tasks.ts), as the User.
  tasksRequest<T>(request: Given<import("../tasks").HubTasksRequest>): Promise<import("../tasks").TaskResult<T>>;
  getTasksState(): Promise<import("../tasks").TasksUpdatedEvent>;
  /** This window shows tasks (or stopped): changes are looked for more often. */
  watchTasks(watching: boolean): Promise<void>;
  onTasksUpdated(callback: (event: import("../tasks").TasksUpdatedEvent) => void): () => void;
  /** The task board window, opened (or brought forward) at a place. */
  openTasksBoard(target?: import("../tasks").TasksBoardTarget): Promise<void>;
  /** The board window: told where to go when it is opened again. */
  onTasksBoardTarget(callback: (target: import("../tasks").TasksBoardTarget) => void): () => void;
  /** From the board: the main window comes forward on a chat. False, and nothing moves, when this computer does not have it. */
  openTaskChat(target: import("../tasks").TaskChatTarget): Promise<boolean>;
  /** The main window: a chat the board asked for (also one asked for while
   *  it was opening). */
  onTaskChatOpen(callback: (target: import("../tasks").TaskChatTarget) => void): () => void;
  /** A machine's notice was clicked: Settings → Machines opens. */
  onMachinesNoticeOpened(callback: () => void): () => void;
  // Search by meaning (Settings → General): the User's OpenAI key, kept on her server.
  getSemanticSearchSettings(): Promise<import("../memory").SemanticSettingsResult>;
  setSemanticSearchKey(request: { key: string }): Promise<import("../memory").MemoryResult<import("../memory").SemanticSettingsView>>;
  removeSemanticSearchKey(): Promise<import("../memory").MemoryResult<import("../memory").SemanticSettingsView>>;
  // Machines transport: machines that host participants.
  listMachines(): Promise<MachineListResult>;
  /** This computer for Settings → Machines: its model, size and whether it can run virtual machines. */
  getThisMachine(): Promise<import("./thisMachine").ThisMachineInfo>;
  getCloudRunPreparation(request: Pick<import("../cloudRunPreparation").PrepareCloudRunRequest, "provider" | "instanceId">): Promise<import("../cloudRunPreparation").CloudRunPreparationState | undefined>;
  prepareCloudRun(request: import("../cloudRunPreparation").PrepareCloudRunRequest): Promise<import("../cloudRunPreparation").PrepareCloudRunResult>;
  onCloudRunPreparationProgress(callback: (snapshot: import("../cloudRunPreparation").CloudRunPreparationState) => void): () => void;
  createMachine(request: CreateMachineRequest): Promise<CreateMachineResult>;
  removeMachine(request: RemoveMachineRequest): Promise<MachineListResult>;
  machineEnrollment(request: MachineEnrollmentRequest): Promise<CreateMachineResult>;
  /** A Server link for a remote VM (Remote → Add machine → Remote VM). */
  createMachineInvite(): Promise<import("../machineLink").CreateMachineInviteResult>;
  /** Virtual machines on this Mac (Settings → Machines → Hosted). */
  getHostedMachines(): Promise<import("./hostedMachines").HostedMachinesView>;
  /** Prepares this Mac for machines once; the preparation that runs, if one does. */
  prepareHostedMac(): Promise<import("./hostedMachines").HostedPrepareSnapshot>;
  getHostedPreparation(): Promise<import("./hostedMachines").HostedPrepareSnapshot | undefined>;
  onHostedPrepareProgress(callback: (snapshot: import("./hostedMachines").HostedPrepareSnapshot) => void): () => void;
  /** A Server link checked with its server: whose it is, how long it works. */
  checkHostedLink(link: string): Promise<import("./hostedMachines").HostedLinkCheck>;
  /** What a new machine (no id) or this one may be given. */
  getHostedSizeLimits(vmId?: string): Promise<import("./hostedMachines").HostedSizeLimits>;
  createHostedMachine(request: import("./hostedMachines").CreateHostedVmRequest): Promise<import("./hostedMachines").HostedCreateSnapshot>;
  listHostedCreations(): Promise<import("./hostedMachines").HostedCreateSnapshot[]>;
  onHostedCreateProgress(callback: (snapshot: import("./hostedMachines").HostedCreateSnapshot) => void): () => void;
  resizeHostedMachine(request: import("./hostedMachines").ResizeHostedVmRequest): Promise<import("./hostedMachines").HostedMachinesView>;
  deleteHostedMachine(vmId: string): Promise<import("./hostedMachines").HostedMachinesView>;
  onHostedMachinesUpdated(callback: (view: import("./hostedMachines").HostedMachinesView) => void): () => void;
  /** A new AWS instance that joins the User's server by itself. */
  createAwsMachine(request: import("../machineLink").CreateAwsMachineRequest): Promise<import("../machineLink").CreateAwsMachineResult>;
  onMachinesUpdated(callback: (result: MachineListResult) => void): () => void;
  /** Virtual machines' starts waiting for confirmation (mockups v16 D1),
   *  confirmed in Settings → Machines. */
  getMachineStarts(): Promise<import("../machineDiskKey").MachineStartsView>;
  /** Installs once more a release of a machine's program that was swapped back. */
  retryMachineProgram(machineId: string): Promise<void>;
  confirmMachineStart(requestId: string, startHash: string): Promise<import("../machineDiskKey").MachineStartsView>;
  onMachineStartsChanged(callback: (view: import("../machineDiskKey").MachineStartsView) => void): () => void;
  /** A remote VM's checks: what is installed and signed in there, through the server. */
  checkRemoteVm(machineId: string): Promise<CloudRunWorkerDoctorReport>;
  /** Finish setup of a remote VM; the one already running when there is one. */
  /** `choice`: what the VM gets, chosen before its first setup. */
  setUpRemoteVm(machineId: string, choice?: import("../machineSharing").MachineFirstChoice): Promise<import("./remoteVm").RemoteVmSetupSnapshot>;
  /** What a machine gets from this computer; null for one from before the choice (it gets everything). */
  getMachineSharing(machineId: string): Promise<import("../machineSharing").MachineSharingState | null>;
  saveMachineSharing(machineId: string, sharing: import("../machineSharing").MachineSharing): Promise<import("../machineSharing").MachineSharingState>;
  getMachineSharingSources(): Promise<import("../machineSharing").MachineSharingSources>;
  measureMachineCopyRoom(machineId: string, projects: string[]): Promise<import("../machineSharing").MachineCopyRoom>;
  /** A machine's disk and projects by its id: what the AWS page's Disk and Projects do, for a remote VM. */
  getMachineDisk(machineId: string, options?: { refresh?: boolean }): Promise<AwsDiskReport>;
  cleanMachineDisk(machineId: string, category: AwsDiskCleanCategory): Promise<AwsDiskChangeResult>;
  listMachineFiles(machineId: string, path?: string): Promise<AwsDiskListing>;
  deleteMachineFiles(machineId: string, paths: string[], options?: { withWork?: AwsDiskChosenWork }): Promise<AwsDiskChangeResult>;
  listMachineProjects(machineId: string): Promise<AwsInstanceProjects>;
  addMachineProject(machineId: string, localPath: string): Promise<void>;
  cancelMachineProjectAdd(machineId: string, localPath: string): Promise<void>;
  onMachineProjectProgress(callback: (progress: AwsInstanceProjectProgress & { machineId: string }) => void): () => void;
  /** Signs a CLI on a machine in to another account, or to its first one; the
   *  sign-in already running on the machine when there is one. */
  signInMachineAccount(request: import("./machineAccounts").MachineAccountSignInRequest): Promise<import("./machineAccounts").MachineAccountSignIn>;
  /** The last sign-in of each machine in this run of the app. */
  listMachineAccountSignIns(): Promise<import("./machineAccounts").MachineAccountSignIn[]>;
  onMachineAccountSignInProgress(callback: (signIn: import("./machineAccounts").MachineAccountSignIn) => void): () => void;
  listRemoteVmSetups(): Promise<import("./remoteVm").RemoteVmSetupSnapshot[]>;
  onRemoteVmSetupProgress(callback: (snapshot: import("./remoteVm").RemoteVmSetupSnapshot) => void): () => void;
  /** Machines the User is asked about because they stopped being used. */
  listMachineInactivityQuestions(): Promise<MachineInactivityQuestion[]>;
  answerMachineInactivity(request: AnswerMachineInactivityRequest): Promise<MachineInactivityQuestion[]>;
  onMachineInactivityQuestions(callback: (questions: MachineInactivityQuestion[]) => void): () => void;
  /** The programs this desktop installed on machines, and their updates. */
  listMachineInstalls(): Promise<MachineInstallRecord[]>;
  listTrustedDevices(): Promise<MachineTrustedDevicesResult>;
  trustDevice(request: SaveTrustedDeviceRequest): Promise<MachineTrustedDevicesResult>;
  untrustDevice(deviceId: string): Promise<MachineTrustedDevicesResult>;
  onMachineInstallProgress(callback: (snapshot: MachineInstallSnapshot) => void): () => void;
  onReviewProgress(callback: (progress: import("./desktopProgress").DesktopProgress) => void): () => void;
  resyncReviewProgress(key: string): Promise<import("./desktopProgress").DesktopProgressPacket | undefined>;
  onConversationDeleted(callback: (conversationId: string) => void): () => void;
  onConversationUpdated(callback: (conversation: ConversationUpdate) => void): () => void;
  /** The next-prompt suggestions on offer in a chat (newest first). */
  getChatPromptSuggestions(conversationId: string): Promise<ChatPromptSuggestion[]>;
  onChatPromptSuggestions(callback: (update: ChatPromptSuggestionsUpdate) => void): () => void;
  /** Live background work of the chat's members, by member id. */
  getChatBackgroundTasks(conversationId: string): Promise<Record<string, ChatBackgroundTask[]>>;
  /** Every chat with live background work: its members that run it, by chat
   *  id. `onChatBackgroundTasks` reports each change after it. */
  getBackgroundTaskMembersByChat(): Promise<Record<string, string[]>>;
  /** Members of the chat whose background tasks keep them on the environment
   *  variables their process started with (ChatBackgroundTasksEvent). */
  getChatEnvironmentPending(conversationId: string): Promise<string[]>;
  onChatBackgroundTasks(callback: (event: ChatBackgroundTasksEvent) => void): () => void;
  /** The plan usage of the members' CLI accounts: this computer's, and each
   *  machine's as it put them on the User's server. */
  getPlanUsage(): Promise<import("./planUsage").PlanUsageView>;
  refreshPlanUsage(request: import("./planUsage").PlanUsageRefreshRequest): Promise<import("./planUsage").PlanUsageRefreshResult>;
  onPlanUsageChanged(callback: (view: import("./planUsage").PlanUsageView) => void): () => void;
}
