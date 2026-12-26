import path from "node:path";
import { randomUUID } from "node:crypto";
import { app } from "electron";
import { NATIVE_PROCESS_REGISTRY_FILE, usesNativeProcessRegistry } from "../services/nativeProcessRegistry";
import { quitStep } from "../terminal/quitConfirmation";
import { createArtifactToolDispatcher, urgentAlertOutboxStore, wireArtifactToolHandler, wireMemoryToolHandler, wireTaskToolHandler, wireUrgentAlertToolHandler } from "../appToolWiring";
import { BrowserTools } from "../services/browser/browserTools";
import { toolPermissionPolicyFor } from "../services/chat/approvals/toolPermissionRules";
import { chatParticipants } from "../services/chat/members/identity";
import { liveRunPositions } from "../services/chat/turns/liveRunPositions";
import { DesktopTasks } from "../services/desktopTasks";
import { appSkillsSourceRoot } from "./agentDetection";
import { TaskSync } from "../services/taskSync";
import { BROWSER_PERMISSION_TOOL } from "../../shared/toolPermissionScope";
import { memoryProjectName, type MemoryOwnerListValue, type MemorySettingsListRequest, type MemorySettingsListResult } from "../../shared/memory";
import { MachineApprovalExecutor } from "../services/machineApprovalExecutor";
import { readOwnProcessIdentity } from "../services/processTermination";
import { MachineChoiceExecutor, MachineMentionExecutor } from "../services/chatActionNativeClaims";
import type { ChatCardAppliers } from "../services/chatCards";
import { AvatarStudioService } from "../services/avatarStudio";
import { emitReviewProgress } from "./chatServices";
import { sendToAppWindows, sendToMainWindow } from "./windowState";
import { MAIN_DIRECTORY } from "../mainDirectory";
import type { DesktopApp } from "./desktopApp";

export function wireAppTools(desktopApp: DesktopApp): void {
  // A deleted chat reaches every other device through the User's server (its
  // deletion is an operation there, which every device applies).
  desktopApp.chatService.setConversationDeletedHandler(async (conversation) => {
    sendToMainWindow(desktopApp, "conversations:deleted", conversation.id);
    desktopApp.browserService.forgetChat(conversation.id);
  });

  desktopApp.avatarStudioService = new AvatarStudioService({
    cliRunner: desktopApp.cliAgentRunner,
    workRoot: path.join(app.getPath("userData"), "avatar-studio"),
    promptRoot: path.join(MAIN_DIRECTORY, "prompts"),
    debugLogs: desktopApp.debugLogService
  });

  // Scratch pictures never outlive the app: sweep whatever an earlier session left
  // behind, and cancel live draws on quit.
  void desktopApp.avatarStudioService.shutdown();

  app.on("before-quit", quitStep(desktopApp.quitConfirmation, () => {
    void desktopApp.avatarStudioService.shutdown();
  }));

  desktopApp.dispatchArtifactTool = createArtifactToolDispatcher(desktopApp.artifactService);
  wireArtifactToolHandler(desktopApp.appMcpService, desktopApp.chatService, desktopApp.dispatchArtifactTool, () => desktopApp.serverChatLink);

  // Members' memory lives on the User's server only (shared/memory.ts).
  wireMemoryToolHandler(desktopApp.appMcpService, desktopApp.chatService, () => desktopApp.serverChatLink, () => desktopApp.usageMilestones?.reach("memory_note_written"),
    (provider, cwd) => desktopApp.cliMemorySync.ownMemoryPlaces(provider, cwd), appSkillsSourceRoot);

  desktopApp.appMcpService.setBrowserTools(new BrowserTools({
    browser: desktopApp.browserService,
    askUser: (actor, request, signal) => desktopApp.chatService.requestToolPermissionFromTool(actor, request, signal),
    allowedInChat: async ({ conversationId, participantId }) => {
      const chat = await desktopApp.storageService.getConversation(conversationId);
      const member = chat && chatParticipants(chat).find(({ id }) => id === participantId);
      // Kept while the member's turn lasts: without the chat's messages.
      const rules = chat && { ...chat, messages: [] };
      return (url) => Boolean(rules && member && toolPermissionPolicyFor(rules, member, BROWSER_PERMISSION_TOOL, { url }));
    },
    turnRuns: (runId) => runId !== undefined && liveRunPositions.has(runId),
    opened: (actor, url) => desktopApp.chatService.noteOpenedSite(actor.runId, url),
    log: (event, payload) => void desktopApp.debugLogService.write(event, payload)
  }));

  // Tasks and boards live on the User's server only (shared/tasks.ts); the
  // windows showing them are told when they change.
  // The computer reads what changed on the server (members on a cloud
  // machine change tasks without it) and tells a chat's main session when
  // someone else blocks or closes one of its tasks.
  desktopApp.desktopTasks = new DesktopTasks({
    access: () => desktopApp.serverChatLink,
    broadcast: (event) => sendToAppWindows(desktopApp, "tasks:updated", event),
    log: (event, payload) => void desktopApp.debugLogService.write(event, payload),
    onChanges: (changes, after) => desktopApp.chatService.tasks.tasksChanged(changes, after),
    cursor: taskChangesCursor(desktopApp),
    onHeadChanged: () => void desktopApp.taskSync.refresh()
  });
  // Each open task's plan and live state, from this computer's chats.
  desktopApp.taskSync = new TaskSync({
    access: () => desktopApp.serverChatLink,
    log: (event, payload) => void desktopApp.debugLogService.write(event, payload),
    // The board shows a step or a wait as soon as it is on the server.
    onSynced: () => desktopApp.desktopTasks.changed(),
    // Background tasks only (no turn) are their own state on a task.
    backgroundTasks: (conversationId) => desktopApp.chatService.backgroundTasksForConversation(conversationId),
    // A chat nothing changed in since the start, whose tasks had background work.
    readChat: (conversationId) => desktopApp.storageService.getConversation(conversationId)
  });
  desktopApp.chatService.onBackgroundTasksChanged((event) => desktopApp.taskSync.noteBackground(event));
  desktopApp.chatService.tasks.setAccess(() => desktopApp.serverChatLink, () => desktopApp.desktopTasks.changed(), () => desktopApp.desktopTasks.refresh());
  // Messages to other chats and new chats: the server writes them.
  desktopApp.chatService.crossChat.setAccess(() => desktopApp.serverChatLink);
  wireTaskToolHandler(desktopApp.appMcpService, () => desktopApp.serverChatLink, () => desktopApp.desktopTasks.changed());

  // Urgent alerts go through the User's server; while it cannot take one,
  // its card stands in the chat here and the alert waits to go there.
  desktopApp.urgentAlertOutbox = wireUrgentAlertToolHandler(desktopApp.appMcpService, {
    access: () => desktopApp.serverChatLink,
    store: urgentAlertOutboxStore(desktopApp.storageService.hub()),
    cards: desktopApp.chatService.unsentAlertCards,
    serverCards: desktopApp.chatService.unsentAlertCards,
    log: (event, payload) => { void desktopApp.debugLogService.write(event, payload); }
  });
  desktopApp.chatService.setConnectorSignedInObserver(() => desktopApp.usageMilestones?.reach("connector_signed_in"));
  desktopApp.chatService.setCardAppliers(() => localCardAppliers(desktopApp));
  desktopApp.activeReviews = new Map<string, AbortController>();
  desktopApp.activeChatCreations = new Set<AbortController>();

  app.on("before-quit", quitStep(desktopApp.quitConfirmation, () => {
    for (const controller of desktopApp.activeChatCreations) controller.abort();
  }));
}

/** Settings → Memory: every note on the User's server, with the names of
 *  the roles and chats they are kept for. */
export async function listMemoryNotesForSettings(desktopApp: DesktopApp, request: MemorySettingsListRequest | undefined): Promise<MemorySettingsListResult> {
  const query: MemorySettingsListRequest = {
    ...(typeof request?.query === "string" && request.query.trim() ? { query: request.query.trim() } : {}),
    ...(typeof request?.tag === "string" && request.tag.trim() ? { tag: request.tag.trim() } : {}),
    ...(request?.kind ? { kind: request.kind } : {}),
    ...(request?.scope ? { scope: request.scope } : {}),
    ...(request?.archived ? { archived: true } : {})
  };
  const result = await desktopApp.serverChatLink.memory<MemoryOwnerListValue>({ action: "list", ...query });
  if (!result.ok) {
    if (result.error.code === "server_unavailable") return { status: "unavailable", notes: [], truncated: false, message: result.error.message, roleLabels: {}, chatTitles: {} };
    throw new Error(result.error.message);
  }
  const settings = await desktopApp.settingsService.getPublicSettings();
  const roleLabels = Object.fromEntries(settings.chatRoleConfigs.map((role) => [role.id, role.label]));
  // One read for the titles of the notes' chats; a chat missing here was deleted.
  const chatIds = [...new Set(result.value.notes.flatMap((note) => note.conversationId ? [note.conversationId] : []))];
  // The projects a note can be moved to; without them the list still opens.
  const [chatTitles, projectPaths] = await Promise.all([
    desktopApp.storageService.conversationTitles(chatIds),
    desktopApp.storageService.chatProjectPaths().catch(() => [] as string[])
  ]);
  const projects = [...new Map(
    projectPaths.filter((projectPath) => projectPath.trim())
      .map((projectPath) => [projectPath.trim().replace(/[\\/]+$/, ""), projectPath.trim()])
  ).values()].sort((left, right) => memoryProjectName(left).localeCompare(memoryProjectName(right)) || left.localeCompare(right));
  // No task status is shown (an older server still lists them).
  return { status: "ok", notes: result.value.notes.filter((note) => note.kind !== "status"), truncated: result.value.truncated, roleLabels, chatTitles, projects };
}

/** This process, named the way a durable claim names its owner: one identity
 *  for every native admission this runtime takes. */
function localRuntimeIdentity(desktopApp: DesktopApp): Promise<{ runtimeId: string; pid: number; startedAt: string }> {
  const pending = desktopApp.runtimeIdentity ??= (async () => {
    const processIdentity = await readOwnProcessIdentity();
    if (!processIdentity) throw new Error("This runtime's process identity could not be verified.");
    return { runtimeId: randomUUID(), pid: processIdentity.pid, startedAt: processIdentity.startedAt };
  })();
  void pending.catch(() => { if (desktopApp.runtimeIdentity === pending) desktopApp.runtimeIdentity = undefined; });
  return pending;
}

function localCardAppliers(desktopApp: DesktopApp): Promise<ChatCardAppliers> {
  const pending = desktopApp.cardAppliers ??= (async () => {
    const device = await desktopApp.deviceIdentityService.getOrCreateDeviceIdentity();
    const nativeProcessDbPath = usesNativeProcessRegistry() ? path.join(app.getPath("userData"), NATIVE_PROCESS_REGISTRY_FILE) : undefined;
    return {
      approval: new MachineApprovalExecutor({
        storage: desktopApp.storageService, chat: desktopApp.chatService,
        progress: (progress) => emitReviewProgress(desktopApp, progress),
        runtimeIdentity: () => localRuntimeIdentity(desktopApp), nativeProcessDbPath,
        codeApprover: () => device.originId
      }),
      choice: new MachineChoiceExecutor({ storage: desktopApp.storageService, chat: desktopApp.chatService,
        progress: (progress) => emitReviewProgress(desktopApp, progress), runtimeIdentity: () => localRuntimeIdentity(desktopApp), nativeProcessDbPath }),
      mention: new MachineMentionExecutor({ storage: desktopApp.storageService, chat: desktopApp.chatService,
        progress: (progress) => emitReviewProgress(desktopApp, progress), runtimeIdentity: () => localRuntimeIdentity(desktopApp) })
    };
  })();
  void pending.catch(() => { if (desktopApp.cardAppliers === pending) desktopApp.cardAppliers = undefined; });
  return pending;
}

/** Where the computer has read the server's task changes to, kept per
 *  server (a QA instance or a new server starts from its own head). */
function taskChangesCursor(desktopApp: DesktopApp): { read(): Promise<number | undefined>; write(place: number): Promise<void> } {
  const key = async (): Promise<string | undefined> => {
    const serverId = await desktopApp.serverChatLink.serverId().catch(() => undefined);
    return serverId ? `tasks.changes-read.${serverId.replace(/[^A-Za-z0-9._-]/g, "")}` : undefined;
  };
  const sql = () => desktopApp.storageService.sqlExecutor();
  return {
    read: async () => {
      const name = await key();
      if (!name) return undefined;
      const rows = await sql().queryJson<{ value: string }>(`select value from schema_meta where key = '${name}';`);
      const place = Number(rows[0]?.value);
      return Number.isSafeInteger(place) && place >= 0 ? place : undefined;
    },
    write: async (place) => {
      const name = await key();
      if (!name || !Number.isSafeInteger(place)) return;
      await sql().runSql(`insert into schema_meta(key, value) values ('${name}', '${place}') on conflict(key) do update set value = excluded.value;`);
    }
  };
}
