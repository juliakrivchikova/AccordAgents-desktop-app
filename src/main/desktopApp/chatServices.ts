import { agreedTextFile } from "./agreedTextFile";
import { pairedPhoneKey } from "./hubRoster";
import { confirmLockedChanges } from "./userPresence";
import { systemSealer } from "./serverChat";
import { diskSpace } from "../services/diskFree";
import { machineFirstChoiceSteps } from "./machineFirstChoice";
import { machineToolsScope } from "./machineToolsScope";
import os from "node:os";
import path from "node:path";
import { app, ipcMain } from "electron";
import { DesktopProgressPublisher } from "./desktopProgressPublisher";
import type { ReviewProgress } from "../../shared/types";
import { artifactMembersForConversation } from "../../shared/artifacts";
import { ArtifactClient } from "../services/artifactClient";
import { ArtifactStore } from "../services/artifactStore";
import { ChatService } from "../services/chat";
import { MachineAccountSignIns } from "../services/machineAccountSignIns";
import { MachineSignIns } from "../services/machineSignIns";
import { RemoteVmSetup } from "../services/remoteVmSetup";
import { CloudRunSetupSession } from "../services/cloudRunSetupSession";
import { runCommand } from "../services/command";
import { HostedMachines, runToItsEnd } from "../services/hostedMachines/hostedMachines";
import { HostedPreparation } from "../services/hostedMachines/hostedPrepare";
import { hostedLayout } from "../services/hostedMachines/hostLayout";
import { readThisMachine } from "../services/hostedMachines/thisMachine";
import { machineDoctorReport } from "../services/awsWorkerSetup";
import { forgetReadyProviders } from "./awsJoinedMachine";
import { machineLoader } from "./awsMachineJoin";
import { machineRuntimePayload } from "./machines";
import { PaperWindows } from "./paperWindows";
import { sendToAppWindows, sendToMainWindow } from "./windowState";
import { openExternalUrl } from "./windows";
import type { DesktopApp } from "./desktopApp";

const progressPublishers = new WeakMap<DesktopApp, DesktopProgressPublisher>();

export function publishDesktopProgress(desktopApp: DesktopApp, progress: ReviewProgress): void {
  if (progress.agentProgress?.state === "finished") {
    const chatId = desktopApp.chatService.conversationIdForRun(progress.runId);
    if (chatId) desktopApp.chatWindowUpdates.flush(chatId);
    void desktopApp.artifactService?.checkLockedText();
  }
  progressPublishers.get(desktopApp)?.publish(progress);
}

export function publishDesktopRunFailure(desktopApp: DesktopApp, runId: string, signal: AbortSignal, error: unknown): void {
  publishDesktopProgress(desktopApp, {
    runId, phase: signal.aborted ? "cancelled" : "error",
    message: error instanceof Error ? error.message : String(error), createdAt: new Date().toISOString()
  });
}

export function registerDesktopProgressIpc(desktopApp: DesktopApp, ipc: Pick<typeof ipcMain, "handle"> = ipcMain): void {
  const publisher = new DesktopProgressPublisher(packet => sendToMainWindow(desktopApp, "conversations:review-progress", packet));
  progressPublishers.set(desktopApp, publisher);
  ipc.handle("conversations:resync-progress", (event, key: unknown) =>
    event.sender === desktopApp.mainWindow?.webContents && typeof key === "string" ? publisher.reset(key) : undefined);
}

export function createChatServices(desktopApp: DesktopApp): void {
  registerDesktopProgressIpc(desktopApp);
  desktopApp.chatService = new ChatService(desktopApp.storageService, desktopApp.settingsService, desktopApp.cliAgentRunner, desktopApp.debugLogService, desktopApp.appMcpService, (conversation, update) => {
    // The renderer receives the delta form — the messages that changed plus the
    // newest window — because on a chat with thousands of messages the full
    // snapshot is tens of megabytes per update.
    desktopApp.chatWindowUpdates.queue(conversation, update, packet => sendToMainWindow(desktopApp, "conversations:updated", packet));
    desktopApp.paperWindows?.chatChanged(conversation);
    // Which members live on machines (their live progress is theirs to publish).
    desktopApp.hubPhonePublisher.noteConversation(conversation);
    // Its tasks' assignees' live state on the board.
    desktopApp.taskSync?.noteChat(conversation);
    try {
      desktopApp.usageMilestones?.observeConversation(conversation, update.messages);
    } catch {
      // Usage signals never get in the way of a chat.
    }
  }, desktopApp.userSkillsService, (progress) => emitReviewProgress(desktopApp, progress));

  desktopApp.machineSignIns = new MachineSignIns(() => desktopApp.machineLinkService, (url) => {
    void openExternalUrl(url).catch(() => undefined);
  });
  desktopApp.remoteVmSetup = new RemoteVmSetup({
    link: () => desktopApp.machineLinkService,
    signIns: desktopApp.machineSignIns,
    machine: async (machineId) => (await desktopApp.settingsService.listMachines()).find((machine) => machine.id === machineId),
    scope: (machineId) => machineToolsScope(desktopApp, machineId),
    firstChoice: machineFirstChoiceSteps(desktopApp),
    publish: (snapshot) => sendToMainWindow(desktopApp, "machines:remote-vm-setup-progress", snapshot)
  });
  desktopApp.machineAccountSignIns = new MachineAccountSignIns({
    signIns: desktopApp.machineSignIns,
    checks: async (machineId) => {
      const link = desktopApp.machineLinkService;
      if (!link) throw new Error("The connection to the server has not started yet.");
      return machineDoctorReport(await link.operateMachine(machineId, { op: "checks", scope: await machineToolsScope(desktopApp, machineId) }));
    },
    publish: (signIn) => sendToMainWindow(desktopApp, "machines:account-sign-in-progress", signIn),
    onChanged: forgetReadyProviders
  });

  const hostedLayoutNow = hostedLayout();
  const runHosted = (command: string, args: string[], options: { input?: string; timeoutMs?: number } = {}) =>
    runToItsEnd(runCommand, command, args, { ...options, primeLoginShellEnv: false });
  desktopApp.hostedPreparation = new HostedPreparation({
    layout: hostedLayoutNow,
    run: runHosted,
    user: () => os.userInfo().username,
    publish: (snapshot) => sendToMainWindow(desktopApp, "hosted:prepare-progress", snapshot)
  });
  desktopApp.hostedMachines = new HostedMachines({
    layout: hostedLayoutNow,
    run: runHosted,
    preparation: desktopApp.hostedPreparation,
    loader: () => machineLoader(machineRuntimePayload().dir),
    thisMachine: readThisMachine,
    diskSpace: () => diskSpace(hostedLayoutNow.qa ? hostedLayoutNow.root : "/"),
    publishCreation: (snapshot) => sendToMainWindow(desktopApp, "hosted:create-progress", snapshot),
    publishView: (view) => sendToMainWindow(desktopApp, "hosted:updated", view)
  });

  desktopApp.cloudRunSetupSession = new CloudRunSetupSession();
  desktopApp.hubRosterAgain = false;
  desktopApp.hubRosterRetryMs = 5_000;

  /** The server took this desktop's device list, which only its owner may set. */
  desktopApp.hubOwnerConfirmed = false;

  // Documents (artifacts) are the User's server's too (Д9): this computer keeps
  // a copy, in their own tables of the same SQLite database as conversations,
  // and writes every change through the server.
  desktopApp.artifactStore = new ArtifactStore(path.join(app.getPath("userData"), "accordagents.sqlite3"), desktopApp.sqliteExecutable);

  desktopApp.artifactService = new ArtifactClient({
    store: desktopApp.artifactStore,
    agreedText: agreedTextFile(systemSealer()),
    phoneKey: (deviceId) => pairedPhoneKey(desktopApp, deviceId),
    getMembers: async (conversationId) => {
      const opened = await desktopApp.storageService.openConversation(conversationId, 1);
      return opened?.conversation.kind === "chat" ? artifactMembersForConversation(opened.conversation) : undefined;
    },
    postNote: (conversationId, eventId, content, links) => desktopApp.chatService.postArtifactChatNote(conversationId, eventId, content, links),
    hasChat: async (conversationId) => (await desktopApp.storageService.openConversation(conversationId, 1))?.conversation.kind === "chat",
    onChanged: (conversationId) => {
      sendToAppWindows(desktopApp, "artifacts:updated", { conversationId });
      desktopApp.usageMilestones?.observeDocuments();
    },
    logger: (event, payload) => {
      void desktopApp.debugLogService.write(event, payload);
    }
  });

  desktopApp.paperWindows = new PaperWindows(desktopApp);
  desktopApp.chatService.comments.answeredPapers = (conversationId) => desktopApp.artifactService.answeredPapers(conversationId);
  desktopApp.chatService.comments.confirmLockedChanges = (answers) => desktopApp.artifactService.answerLockedChanges(answers, confirmLockedChanges);
  desktopApp.chatService.setArtifactCleanup((conversationId) => desktopApp.artifactService.deleteConversationArtifacts(conversationId));
}

// Every progress path reaches the phone (through the server), not only the
// renderer: interactive runs (chat:send, accord, compaction) pass their own
// per-run callback.
export function emitReviewProgress(desktopApp: DesktopApp, progress: ReviewProgress): void {
  publishDesktopProgress(desktopApp, progress);
  // Its plan and live step on its task.
  desktopApp.taskSync?.noteProgress(progress);
  // A local member's live text, for the phone to show from the server.
  desktopApp.hubPhonePublisher.noteProgress(progress, desktopApp.chatService.conversationIdForRun(progress.runId));
  noteUsageProgress(desktopApp, progress);
}

/** Whether a first turn's member has shown anything yet: from a local run's
 *  progress and from a machine member's. */
export function noteUsageProgress(desktopApp: DesktopApp, progress: ReviewProgress): void {
  try {
    desktopApp.usageMilestones?.observeProgress(progress);
  } catch {
    // Usage signals never get in the way of a chat.
  }
}

/** Phones paired with the User's server (the ones it admits). */
export async function hubPhones(desktopApp: DesktopApp): Promise<import("../../shared/machineTrust").TrustedDeviceRecord[]> {
  return (await desktopApp.settingsService.listTrustedDevices().catch(() => [])).filter((device) => device.role === "phone" && device.inviteId && device.phoneScope);
}
