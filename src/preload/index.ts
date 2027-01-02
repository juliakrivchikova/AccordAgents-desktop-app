import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { ScriptsUpdatedEvent } from "../shared/scripts";
import type { TaskChatTarget, TasksBoardTarget, TasksUpdatedEvent } from "../shared/tasks";
import type { CreateTerminalRequest, TerminalHostStateEvent } from "../shared/terminal";
import type { BrowserCommand, BrowserEvent, BrowserPreferencesUpdate, BrowserServerCommand, BrowserSlot } from "../shared/browser";
import type { MachinePageAsk, MachinePageEvent } from "../shared/pageView";
import type { WindowAppearanceSync } from "../shared/appearance";
import type { AppLanguage } from "../shared/language";
import type { AvatarStudioTurnRequest, SaveCustomAvatarRequest } from "../shared/avatarStudio";
import type { HubInstallRequest, HubSetupCommandRequest, HubSetupState } from "../shared/hubSetup";
import type { AppUpdateState, CancelReviewOptions, CliImportRequest, DisableSpeechToTextRequest, SetSpeechModelRequest, SpeechToTextState, StopWaitingTaskRequest, TranscribeSpeechRequest } from "../shared/types";
import type { SpeechHoldKey } from "../shared/speechToText";
import type {
  CreateMachineRequest,
  CreateMachineResult,
  MachineEnrollmentRequest,
  MachineListResult,
  MachineTrustedDevicesResult,
  SaveTrustedDeviceRequest,
  RemoveMachineRequest,
  MachineInactivityQuestion,
  AnswerMachineInactivityRequest
} from "../shared/machineLink";
import type {
  MachineInstallRecord,
  MachineInstallSnapshot
} from "../shared/machineInstall";
import type {
  AwsDiskChosenWork,
  AwsInstanceProjectProgress,
  AppBridge,
  AddArtifactFileInput,
  AnswerDecisionRequest,
  AddChatParticipantRequest,
  AgentDetectionRequest,
  CliSignInKind,
  CliSignInState,
  CliProviderHostUpdate,
  ArtifactsUpdatedEvent,
  ChatBehaviorRuleConfigUpdate,
  ChatProviderKind,
  NewChatDefaultsUpdate,
  SubagentDefaultUpdate,
  CreateArtifactRequest,
  DecidePaperChangeRequest,
  DeclinePaperSignatureRequest,
  DiffArtifactRequest,
  ListArtifactDraftsRequest,
  ListArtifactsRequest,
  LockArtifactTextRequest,
  ListChatAttachmentsRequest,
  PaperViewRequest,
  PublishArtifactRequest,
  PublishPaperRequest,
  ReadArtifactDraftRequest,
  ReadArtifactRequest,
  RemoveArtifactFileRequest,
  RenameArtifactRequest,
  ReplaceArtifactDraftRequest,
  ReviseArtifactRequest,
  RewordArtifactRequest,
  SaveArtifactDraftRequest,
  SetArtifactArchivedRequest,
  SetPaperSignableRequest,
  SignArtifactRequest,
  SubmitArtifactDraftRequest,
  UndoArtifactLockRequest,
  UnlockArtifactTextRequest,
  UpdateArtifactDraftRosterRequest,
  UpdateArtifactAccessRequest,
  WithdrawArtifactDraftRequest,
  ChatPromptContextSettings,
  ChatSavedPromptConfigUpdate,
  ChatSearchRequest,
  CloudRunsSettingsUpdate,
  CloudRunWorkerSetupProgress,
  ConnectAwsWorkerRequest,
  AwsWorkerOperationSnapshot,
  AwsWorkerStartRequest,
  SetAwsAutoStopRequest,
  AwsDiskCleanCategory,
  DeleteAgentEnvironmentVariableRequest,
  CompactChatParticipantRequest,
  RestartChatParticipantRequest,
  ChatParticipantConfigUpdate,
  ChatRoleConfigUpdate,
  ConversationMessagePageRequest,
  Conversation,
  ConversationUpdate,
  ConversationOpenResult,
  ChatWindowPacket,
  ChatPromptSuggestionsUpdate,
  ChatBackgroundTasksEvent,
  CreateChatConversationRequest,
  DeleteChatConversationRequest,
  DismissConversationWarningsRequest,
  GitDiffRequest,
  InspectLocalFileRequest,
  OpenLocalFileRequest,
  PluginListRequest,
  ProviderSettingsUpdate,
  ReadChatAttachmentRequest,
  ResolveChatAttachmentPathRequest,
  RenameChatConversationRequest,
  SetChatArchivedRequest,
  SetChatPinnedRequest,
  RepoFileOpenAction,
  RepoFileSearchRequest,
  RespondToChatAppToolApprovalRequest,
  RespondToChatChoiceRequest,
  RespondToChatMentionsRequest,
  SaveAgentEnvironmentVariableRequest,
  SendChatMessageRequest,
  StartChatAccordRequest,
  ToggleChatReactionRequest,
  CloseAccordCardRequest,
  DismissTurnFinishedNoteRequest,
  ChatCommentsRequest,
  EditQueuedMessageRequest,
  UpdateChatParticipantRuntimeRequest,
  CheckChatProviderSwitchRequest,
  SwitchChatParticipantProviderRequest,
  UpdateChatSubagentProvidersRequest,
  RemoveChatParticipantRequest,
  UserSkillDiagnosticsRequest,
  UserSkillListRequest,
  UserSkillSearchRequest,
  WindowStateReport
} from "../shared/types";

// Must match the argument main.ts passes to the window.
const CRASH_REPORTS_ACTIVE_ARG = "--accordagents-crash-reports=on";
const crashReportsActive = process.argv.includes(CRASH_REPORTS_ACTIVE_ARG);

// What a crash report says about this window (windowCrashWatch.ts): the
// screen it shows and its JavaScript heap, sent every few seconds while
// reports are on, until the main process says they stopped. A sandboxed
// preload cannot import shared code, so the channels and the period are
// written out here (windowCrashDetails.ts has the same channels).
const WINDOW_STATE_CHANNEL = "app:window-state";
const WINDOW_STATE_STOP_CHANNEL = "app:window-state-stop";
const WINDOW_STATE_REPORT_MS = 5_000;
let windowScreen: string | undefined;
let windowStateTimer: ReturnType<typeof setInterval> | undefined;
async function sendWindowState(): Promise<void> {
  try {
    const heap = process.getHeapStatistics();
    // The footprint, as Activity Monitor counts it (macOS keeps much of a
    // growing window compressed, outside its resident size).
    const memory = await process.getProcessMemoryInfo().catch(() => undefined);
    const report: WindowStateReport = {
      screen: windowScreen,
      ...(memory ? { memoryKb: memory.private } : {}),
      heapUsedKb: heap.usedHeapSize,
      heapLimitKb: heap.heapSizeLimit
    };
    ipcRenderer.send(WINDOW_STATE_CHANNEL, report);
  } catch {
    // A report that cannot be made is skipped; the next one may work.
  }
}
if (crashReportsActive) {
  void sendWindowState();
  windowStateTimer = setInterval(() => void sendWindowState(), WINDOW_STATE_REPORT_MS);
  ipcRenderer.once(WINDOW_STATE_STOP_CHANNEL, () => {
    clearInterval(windowStateTimer);
    windowStateTimer = undefined;
  });
}

// Keep the window that main acknowledged in this isolated world. The
// sandboxed preload is a single script, with no runtime module imports.
let chatWindow: { id: string; revision: number; ranges: Set<string>[]; isolated: Set<string> } | undefined;
let selecting: { id: string; standaloneRevision: number } | undefined;
/** What the main process tells this window of, until it is no longer listened to. */
function listen<Payload>(channel: string, callback: (payload: Payload) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: Payload): void => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => void ipcRenderer.removeListener(channel, listener);
}

const bases = new Map<string, { revision: number; metadata: Conversation["metadata"] }>();
function acknowledgeConversationPage(id: string, messageIds: string[], nextMessageId?: string | null): void {
  if (chatWindow?.id !== id || !messageIds.length) return;
  const { ranges, isolated } = chatWindow;
  const repair = resyncs.get(id);
  if (nextMessageId === undefined) {
    // All isolated edits occupy one ID set, however fragmented the view.
    const size = isolated.size;
    for (const key of messageIds) if (!ranges.some(range => range.has(key))) isolated.add(key);
    if (repair && isolated.size !== size) repair.attempt++;
    return;
  }
  const incoming = new Set(messageIds);
  for (const key of incoming) isolated.delete(key);
  // Search can overlap an earlier jump. Keep the tail at index zero when
  // a committed prepend or overlapping search joins two visible ranges.
  let joined: Set<string> | undefined;
  for (const range of [...ranges]) {
    const adjacent = nextMessageId === null ? range === ranges[0] : range.has(nextMessageId);
    if (!adjacent && !messageIds.some(key => range.has(key))) continue;
    if (!joined) joined = range;
    else {
      for (const key of range) joined.add(key);
      ranges.splice(ranges.indexOf(range), 1);
    }
  }
  if (joined) for (const key of incoming) joined.add(key);
  else ranges.push(incoming);
  if (repair) repair.attempt++;
}
function rememberBase(id: string, revision: number, metadata: Conversation["metadata"]): void {
  bases.delete(id);
  bases.set(id, { revision, metadata });
  if (bases.size > 32) bases.delete(bases.keys().next().value!);
}
const resyncs = new Map<string, { revision?: number; attempt: number }>();
function resyncChat(id: string, revision?: number): void {
  const active = resyncs.get(id);
  if (active) {
    active.revision = revision;
    active.attempt++;
    return;
  }
  const repair = { revision, attempt: 0 };
  resyncs.set(id, repair);
  void (async () => {
    try {
      for (;;) {
        const attempt = repair.attempt;
        const selected = chatWindow?.id === id ? chatWindow : undefined;
        const result: ConversationUpdate | undefined = await ipcRenderer.invoke("conversations:resync-update", id,
          selected?.ranges.map(range => [...range]) ?? [], selected ? [...selected.isolated] : []);
        if (resyncs.get(id) !== repair) return;
        // A newer event came while reading. Include its edits and deletions too.
        if (attempt !== repair.attempt) continue;
        if (result) {
          rememberBase(id, repair.revision ?? 0, result.metadata);
          publishChatUpdate({ ...result, revision: repair.revision });
        }
        break;
      }
    } finally { if (resyncs.get(id) === repair) resyncs.delete(id); }
  })().catch(console.error);
}
async function openChatWindow(id: string, limit?: number, selectWindow = false): Promise<ConversationOpenResult | undefined> {
  const selection = selectWindow ? { id, standaloneRevision: 0 } : undefined;
  if (selection) selecting = selection;
  try {
    const opened: ConversationOpenResult | undefined = await ipcRenderer.invoke("conversations:open", id, limit, selectWindow);
    if (selection && selecting === selection && opened?.revision !== undefined) {
      chatWindow = { id, revision: opened.revision, ranges: [new Set(opened.conversation.messages.map(row => row.id))], isolated: new Set() };
      const repair = resyncs.get(id);
      if (repair?.revision !== undefined && repair.revision <= Math.max(opened.revision, selection.standaloneRevision)) resyncs.delete(id);
      else if (repair) repair.attempt++;
      if (selection.standaloneRevision <= opened.revision) rememberBase(id, opened.revision, opened.conversation.metadata);
      ipcRenderer.send("conversations:window-ready", id, opened.revision);
    }
    return opened;
  } finally {
    if (selection === selecting) selecting = undefined;
  }
}

const conversationListeners = new Set<(update: ConversationUpdate) => void>();
function publishChatUpdate(update: ConversationUpdate): void {
  if (chatWindow?.id === update.id) {
    const { ranges, isolated } = chatWindow;
    const delta = update.messageDelta;
    if (update.windowReset) {
      // A repair may return new rows between surviving anchors. Keep those
      // rows as anchors too, even if the original neighbours disappear later.
      const ids = update.messages.map(row => row.id);
      const positions = new Map(ids.map((id, index) => [id, index]));
      chatWindow.ranges = ranges.flatMap((range, group) => {
        let start = group === 0 ? Math.max(0, ids.length - 80) : ids.length;
        let end = group === 0 ? ids.length : 0;
        for (const id of range) {
          const index = positions.get(id);
          if (index === undefined) continue;
          start = Math.min(start, index);
          end = Math.max(end, index + 1);
        }
        return group === 0 || start < end ? [new Set(ids.slice(start, end))] : [];
      });
      for (const id of isolated) {
        if (!positions.has(id) || chatWindow.ranges.some(range => range.has(id))) isolated.delete(id);
      }
    } else if (delta) {
      for (const id of delta.removedIds ?? []) {
        isolated.delete(id);
        for (const range of ranges) range.delete(id);
      }
      const tail = delta.tailIds ?? update.messages.slice(update.messages.length - delta.tailCount).map(row => row.id);
      for (const id of tail) { ranges[0].add(id); isolated.delete(id); }
    } else {
      const loaded = ranges.reduce((sum, range) => sum + range.size, isolated.size);
      isolated.clear();
      chatWindow.ranges = [new Set(update.messages.slice(-Math.max(80, loaded)).map(row => row.id))];
    }
  }
  for (const listener of conversationListeners) listener(update);
}

function receiveChatUpdate(_event: Electron.IpcRendererEvent, packet: ConversationUpdate | ChatWindowPacket): void {
  const revision = "windowRevision" in packet ? packet.update.revision : packet.revision;
  const installed = chatWindow?.id === packet.id ? chatWindow.revision : undefined;
  if (installed !== undefined && revision !== undefined && revision <= installed) return;
  if (revision !== undefined && revision < (bases.get(packet.id)?.revision ?? 0)) return;
  const earlyStandalone = !("windowRevision" in packet) && selecting?.id === packet.id && revision !== undefined;
  if (earlyStandalone && selecting) selecting.standaloneRevision = Math.max(selecting.standaloneRevision, revision!);
  if (resyncs.has(packet.id)) {
    resyncChat(packet.id, revision);
    // The opening renderer buffers early standalone updates. An older gap
    // repair must not swallow a committed edit newer than that open's rows.
    if (!earlyStandalone) return;
  }
  if (!("windowRevision" in packet)) {
    if (revision !== undefined) rememberBase(packet.id, revision, packet.metadata);
    publishChatUpdate(packet);
    return;
  }
  const base = bases.get(packet.id);
  if ((packet.windowRevision && installed !== packet.windowRevision) || !base || base.revision !== packet.previousRevision) {
    // A previous selection's last packet can cross a new open reply.
    // Recover its standalone state, including edits to paged-in history.
    resyncChat(packet.id, revision);
    return;
  }
  const update = packet.update;
  const metadata = { ...base.metadata, ...update.metadata };
  for (const key of packet.metadataRemoved) delete metadata[key];
  rememberBase(packet.id, update.revision!, metadata);
  const { activeRunIds, running, archived, pinned, pinnedAt, mainSessionParticipantId, runId, participants } = metadata;
  // Sidebar and unread activity use only this projection. The timeline merges
  // the actual patch against its loaded window on the renderer side of the bridge.
  const sidebar = { activeRunIds, running, archived, pinned, pinnedAt, mainSessionParticipantId, runId,
    participants: Array.isArray(participants) ? participants.map(({ id, roleConfigId, kind, participantConfigId, handle, importOrigin }) =>
      ({ id, roleConfigId, kind, participantConfigId, handle, importOrigin: importOrigin && { importedAt: importOrigin.importedAt } })) : participants };
  publishChatUpdate({ ...update, sidebar, messageDelta: { ...update.messageDelta!, tailIds: packet.tailIds, metadataRemoved: packet.metadataRemoved } });
}

/** Of a file the User gave the window: a page's script has no other to name. */
function pathForFile(file: unknown): string {
  try {
    return webUtils.getPathForFile(file as Parameters<typeof webUtils.getPathForFile>[0]);
  } catch {
    return "";
  }
}

const bridge: AppBridge = {
  getAppVersion: () => ipcRenderer.invoke("app:get-version"),
  isFullScreen: () => ipcRenderer.invoke("app:is-full-screen"),
  onFullScreenChanged: (callback: (fullScreen: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, fullScreen: boolean) => callback(fullScreen);
    ipcRenderer.on("app:full-screen-changed", listener);
    return () => ipcRenderer.removeListener("app:full-screen-changed", listener);
  },
  setWindowNeedsRoom: (needed: boolean) => ipcRenderer.send("app:window-needs-room", needed),
  getAppUpdateState: () => ipcRenderer.invoke("app-update:state"),
  onAppUpdateState: (callback: (state: AppUpdateState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: AppUpdateState) => callback(state);
    ipcRenderer.on("app-update:state", listener);
    return () => ipcRenderer.removeListener("app-update:state", listener);
  },
  restartToUpdate: () => ipcRenderer.invoke("app-update:restart"),
  openExternal: (url: string) => ipcRenderer.invoke("app:open-external", url),
  openTerminal: () => ipcRenderer.invoke("app:open-terminal"),
  listTerminals: () => ipcRenderer.invoke("terminal:list"),
  createTerminal: (request?: CreateTerminalRequest) => ipcRenderer.invoke("terminal:create", request),
  killTerminal: (terminalId: string) => ipcRenderer.invoke("terminal:kill", terminalId),
  connectTerminals: () => ipcRenderer.invoke("terminal:connect"),
  restartTerminals: () => ipcRenderer.invoke("terminal:restart"),
  terminalWorkspaceRoot: (repoPath?: string) => ipcRenderer.invoke("terminal:workspace-root", repoPath),
  terminalPathForFile: pathForFile,
  onTerminalHostState: (callback: (event: TerminalHostStateEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, update: TerminalHostStateEvent) => callback(update);
    ipcRenderer.on("terminal:host-state", listener);
    return () => ipcRenderer.removeListener("terminal:host-state", listener);
  },
  browserState: (conversationId: string) => ipcRenderer.invoke("browser:state", conversationId),
  browserCommand: (conversationId: string, command: BrowserCommand) => ipcRenderer.invoke("browser:command", conversationId, command),
  setBrowserSlot: (slot?: BrowserSlot) => ipcRenderer.invoke("browser:slot", slot),
  browserStill: (conversationId: string) => ipcRenderer.invoke("browser:still", conversationId),
  browserPicture: (conversationId: string, url: string) => ipcRenderer.invoke("browser:picture", conversationId, url),
  browserServers: (conversationId: string, machineId?: string) => ipcRenderer.invoke("browser:servers", conversationId, machineId),
  browserServerCommand: (conversationId: string, command: BrowserServerCommand, machineId?: string) => ipcRenderer.invoke("browser:server-command", conversationId, command, machineId),
  browserPreferences: () => ipcRenderer.invoke("browser:preferences"),
  updateBrowserPreferences: (update: BrowserPreferencesUpdate) => ipcRenderer.invoke("browser:update-preferences", update),
  clearBrowserData: (machineId?: string) => ipcRenderer.invoke("browser:clear-data", machineId),
  browserShows: () => ipcRenderer.invoke("browser:shows"),
  browserShown: (conversationId) => ipcRenderer.invoke("browser:shown", conversationId),
  browserMachines: () => ipcRenderer.invoke("browser:machines"),
  askMachinePage: (tabId: string, ask: MachinePageAsk, files: unknown[] = []) => ipcRenderer.invoke("browser:on-page", tabId, ask, files.map(pathForFile)),
  onMachinePageEvent: (callback: (event: MachinePageEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, update: MachinePageEvent) => callback(update);
    ipcRenderer.on("browser:page", listener);
    return () => ipcRenderer.removeListener("browser:page", listener);
  },
  onBrowserEvent: (callback: (event: BrowserEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, update: BrowserEvent) => callback(update);
    ipcRenderer.on("browser:event", listener);
    return () => ipcRenderer.removeListener("browser:event", listener);
  },
  inspectLocalFile: (request: InspectLocalFileRequest) => ipcRenderer.invoke("app:inspect-local-file", request),
  openLocalFile: (request: OpenLocalFileRequest) => ipcRenderer.invoke("app:open-local-file", request),
  openLocalFolder: (request) => ipcRenderer.invoke("app:open-local-folder", request),
  listFileOpenTargets: () => ipcRenderer.invoke("app:list-file-open-targets"),
  listProjectTree: (request) => ipcRenderer.invoke("project-tree:list", request),
  closeProjectTreeFolder: (request) => ipcRenderer.invoke("project-tree:close", request),
  closeProjectTree: (root) => ipcRenderer.invoke("project-tree:close-project", root),
  refreshProjectTree: (conversationId) => ipcRenderer.invoke("project-tree:refresh", conversationId),
  readProjectTreeGit: (conversationId) => ipcRenderer.invoke("project-tree:git", conversationId),
  readProjectTreeIgnored: (request) => ipcRenderer.invoke("project-tree:ignored", request),
  filterProjectTree: (request) => ipcRenderer.invoke("project-tree:filter", request),
  onProjectTreeChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload);
    ipcRenderer.on("project-tree:changed", listener);
    return () => ipcRenderer.removeListener("project-tree:changed", listener);
  },
  setRepoFileOpenPreference: (action: RepoFileOpenAction | null) => ipcRenderer.invoke("settings:set-repo-file-open-preference", action),
  readFilePreview: (request) => ipcRenderer.invoke("files:read", request),
  readVisualization: (file) => ipcRenderer.invoke("files:visualization", file),
  writeFilePreview: (request) => ipcRenderer.invoke("files:write", request),
  watchFilePreview: (request) => ipcRenderer.invoke("files:watch", request),
  unwatchFilePreview: (realPath) => ipcRenderer.invoke("files:unwatch", realPath),
  releaseFilePreview: (realPath) => ipcRenderer.invoke("files:release", realPath),
  onFilePreviewChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload);
    ipcRenderer.on("files:changed", listener);
    return () => ipcRenderer.removeListener("files:changed", listener);
  },
  saveUnsavedFileEdit: (edit) => ipcRenderer.invoke("files:unsaved-save", edit),
  clearUnsavedFileEdit: (realPath) => ipcRenderer.invoke("files:unsaved-clear", realPath),
  listUnsavedFileEdits: () => ipcRenderer.invoke("files:unsaved-list"),
  loadComposerDrafts: (browser, page) => ipcRenderer.invoke("drafts:load", browser, page),
  writeComposerDrafts: (writes, page) => ipcRenderer.invoke("drafts:write", writes, page),
  writeComposerDraftsOnClose: (writes, page) => ipcRenderer.send("drafts:write-on-close", writes, page),
  readComposerDrafts: () => ipcRenderer.invoke("drafts:read"),
  shareComposerDraft: (draft) => ipcRenderer.send("drafts:share", draft),
  onComposerDraftShared: (callback) => listen("drafts:shared", callback),
  onFlushFileEdits: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: string) => callback(requestId);
    ipcRenderer.on("files:flush", listener);
    return () => ipcRenderer.removeListener("files:flush", listener);
  },
  fileEditsFlushed: (requestId) => ipcRenderer.send("files:flush-done", requestId),
  onFileEditsFlushCancelled: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: string) => callback(requestId);
    ipcRenderer.on("files:flush-cancelled", listener);
    return () => ipcRenderer.removeListener("files:flush-cancelled", listener);
  },
  setAgentsAfterRestart: (choice) => ipcRenderer.invoke("settings:set-agents-after-restart", choice),
  cutMembers: () => ipcRenderer.invoke("chat:cut-members"),
  answerCutMembers: (restart: boolean) => ipcRenderer.invoke("chat:answer-cut-members", restart),
  onCutMembersChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("chat:cut-members-changed", listener);
    return () => ipcRenderer.removeListener("chat:cut-members-changed", listener);
  },
  setBetaUpdates: (enabled: boolean) => ipcRenderer.invoke("settings:set-beta-updates", enabled),
  setLanguage: (language: AppLanguage) => ipcRenderer.invoke("settings:set-language", language),
  onLanguageChanged: (callback: (language: AppLanguage) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, language: AppLanguage) => callback(language);
    ipcRenderer.on("app:language-changed", listener);
    return () => ipcRenderer.removeListener("app:language-changed", listener);
  },
  setCrashReports: (enabled: boolean) => ipcRenderer.invoke("settings:set-crash-reports", enabled),
  setClaudeSilentTurnReminderEveryMinute: (enabled: boolean) => ipcRenderer.invoke("settings:set-claude-silent-turn-reminder", enabled),
  dismissCrashReportsNotice: () => ipcRenderer.invoke("settings:dismiss-crash-reports-notice"),
  crashReportsActive,
  reportWindowScreen: (screen: string) => {
    if (!windowStateTimer || screen === windowScreen) return;
    windowScreen = screen;
    void sendWindowState();
  },
  setWindowAppearance: (appearance: WindowAppearanceSync) => {
    ipcRenderer.send("app:window-appearance", appearance);
  },
  setCliAgentRunTimeoutMs: (timeoutMs: number) => ipcRenderer.invoke("settings:set-cli-agent-run-timeout", timeoutMs),
  setChatParticipantRequestMaxDepth: (maxDepth: number) =>
    ipcRenderer.invoke("settings:set-chat-participant-request-max-depth", maxDepth),
  setChatParticipantRequestPromptMaxChars: (maxChars: number) =>
    ipcRenderer.invoke("settings:set-chat-participant-request-prompt-max-chars", maxChars),
  setChatAutoWatchWakeLimit: (limit: number) =>
    ipcRenderer.invoke("settings:set-chat-auto-watch-wake-limit", limit),
  setChatPromptContext: (settings: ChatPromptContextSettings) =>
    ipcRenderer.invoke("settings:set-chat-prompt-context", settings),
  saveCloudRunsSettings: (update: CloudRunsSettingsUpdate) => ipcRenderer.invoke("settings:save-cloud-runs", update),
  diagnoseCloudRunWorker: () => ipcRenderer.invoke("cloud-runs:diagnose-worker"),
  setupCloudRunWorker: () => ipcRenderer.invoke("cloud-runs:setup-worker"),
  getCloudRunSetupProgress: () => ipcRenderer.invoke("cloud-runs:get-setup-progress"),
  submitCloudRunAuthCode: request => ipcRenderer.invoke("cloud-runs:submit-auth-code", request),
  cancelCloudRunAuth: requestId => ipcRenderer.invoke("cloud-runs:cancel-auth", requestId),
  isCloudRunAuthActive: requestId => ipcRenderer.invoke("cloud-runs:is-auth-active", requestId),
  onCloudRunSetupProgress: (callback: (progress: CloudRunWorkerSetupProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: CloudRunWorkerSetupProgress) => callback(progress);
    ipcRenderer.on("cloud-runs:setup-progress", listener);
    return () => ipcRenderer.removeListener("cloud-runs:setup-progress", listener);
  },
  getAwsWorkerBootstrapCommand: (region: string, recoveryOperationId?: string) => ipcRenderer.invoke("cloud-runs:aws-bootstrap-command", region, recoveryOperationId),
  connectAwsWorker: (request: ConnectAwsWorkerRequest) => ipcRenderer.invoke("cloud-runs:aws-connect", request),
  startAwsWorker: (request: AwsWorkerStartRequest) => ipcRenderer.invoke("cloud-runs:aws-start", request),
  onAwsWorkerProgress: (callback: (progress: AwsWorkerOperationSnapshot) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: AwsWorkerOperationSnapshot) => callback(progress);
    ipcRenderer.on("cloud-runs:aws-progress", listener);
    return () => ipcRenderer.removeListener("cloud-runs:aws-progress", listener);
  },
  getAwsWorkerStatus: () => ipcRenderer.invoke("cloud-runs:aws-status"),
  setAwsAutoStop: (request: SetAwsAutoStopRequest) => ipcRenderer.invoke("cloud-runs:aws-auto-stop", request),
  reconnectAwsMachine: (machineId?: string) => ipcRenderer.invoke("cloud-runs:aws-reconnect-machine", machineId),
  getAwsInstanceDisk: (options?: { refresh?: boolean }) => ipcRenderer.invoke("cloud-runs:aws-disk", options),
  cleanAwsInstanceDisk: (category: AwsDiskCleanCategory) => ipcRenderer.invoke("cloud-runs:aws-disk-clean", category),
  listAwsInstanceFiles: (path?: string) => ipcRenderer.invoke("cloud-runs:aws-disk-list", path),
  deleteAwsInstanceFiles: (paths: string[], options?: { withWork?: AwsDiskChosenWork }) => ipcRenderer.invoke("cloud-runs:aws-disk-delete", paths, options),
  listAwsInstanceProjects: () => ipcRenderer.invoke("cloud-runs:aws-projects"),
  addAwsInstanceProject: (localPath: string) => ipcRenderer.invoke("cloud-runs:aws-project-add", localPath),
  cancelAwsInstanceProjectAdd: (localPath: string) => ipcRenderer.invoke("cloud-runs:aws-project-add-cancel", localPath),
  onAwsInstanceProjectProgress: (callback) => {
    const listener = (_event: unknown, progress: AwsInstanceProjectProgress): void => callback(progress);
    ipcRenderer.on("cloud-runs:aws-project-progress", listener);
    return () => ipcRenderer.off("cloud-runs:aws-project-progress", listener);
  },
  stopAwsWorker: () => ipcRenderer.invoke("cloud-runs:aws-stop"),
  deleteAwsWorker: () => ipcRenderer.invoke("cloud-runs:aws-delete"),
  getAgentEnvironment: () => ipcRenderer.invoke("settings:get-agent-environment"),
  saveAgentEnvironmentVariable: (request: SaveAgentEnvironmentVariableRequest) =>
    ipcRenderer.invoke("settings:save-agent-environment-variable", request),
  deleteAgentEnvironmentVariable: (request: DeleteAgentEnvironmentVariableRequest) =>
    ipcRenderer.invoke("settings:delete-agent-environment-variable", request),
  refreshAgentEnvironment: () => ipcRenderer.invoke("settings:refresh-agent-environment"),
  saveCliProviderHost: (update: CliProviderHostUpdate) => ipcRenderer.invoke("settings:save-cli-provider-host", update),
  deleteCliProviderHost: (id: string) => ipcRenderer.invoke("settings:delete-cli-provider-host", id),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setAssistantProviderKind: (kind: ChatProviderKind) => ipcRenderer.invoke("settings:set-assistant-provider", kind),
  setNewChatDefaults: (update: NewChatDefaultsUpdate) => ipcRenderer.invoke("settings:set-new-chat-defaults", update),
  setSubagentDefault: (update: SubagentDefaultUpdate) => ipcRenderer.invoke("settings:set-subagent-default", update),
  updateProviderSettings: (update: ProviderSettingsUpdate) => ipcRenderer.invoke("settings:update-provider", update),
  saveChatRoleConfig: (update: ChatRoleConfigUpdate) => ipcRenderer.invoke("settings:save-chat-role", update),
  archiveChatRoleConfig: (id: string) => ipcRenderer.invoke("settings:archive-chat-role", id),
  saveChatBehaviorRuleConfig: (update: ChatBehaviorRuleConfigUpdate) => ipcRenderer.invoke("settings:save-chat-behavior-rule", update),
  runAvatarStudioTurn: (request: AvatarStudioTurnRequest) => ipcRenderer.invoke("avatar-studio:run-turn", request),
  cancelAvatarStudioTurn: (studioId: string) => ipcRenderer.invoke("avatar-studio:cancel", studioId),
  closeAvatarStudio: (studioId: string) => ipcRenderer.invoke("avatar-studio:close", studioId),
  saveCustomAvatar: (request: SaveCustomAvatarRequest) => ipcRenderer.invoke("settings:save-custom-avatar", request),
  readCustomAvatar: (id: string) => ipcRenderer.invoke("settings:read-custom-avatar", id),
  deleteChatBehaviorRuleConfig: (id: string) => ipcRenderer.invoke("settings:delete-chat-behavior-rule", id),
  saveChatSavedPromptConfig: (update: ChatSavedPromptConfigUpdate) => ipcRenderer.invoke("settings:save-chat-saved-prompt", update),
  deleteChatSavedPromptConfig: (id: string) => ipcRenderer.invoke("settings:delete-chat-saved-prompt", id),
  saveChatParticipantConfig: (update: ChatParticipantConfigUpdate) => ipcRenderer.invoke("settings:save-chat-participant", update),
  deleteChatParticipantConfig: (id: string) => ipcRenderer.invoke("settings:delete-chat-participant", id),
  updateLastRepoPath: (repoPath: string) => ipcRenderer.invoke("settings:update-last-repo-path", repoPath),
  listProviderModels: (kind, hostId) => ipcRenderer.invoke("settings:list-provider-models", kind, hostId),
  detectAgents: (request?: AgentDetectionRequest) => ipcRenderer.invoke("agents:detect", request),
  startCliSignIn: (kind: CliSignInKind) => ipcRenderer.invoke("cli-sign-in:start", kind),
  listCliSignIns: () => ipcRenderer.invoke("cli-sign-in:list"),
  submitCliSignInCode: (request: { requestId: string; code: string }) => ipcRenderer.invoke("cli-sign-in:submit-code", request),
  cancelCliSignIn: (requestId: string) => ipcRenderer.invoke("cli-sign-in:cancel", requestId),
  onCliSignInUpdated: (callback: (state: CliSignInState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: CliSignInState) => callback(state);
    ipcRenderer.on("cli-sign-in:updated", listener);
    return () => ipcRenderer.removeListener("cli-sign-in:updated", listener);
  },
  selectRepoDirectory: () => ipcRenderer.invoke("dialog:select-repo"),
  inspectRepo: (repoPath: string) => ipcRenderer.invoke("git:inspect-repo", repoPath),
  switchGitBranch: (request) => ipcRenderer.invoke("git:switch-branch", request),
  getDiff: (request: GitDiffRequest) => ipcRenderer.invoke("git:get-diff", request),
  listChatPullRequests: (request) => ipcRenderer.invoke("git:list-chat-pull-requests", request),
  searchRepoFiles: (request: RepoFileSearchRequest) => ipcRenderer.invoke("git:search-repo-files", request),
  searchUserSkills: (request: UserSkillSearchRequest) => ipcRenderer.invoke("skills:search", request),
  getUserSkillDiagnostics: (request?: UserSkillDiagnosticsRequest) => ipcRenderer.invoke("skills:diagnostics", request),
  listUserSkills: (request?: UserSkillListRequest) => ipcRenderer.invoke("skills:list-all", request),
  listPlugins: (request?: PluginListRequest) => ipcRenderer.invoke("plugins:list", request),
  refreshPlugins: (request?: PluginListRequest) => ipcRenderer.invoke("plugins:refresh", request),
  installPlugin: (request) => ipcRenderer.invoke("plugins:install", request),
  removePlugin: (request) => ipcRenderer.invoke("plugins:remove", request),
  onPluginsChanged: (callback) => {
    const listener = (): void => callback();
    ipcRenderer.on("plugins:changed", listener);
    return () => ipcRenderer.removeListener("plugins:changed", listener);
  },
  listConversations: () => ipcRenderer.invoke("conversations:list"),
  searchChats: (request: ChatSearchRequest) => ipcRenderer.invoke("chat-search:query", request),
  listCliImportThreads: () => ipcRenderer.invoke("cli-import:list"),
  importCliThreads: (request: CliImportRequest) => ipcRenderer.invoke("cli-import:import", request),
  getConversation: (id: string) => ipcRenderer.invoke("conversations:get", id),
  openConversation: openChatWindow,
  listConversationMessages: (request: ConversationMessagePageRequest) => ipcRenderer.invoke("conversations:list-messages", request),
  acknowledgeConversationPage,
  findRunningParticipantMessage: (conversationId: string, participantId: string) =>
    ipcRenderer.invoke("conversations:find-running-participant-message", conversationId, participantId),
  findLatestFileChangesMessage: (conversationId: string) =>
    ipcRenderer.invoke("conversations:find-latest-file-changes", conversationId),
  createChatConversation: (request: CreateChatConversationRequest) => ipcRenderer.invoke("chat:create", request),
  renameChatConversation: (request: RenameChatConversationRequest) => ipcRenderer.invoke("chat:rename", request),
  setChatArchived: (request: SetChatArchivedRequest) => ipcRenderer.invoke("chat:set-archived", request),
  stopWaitingTask: (request: StopWaitingTaskRequest) => ipcRenderer.invoke("chat:stop-waiting-task", request),
  setChatPinned: (request: SetChatPinnedRequest) => ipcRenderer.invoke("chat:set-pinned", request),
  deleteChatConversation: (request: DeleteChatConversationRequest) => ipcRenderer.invoke("chat:delete", request),
  dismissConversationWarnings: (request: DismissConversationWarningsRequest) => ipcRenderer.invoke("chat:dismiss-warnings", request),
  addChatParticipant: (request: AddChatParticipantRequest) => ipcRenderer.invoke("chat:add-participant", request),
  updateChatParticipantRuntime: (request: UpdateChatParticipantRuntimeRequest) => ipcRenderer.invoke("chat:update-participant-runtime", request),
  checkChatProviderSwitch: (request: CheckChatProviderSwitchRequest) => ipcRenderer.invoke("chat:check-provider-switch", request),
  switchChatParticipantProvider: (request: SwitchChatParticipantProviderRequest) => ipcRenderer.invoke("chat:switch-participant-provider", request),
  updateChatSubagentProviders: (request: UpdateChatSubagentProvidersRequest) => ipcRenderer.invoke("chat:update-subagent-providers", request),
  removeChatParticipant: (request: RemoveChatParticipantRequest) => ipcRenderer.invoke("chat:remove-participant", request),
  compactChatParticipant: (request: CompactChatParticipantRequest) => ipcRenderer.invoke("chat:compact-participant", request),
  getClaudeChromeSetting: () => ipcRenderer.invoke("claude-chrome:get"),
  setClaudeChromeEnabledByDefault: (enabled: boolean) => ipcRenderer.invoke("claude-chrome:set", enabled),
  restartChatParticipant: (request: RestartChatParticipantRequest) => ipcRenderer.invoke("chat:restart-participant", request),
  startChatAccord: (request: StartChatAccordRequest) => ipcRenderer.invoke("chat:start-accord", request),
  sendChatMessage: (request: SendChatMessageRequest) => ipcRenderer.invoke("chat:send", request),
  chatImagePreviewUrl: (request: ReadChatAttachmentRequest) => ipcRenderer.invoke("chat:image-preview-url", request),
  readChatAttachment: (request: ReadChatAttachmentRequest) => ipcRenderer.invoke("chat:read-attachment", request),
  resolveChatAttachmentPath: (request: ResolveChatAttachmentPathRequest) => ipcRenderer.invoke("chat:resolve-attachment-path", request),
  listChatAttachments: (request: ListChatAttachmentsRequest) => ipcRenderer.invoke("chat:list-attachments", request),
  listChatFeedPictures: (request) => ipcRenderer.invoke("chat:list-feed-pictures", request),
  toggleChatReaction: (request: ToggleChatReactionRequest) => ipcRenderer.invoke("chat:toggle-reaction", request),
  dismissTurnFinishedNote: (request: DismissTurnFinishedNoteRequest) => ipcRenderer.invoke("chat:dismiss-turn-finished-note", request),
  chatComments: (request: ChatCommentsRequest) => ipcRenderer.invoke("chat:comments", request),
  editQueuedMessage: (request: EditQueuedMessageRequest) => ipcRenderer.invoke("chat:edit-queued-message", request),
  closeAccordCard: (request: CloseAccordCardRequest) => ipcRenderer.invoke("chat:close-accord-card", request),
  respondToChatMentions: (request: RespondToChatMentionsRequest) => ipcRenderer.invoke("chat:respond-to-mentions", request),
  respondToChatChoice: (request: RespondToChatChoiceRequest) => ipcRenderer.invoke("chat:respond-to-choice", request),
  respondToChatAppToolApproval: (request: RespondToChatAppToolApprovalRequest) => ipcRenderer.invoke("chat:respond-to-app-tool-approval", request),
  createPhoneInvite: (request?: import("../shared/types").CreatePhoneInviteRequest) => ipcRenderer.invoke("mobile:create-phone-invite", request ?? {}),
  revokePhoneInvite: (request: { inviteId: string }) => ipcRenderer.invoke("mobile:revoke-phone-invite", request),
  getHubSetupState: () => ipcRenderer.invoke("hub:setup-state"),
  urgentAlertRequest: (request) => ipcRenderer.invoke("alerts:request", request),
  openAlertCallContact: () => ipcRenderer.invoke("alerts:open-call-contact"),
  saveAlertCallLogo: () => ipcRenderer.invoke("alerts:save-call-logo"),
  getHubSetupCommand: (request: HubSetupCommandRequest) => ipcRenderer.invoke("hub:setup-command", request),
  installHub: (request: HubInstallRequest) => ipcRenderer.invoke("hub:install", request),
  onHubSetupProgress: (callback: (state: HubSetupState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: HubSetupState) => callback(state);
    ipcRenderer.on("hub:setup-progress", listener);
    return () => ipcRenderer.removeListener("hub:setup-progress", listener);
  },
  getSpeechToTextState: () => ipcRenderer.invoke("speech:state"),
  enableSpeechToText: () => ipcRenderer.invoke("speech:enable"),
  cancelSpeechToTextDownload: () => ipcRenderer.invoke("speech:cancel-download"),
  disableSpeechToText: (request: DisableSpeechToTextRequest) => ipcRenderer.invoke("speech:disable", request),
  setSpeechToTextHoldKey: (holdKey: SpeechHoldKey) => ipcRenderer.invoke("speech:set-hold-key", holdKey),
  setSpeechToTextModel: (request: SetSpeechModelRequest) => ipcRenderer.invoke("speech:set-model", request),
  prepareSpeechToText: () => ipcRenderer.invoke("speech:prepare"),
  transcribeSpeech: (request: TranscribeSpeechRequest) => ipcRenderer.invoke("speech:transcribe", request),
  requestMicrophoneAccess: () => ipcRenderer.invoke("speech:request-microphone"),
  onSpeechToTextState: (callback: (state: SpeechToTextState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: SpeechToTextState) => callback(state);
    ipcRenderer.on("speech:state", listener);
    return () => ipcRenderer.removeListener("speech:state", listener);
  },
  cancelReview: (runId: string, options?: CancelReviewOptions) => ipcRenderer.invoke("conversations:cancel-review", runId, options),
  sendNowChatRun: (runId: string, waitingRunId?: string) => ipcRenderer.invoke("chat:send-now", runId, waitingRunId),
  listArtifacts: (request: ListArtifactsRequest) => ipcRenderer.invoke("artifacts:list", request),
  readArtifact: (request: ReadArtifactRequest) => ipcRenderer.invoke("artifacts:read", request),
  artifactChat: (artifactId: string) => ipcRenderer.invoke("artifacts:chat-of", artifactId),
  diffArtifactVersions: (request: DiffArtifactRequest) => ipcRenderer.invoke("artifacts:diff", request),
  createArtifact: (request: CreateArtifactRequest) => ipcRenderer.invoke("artifacts:create", request),
  reviseArtifact: (request: ReviseArtifactRequest) => ipcRenderer.invoke("artifacts:revise", request),
  rewordArtifact: (request: RewordArtifactRequest) => ipcRenderer.invoke("artifacts:reword", request),
  renameArtifact: (request: RenameArtifactRequest) => ipcRenderer.invoke("artifacts:rename", request),
  signArtifact: (request: SignArtifactRequest) => ipcRenderer.invoke("artifacts:sign", request),
  updateArtifactAccess: (request: UpdateArtifactAccessRequest) => ipcRenderer.invoke("artifacts:set-access", request),
  setArtifactArchived: (request: SetArtifactArchivedRequest) => ipcRenderer.invoke("artifacts:set-archived", request),
  lockArtifactText: (request: LockArtifactTextRequest) => ipcRenderer.invoke("artifacts:lock", request),
  unlockArtifactText: (request: UnlockArtifactTextRequest) => ipcRenderer.invoke("artifacts:unlock", request),
  undoArtifactLock: (request: UndoArtifactLockRequest) => ipcRenderer.invoke("artifacts:undo-lock", request),
  addArtifactFile: (request: AddArtifactFileInput) => ipcRenderer.invoke("artifacts:files:add", request),
  removeArtifactFile: (request: RemoveArtifactFileRequest) => ipcRenderer.invoke("artifacts:files:remove", request),
  saveArtifactFile: (request: ReadChatAttachmentRequest) => ipcRenderer.invoke("artifacts:files:save", request),
  artifactRestoredSeen: (request: { conversationId: string; artifactId: string }) => ipcRenderer.invoke("artifacts:restored-seen", request),
  listArtifactDrafts: (request: ListArtifactDraftsRequest) => ipcRenderer.invoke("artifacts:drafts:list", request),
  readArtifactDraft: (request: ReadArtifactDraftRequest) => ipcRenderer.invoke("artifacts:drafts:read", request),
  saveArtifactDraft: (request: SaveArtifactDraftRequest) => ipcRenderer.invoke("artifacts:drafts:save", request),
  submitArtifactDraft: (request: SubmitArtifactDraftRequest) => ipcRenderer.invoke("artifacts:drafts:submit", request),
  replaceArtifactDraft: (request: ReplaceArtifactDraftRequest) => ipcRenderer.invoke("artifacts:drafts:replace", request),
  withdrawArtifactDraft: (request: WithdrawArtifactDraftRequest) => ipcRenderer.invoke("artifacts:drafts:withdraw", request),
  updateArtifactDraftRoster: (request: UpdateArtifactDraftRosterRequest) => ipcRenderer.invoke("artifacts:drafts:set-roster", request),
  publishArtifact: (request: PublishArtifactRequest) => ipcRenderer.invoke("artifacts:publish", request),
  answerPaperDecision: (request: AnswerDecisionRequest) => ipcRenderer.invoke("papers:answer", request),
  publishPaper: (request: PublishPaperRequest) => ipcRenderer.invoke("papers:publish", request),
  setPaperSignable: (request: SetPaperSignableRequest) => ipcRenderer.invoke("papers:signable", request),
  declinePaperSignature: (request: DeclinePaperSignatureRequest) => ipcRenderer.invoke("papers:decline-signature", request),
  decidePaperChange: (request: DecidePaperChangeRequest) => ipcRenderer.invoke("papers:decide-change", request),
  paperView: (request: PaperViewRequest) => ipcRenderer.invoke("papers:view", request),
  listMachines: (): Promise<MachineListResult> => ipcRenderer.invoke("machines:list"),
  getThisMachine: () => ipcRenderer.invoke("machines:this-machine"),
  prepareCloudRun: (request) => ipcRenderer.invoke("machines:prepare-cloud-run", request),
  getCloudRunPreparation: (request) => ipcRenderer.invoke("machines:get-cloud-run-preparation", request),
  onCloudRunPreparationProgress: (callback) => {
    const listener = (_event: unknown, snapshot: import("../shared/cloudRunPreparation").CloudRunPreparationState): void => callback(snapshot);
    ipcRenderer.on("machines:cloud-run-progress", listener);
    return () => ipcRenderer.off("machines:cloud-run-progress", listener);
  },
  createMachine: (request: CreateMachineRequest): Promise<CreateMachineResult> => ipcRenderer.invoke("machines:create", request),
  removeMachine: (request: RemoveMachineRequest): Promise<MachineListResult> => ipcRenderer.invoke("machines:remove", request),
  machineEnrollment: (request: MachineEnrollmentRequest): Promise<CreateMachineResult> => ipcRenderer.invoke("machines:enrollment", request),
  createMachineInvite: (): Promise<import("../shared/machineLink").CreateMachineInviteResult> => ipcRenderer.invoke("machines:create-invite"),
  getHostedMachines: () => ipcRenderer.invoke("hosted:view"),
  prepareHostedMac: () => ipcRenderer.invoke("hosted:prepare"),
  getHostedPreparation: () => ipcRenderer.invoke("hosted:prepare-state"),
  checkHostedLink: (link) => ipcRenderer.invoke("hosted:check-link", link),
  getHostedSizeLimits: (vmId) => ipcRenderer.invoke("hosted:limits", vmId),
  createHostedMachine: (request) => ipcRenderer.invoke("hosted:create", request),
  listHostedCreations: () => ipcRenderer.invoke("hosted:creations"),
  resizeHostedMachine: (request) => ipcRenderer.invoke("hosted:resize", request),
  deleteHostedMachine: (vmId) => ipcRenderer.invoke("hosted:delete", vmId),
  onHostedPrepareProgress: (callback) => {
    const listener = (_event: unknown, snapshot: import("../shared/types").HostedPrepareSnapshot): void => callback(snapshot);
    ipcRenderer.on("hosted:prepare-progress", listener);
    return () => ipcRenderer.off("hosted:prepare-progress", listener);
  },
  onHostedCreateProgress: (callback) => {
    const listener = (_event: unknown, snapshot: import("../shared/types").HostedCreateSnapshot): void => callback(snapshot);
    ipcRenderer.on("hosted:create-progress", listener);
    return () => ipcRenderer.off("hosted:create-progress", listener);
  },
  onHostedMachinesUpdated: (callback) => {
    const listener = (_event: unknown, view: import("../shared/types").HostedMachinesView): void => callback(view);
    ipcRenderer.on("hosted:updated", listener);
    return () => ipcRenderer.off("hosted:updated", listener);
  },
  createAwsMachine: (request: import("../shared/machineLink").CreateAwsMachineRequest): Promise<import("../shared/machineLink").CreateAwsMachineResult> =>
    ipcRenderer.invoke("machines:create-aws", request),
  listMachineInstalls: (): Promise<MachineInstallRecord[]> => ipcRenderer.invoke("machines:install-list"),
  listTrustedDevices: (): Promise<MachineTrustedDevicesResult> => ipcRenderer.invoke("machines:trusted-devices"),
  trustDevice: (request: SaveTrustedDeviceRequest): Promise<MachineTrustedDevicesResult> =>
    ipcRenderer.invoke("machines:trust-device", request),
  untrustDevice: (deviceId: string): Promise<MachineTrustedDevicesResult> =>
    ipcRenderer.invoke("machines:untrust-device", deviceId),
  onMachineInstallProgress: (callback: (snapshot: MachineInstallSnapshot) => void) => {
    const listener = (_event: unknown, snapshot: MachineInstallSnapshot): void => callback(snapshot);
    ipcRenderer.on("machines:install-progress", listener);
    return () => ipcRenderer.off("machines:install-progress", listener);
  },
  getPlanUsage: () => ipcRenderer.invoke("plan-usage:get"),
  refreshPlanUsage: (request) => ipcRenderer.invoke("plan-usage:refresh", request),
  onPlanUsageChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, view: Parameters<typeof callback>[0]) => callback(view);
    ipcRenderer.on("plan-usage:changed", listener);
    return () => ipcRenderer.removeListener("plan-usage:changed", listener);
  },
  checkRemoteVm: (machineId: string) => ipcRenderer.invoke("machines:remote-vm-checks", machineId),
  setUpRemoteVm: (machineId, choice) => ipcRenderer.invoke("machines:remote-vm-setup", machineId, choice),
  getMachineSharing: (machineId) => ipcRenderer.invoke("machines:sharing", machineId),
  saveMachineSharing: (machineId, sharing) => ipcRenderer.invoke("machines:sharing-save", machineId, sharing),
  getMachineSharingSources: () => ipcRenderer.invoke("machines:sharing-sources"),
  measureMachineCopyRoom: (machineId, projects) => ipcRenderer.invoke("machines:copy-room", machineId, projects),
  getMachineDisk: (machineId, options) => ipcRenderer.invoke("machines:disk", machineId, options),
  cleanMachineDisk: (machineId, category) => ipcRenderer.invoke("machines:disk-clean", machineId, category),
  listMachineFiles: (machineId, path) => ipcRenderer.invoke("machines:disk-list", machineId, path),
  deleteMachineFiles: (machineId, paths, options) => ipcRenderer.invoke("machines:disk-delete", machineId, paths, options),
  listMachineProjects: (machineId) => ipcRenderer.invoke("machines:projects", machineId),
  addMachineProject: (machineId, localPath) => ipcRenderer.invoke("machines:project-add", machineId, localPath),
  cancelMachineProjectAdd: (machineId, localPath) => ipcRenderer.invoke("machines:project-add-cancel", machineId, localPath),
  onMachineProjectProgress: (callback) => {
    const listener = (_event: unknown, progress: AwsInstanceProjectProgress & { machineId: string }): void => callback(progress);
    ipcRenderer.on("machines:project-progress", listener);
    return () => ipcRenderer.off("machines:project-progress", listener);
  },
  signInMachineAccount: (request) => ipcRenderer.invoke("machines:account-sign-in", request),
  listMachineAccountSignIns: () => ipcRenderer.invoke("machines:account-sign-ins"),
  onMachineAccountSignInProgress: (callback) => {
    const listener = (_event: unknown, signIn: import("../shared/types").MachineAccountSignIn): void => callback(signIn);
    ipcRenderer.on("machines:account-sign-in-progress", listener);
    return () => ipcRenderer.off("machines:account-sign-in-progress", listener);
  },
  listRemoteVmSetups: () => ipcRenderer.invoke("machines:remote-vm-setups"),
  onRemoteVmSetupProgress: (callback) => {
    const listener = (_event: unknown, snapshot: import("../shared/types").RemoteVmSetupSnapshot): void => callback(snapshot);
    ipcRenderer.on("machines:remote-vm-setup-progress", listener);
    return () => ipcRenderer.off("machines:remote-vm-setup-progress", listener);
  },
  onMachinesUpdated: (callback: (result: MachineListResult) => void) => {
    const listener = (_event: unknown, result: MachineListResult): void => callback(result);
    ipcRenderer.on("machines:updated", listener);
    return () => ipcRenderer.off("machines:updated", listener);
  },
  getMachineStarts: () => ipcRenderer.invoke("machine-starts:view"),
  retryMachineProgram: (machineId) => ipcRenderer.invoke("machines:program-retry", machineId),
  confirmMachineStart: (requestId, startHash) => ipcRenderer.invoke("machine-starts:confirm", requestId, startHash),
  onMachineStartsChanged: (callback) => {
    const listener = (_event: unknown, view: import("../shared/machineDiskKey").MachineStartsView): void => callback(view);
    ipcRenderer.on("machine-starts:changed", listener);
    return () => ipcRenderer.off("machine-starts:changed", listener);
  },
  listScripts: () => ipcRenderer.invoke("scripts:list"),
  getScriptRevision: (request) => ipcRenderer.invoke("scripts:get-revision", request),
  getScriptRuns: (request) => ipcRenderer.invoke("scripts:runs", request),
  setScriptSecret: (request) => ipcRenderer.invoke("scripts:set-secret", request),
  deleteScriptSecret: (request) => ipcRenderer.invoke("scripts:delete-secret", request),
  setScriptEnabled: (request) => ipcRenderer.invoke("scripts:set-enabled", request),
  runScriptNow: (request) => ipcRenderer.invoke("scripts:run-now", request),
  deleteScript: (request) => ipcRenderer.invoke("scripts:delete", request),
  releaseHeldScriptMessages: (request) => ipcRenderer.invoke("scripts:release-held", request),
  discardHeldScriptMessages: (request) => ipcRenderer.invoke("scripts:discard-held", request),
  onScriptsUpdated: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ScriptsUpdatedEvent) => callback(payload);
    ipcRenderer.on("scripts:updated", listener);
    return () => ipcRenderer.removeListener("scripts:updated", listener);
  },
  listMemoryNotes: (request) => ipcRenderer.invoke("memory:list", request),
  readMemoryNote: (request) => ipcRenderer.invoke("memory:read", request),
  setMemoryNoteScope: (request) => ipcRenderer.invoke("memory:set-scope", request),
  deleteMemoryNote: (request) => ipcRenderer.invoke("memory:delete", request),
  setMemoryNoteFullContent: (request) => ipcRenderer.invoke("memory:full-content", request),
  tasksRequest: (request) => ipcRenderer.invoke("tasks:request", request),
  getTasksState: () => ipcRenderer.invoke("tasks:state"),
  watchTasks: (watching) => ipcRenderer.invoke("tasks:watch", watching),
  onTasksUpdated: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: TasksUpdatedEvent) => callback(payload);
    ipcRenderer.on("tasks:updated", listener);
    return () => ipcRenderer.removeListener("tasks:updated", listener);
  },
  openTasksBoard: (target) => ipcRenderer.invoke("tasks:open-board", target ?? {}),
  onTasksBoardTarget: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, target: TasksBoardTarget) => callback(target);
    ipcRenderer.on("tasks:board-target", listener);
    return () => ipcRenderer.removeListener("tasks:board-target", listener);
  },
  onMachinesNoticeOpened: (callback) => {
    // Asked now too: a window that opened for the click was not listening yet.
    const take = (): void => { void ipcRenderer.invoke("machines:take-notice-opened").then((clicked: boolean) => { if (clicked) callback(); }, () => undefined); };
    ipcRenderer.on("machines:notice-opened", take);
    take();
    return () => ipcRenderer.removeListener("machines:notice-opened", take);
  },
  openTaskChat: (target) => ipcRenderer.invoke("tasks:open-chat", target),
  onTaskChatOpen: (callback) => {
    // The chat waits in the main process until taken: asked now (a window
    // that opened for it) and each time the main process says one came.
    const take = (): void => {
      void ipcRenderer.invoke("tasks:take-chat").then((target: TaskChatTarget | undefined) => {
        if (target) callback(target);
      }, () => undefined);
    };
    const listener = (): void => take();
    ipcRenderer.on("tasks:open-chat", listener);
    take();
    return () => ipcRenderer.removeListener("tasks:open-chat", listener);
  },
  getSemanticSearchSettings: () => ipcRenderer.invoke("semantic-search:settings"),
  setSemanticSearchKey: (request) => ipcRenderer.invoke("semantic-search:set-key", request),
  removeSemanticSearchKey: () => ipcRenderer.invoke("semantic-search:remove-key"),
  listMachineInactivityQuestions: (): Promise<MachineInactivityQuestion[]> => ipcRenderer.invoke("machines:inactivity-questions"),
  answerMachineInactivity: (request: AnswerMachineInactivityRequest): Promise<MachineInactivityQuestion[]> =>
    ipcRenderer.invoke("machines:inactivity-answer", request),
  onMachineInactivityQuestions: (callback: (questions: MachineInactivityQuestion[]) => void) => {
    const listener = (_event: unknown, questions: MachineInactivityQuestion[]): void => callback(questions);
    ipcRenderer.on("machines:inactivity-questions", listener);
    return () => ipcRenderer.off("machines:inactivity-questions", listener);
  },
  onArtifactsUpdated: (callback: (event: ArtifactsUpdatedEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ArtifactsUpdatedEvent) => callback(payload);
    ipcRenderer.on("artifacts:updated", listener);
    return () => ipcRenderer.removeListener("artifacts:updated", listener);
  },
  openPaperWindow: (request) => ipcRenderer.invoke("papers:open-window", request),
  getPaperWindow: () => ipcRenderer.invoke("papers:window"),
  onPaperWindow: (callback) => listen("papers:window", callback),
  changePaperTabs: (change) => ipcRenderer.send("papers:tabs", change),
  getPapersInWindows: () => ipcRenderer.invoke("papers:in-windows"),
  onPapersInWindows: (callback) => listen("papers:in-windows", callback),
  getPaperChat: (conversationId) => ipcRenderer.invoke("papers:chat", conversationId),
  onPaperChat: (callback) => listen("papers:chat", callback),
  resyncReviewProgress: (key) => ipcRenderer.invoke("conversations:resync-progress", key),
  onReviewProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: import("../shared/types/desktopProgress").DesktopProgress) => callback(progress);
    ipcRenderer.on("conversations:review-progress", listener);
    return () => ipcRenderer.removeListener("conversations:review-progress", listener);
  },
  onConversationDeleted: (callback: (conversationId: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, conversationId: string) => callback(conversationId);
    ipcRenderer.on("conversations:deleted", listener);
    return () => ipcRenderer.removeListener("conversations:deleted", listener);
  },
  onConversationUpdated: (callback: (conversation: ConversationUpdate) => void) => {
    if (!conversationListeners.size) ipcRenderer.on("conversations:updated", receiveChatUpdate);
    conversationListeners.add(callback);
    return () => {
      conversationListeners.delete(callback);
      if (!conversationListeners.size) ipcRenderer.removeListener("conversations:updated", receiveChatUpdate);
    };
  },
  getChatPromptSuggestions: (conversationId: string) => ipcRenderer.invoke("chat:get-prompt-suggestions", conversationId),
  onChatPromptSuggestions: (callback: (update: ChatPromptSuggestionsUpdate) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, update: ChatPromptSuggestionsUpdate) => callback(update);
    ipcRenderer.on("chat:prompt-suggestions", listener);
    return () => ipcRenderer.removeListener("chat:prompt-suggestions", listener);
  },
  getChatBackgroundTasks: (conversationId: string) => ipcRenderer.invoke("chat:get-background-tasks", conversationId),
  getBackgroundTaskMembersByChat: () => ipcRenderer.invoke("chat:get-background-task-members"),
  getChatEnvironmentPending: (conversationId: string) => ipcRenderer.invoke("chat:get-environment-pending", conversationId),
  onChatBackgroundTasks: (callback: (event: ChatBackgroundTasksEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, update: ChatBackgroundTasksEvent) => callback(update);
    ipcRenderer.on("chat:background-tasks", listener);
    return () => ipcRenderer.removeListener("chat:background-tasks", listener);
  }
};

contextBridge.exposeInMainWorld("consensus", bridge);

// The terminal port: a MessagePort cannot cross contextBridge, so the
// preload hands it to the page the way Electron documents for isolated
// worlds. Must match TERMINAL_PORT_WINDOW_MESSAGE in shared/terminal.ts (a
// sandboxed preload cannot load that file at run time).
// The preload compiles without the DOM library, so the page is typed here.
const page = globalThis as unknown as {
  postMessage(message: unknown, targetOrigin: string, transfer?: unknown[]): void;
};
ipcRenderer.on("terminal:port", (event) => {
  page.postMessage({ type: "accordagents:terminal-port" }, "*", event.ports);
});
