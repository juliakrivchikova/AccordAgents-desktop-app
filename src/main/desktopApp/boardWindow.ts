import { t } from "../../shared/i18n";
import type { TaskChatTarget, TasksBoardTarget } from "../../shared/tasks";
import { bringWindowForward } from "../services/backgroundTestCopy";
import type { DesktopApp } from "./desktopApp";
import { loadSidePage, openSideWindow } from "./sideWindow";
import { createWindow, openAppWindow } from "./windows";
import { sendToMainWindow } from "./windowState";

/** How the board's page is asked for: its hash names the window and where it opens. */
export function tasksBoardHash(target: TasksBoardTarget): string {
  const query = new URLSearchParams();
  if (target.project !== undefined) query.set("project", target.project);
  if (target.chat) query.set("chat", target.chat);
  if (target.taskId) query.set("task", target.taskId);
  const text = query.toString();
  return text ? `tasks?${text}` : "tasks";
}

function cleanTarget(raw: unknown): TasksBoardTarget {
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const text = (key: string): string | undefined => typeof value[key] === "string" ? value[key] as string : undefined;
  return {
    ...(text("project") !== undefined ? { project: text("project") } : {}),
    ...(text("chat") ? { chat: text("chat") } : {}),
    ...(text("taskId") ? { taskId: text("taskId") } : {})
  };
}

/**
 * The task board: one window of its own (the User's concept, 2026-12-01),
 * the app's page with the same bridge, opened at a project, a chat or a
 * task; opened again, the same window comes forward and goes there.
 */
export function openTasksBoard(desktopApp: DesktopApp, raw: unknown): void {
  const target = cleanTarget(raw);
  const existing = desktopApp.boardWindow;
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    bringWindowForward(existing);
    if (existing.webContents.isCrashed()) loadSidePage(existing, tasksBoardHash(target));
    else existing.webContents.send("tasks:board-target", target);
    return;
  }
  const window = openSideWindow(desktopApp, { title: t("Tasks"), size: { width: 1280, height: 800, minWidth: 900, minHeight: 560 }, hash: tasksBoardHash(target) });
  desktopApp.boardWindow = window;
  void desktopApp.debugLogService.write("tasks.board-window.opened", { windowId: window.id });
  window.on("closed", () => {
    if (desktopApp.boardWindow === window) desktopApp.boardWindow = undefined;
  });
}

/**
 * Open in chat from the board: the main window comes forward (made again if
 * it was closed) on the chat, at a message of it. The chat waits here until
 * the main window's page takes it (takeTaskChat): told now when it listens,
 * else it asks as it starts, so a window still loading does not miss it.
 * False for a chat this computer does not have: what is open stays.
 */
export async function openTaskChat(desktopApp: DesktopApp, raw: unknown): Promise<boolean> {
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  if (typeof value.conversationId !== "string" || !value.conversationId) return false;
  // One that could not be looked up opens as usual, and the main window says what is wrong.
  if (await desktopApp.storageService.conversationRepoPath(value.conversationId).catch(() => ({})) === undefined) return false;
  const target: TaskChatTarget = {
    conversationId: value.conversationId,
    ...(typeof value.messageId === "string" && value.messageId ? { messageId: value.messageId } : {}),
    ...(typeof value.approvalId === "string" && value.approvalId ? { approvalId: value.approvalId } : {}),
    ...(typeof value.participantId === "string" && value.participantId ? { participantId: value.participantId } : {}),
    ...(typeof value.artifactId === "string" && value.artifactId ? { artifactId: value.artifactId } : {})
  };
  // One whose page crashed is loaded again and asks for the chat as it starts.
  let window = openAppWindow(desktopApp);
  if (window?.webContents.isCrashed()) window.webContents.reload();
  if (!window) {
    createWindow(desktopApp);
    window = desktopApp.mainWindow;
  }
  if (!window || window.isDestroyed()) return true;
  if (window.isMinimized()) window.restore();
  bringWindowForward(window, { stealFocus: true });
  desktopApp.pendingTaskChat = target;
  sendToMainWindow(desktopApp, "tasks:open-chat");
  return true;
}

/** The chat a main window that just opened is to show (asked once by its page). */
export function takeTaskChat(desktopApp: DesktopApp): TaskChatTarget | undefined {
  const target = desktopApp.pendingTaskChat;
  desktopApp.pendingTaskChat = undefined;
  return target;
}
