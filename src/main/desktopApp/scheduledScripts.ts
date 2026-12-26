import path from "node:path";
import { app } from "electron";
import { ScriptService } from "../services/scripts";
import { ScriptHub } from "../services/scriptHub";
import { ChatScripts, scriptsElsewhere } from "../services/scriptHosts";
import { ScriptMoves } from "../services/scriptMoves";
import { ScriptSecretStore, ScriptStore, atomicWrite, readJson } from "../services/scriptStore";
import { hostPlatform } from "../platform";
import type { ChatScriptsElsewhereOperation } from "../../shared/machineLink";
import { SCRIPT_DESKTOP_HOST_ID } from "../../shared/scripts";
import { emitReviewProgress } from "./chatServices";
import { sendToMainWindow } from "./windowState";
import type { DesktopApp } from "./desktopApp";

export function createScheduledScripts(desktopApp: DesktopApp): void {
  desktopApp.scriptService = new ScriptService({
    store: new ScriptStore(path.join(app.getPath("userData"), "scripts")),
    secrets: new ScriptSecretStore(path.join(app.getPath("userData"), "script-secrets.json"), hostPlatform().secrets),
    hostId: SCRIPT_DESKTOP_HOST_ID,
    hostLabel: process.platform === "darwin" ? "This Mac" : "This computer",
    hostPhrase: process.platform === "darwin" ? "this Mac" : "this computer",
    tokens: desktopApp.appMcpService,
    chat: {
      describeChat: (chatId) => desktopApp.chatService.describeChatForScripts(chatId),
      postScriptMessage: (input) => desktopApp.chatService.postScriptMessage({ ...input, progress: (progress) => emitReviewProgress(desktopApp, progress) })
    },
    // Settings → Environment, read at every run: a changed variable reaches
    // the next run.
    environment: {
      values: (names) => desktopApp.settingsService.agentEnvironmentValues(names),
      names: () => desktopApp.settingsService.agentEnvironmentNames()
    },
    node: { command: "node", env: {} },
    debugLog: (event, payload) => {
      void desktopApp.debugLogService.write(event, payload);
    },
    onChanged: () => broadcastScripts(desktopApp, [])
  });

  // Every script the desktop can show: its own and those on its machines.
  desktopApp.scriptHub = new ScriptHub(desktopApp.scriptService, () => desktopApp.machineLinkService);

  /** Machines to ask afresh in the next broadcast; undefined means all. */
  desktopApp.scriptsRefresh = new Set();

  /** Lists can take seconds; one that finishes after a newer one is dropped. */
  desktopApp.scriptsBroadcastSeq = 0;

  // A task goes after its member to another computer; this one leads it.
  desktopApp.scriptMoves = createScriptMoves(desktopApp);
  desktopApp.scriptHub.setMoves(desktopApp.scriptMoves);
  desktopApp.chatService.scheduledTasks.moves = desktopApp.scriptMoves;

  desktopApp.chatService.setScriptHost(new ChatScripts(
    desktopApp.scriptService,
    (conversationId, operation) => scriptsElsewhere(desktopApp.scriptHub, SCRIPT_DESKTOP_HOST_ID, conversationId, operation),
    // A scheduled task the User approved on this computer is its first use.
    () => desktopApp.usageMilestones?.reach("scheduled_task_created")
  ));

  desktopApp.appMcpService.setScriptApiHandler((context, _route, body) => desktopApp.scriptService.postFromScript(context, body));
}

function createScriptMoves(desktopApp: DesktopApp): ScriptMoves {
  const file = path.join(app.getPath("userData"), "script-moves.json");
  const machines = () => desktopApp.settingsService.listMachines();
  const { scheduledTasks } = desktopApp.chatService;
  return new ScriptMoves({
    hub: desktopApp.scriptHub,
    read: () => readJson(file),
    write: (moves) => atomicWrite(file, JSON.stringify(moves)),
    member: (conversationId, participantId) => scheduledTasks.movingMember(conversationId, participantId),
    hostExists: async (hostId) => hostId === SCRIPT_DESKTOP_HOST_ID || (await machines()).some((machine) => machine.id === hostId),
    hostPhrase: (hostId) => desktopApp.scriptHub.hostPhrase(hostId),
    tell: (conversationId, line) => scheduledTasks.tellTaskMoved(conversationId, line),
    onChanged: () => broadcastScripts(desktopApp, []),
    log: (event, payload) => { void desktopApp.debugLogService.write(event, payload); }
  });
}

/** A member on a machine asks about its chat's tasks on the User's other
 *  computers: only in a chat that has a member there. */
export async function machineChatScripts(
  desktopApp: DesktopApp, machineId: string, conversationId: string, operation: ChatScriptsElsewhereOperation
): Promise<unknown> {
  const chat = await desktopApp.chatService.describeChatForScripts(conversationId);
  if (!chat?.participants.some((participant) => participant.homeMachineId === machineId)) throw new Error("No member of that chat works on this machine.");
  return scriptsElsewhere(desktopApp.scriptHub, machineId, conversationId, operation);
}

/** Tells the window the scripts changed. Only the machines that said so are
 *  asked again; the rest are shown from their last answer. */
export function broadcastScripts(desktopApp: DesktopApp, refresh?: string[]): void {
  if (!refresh) desktopApp.scriptsRefresh = undefined;
  else for (const machineId of refresh) desktopApp.scriptsRefresh?.add(machineId);
  if (desktopApp.scriptsUpdatedTimer) return;
  desktopApp.scriptsUpdatedTimer = setTimeout(() => {
    desktopApp.scriptsUpdatedTimer = undefined;
    const machines = desktopApp.scriptsRefresh ? [...desktopApp.scriptsRefresh] : undefined;
    desktopApp.scriptsRefresh = new Set();
    const seq = ++desktopApp.scriptsBroadcastSeq;
    void desktopApp.scriptHub.list(machines)
      .then((scripts) => { if (seq === desktopApp.scriptsBroadcastSeq) sendToMainWindow(desktopApp, "scripts:updated", { scripts }); })
      .catch(() => undefined);
  }, 150);
}
