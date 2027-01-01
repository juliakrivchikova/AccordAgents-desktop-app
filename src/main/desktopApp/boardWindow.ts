import path from "node:path";
import { BrowserWindow } from "electron";

import { t } from "../../shared/i18n";
import type { TaskChatTarget, TasksBoardTarget } from "../../shared/tasks";
import { MAIN_DIRECTORY } from "../mainDirectory";
import { CRASH_REPORTS_ACTIVE_ARG, crashReportingActive } from "../services/crashReporting";
import { bringWindowForward, showNewWindow, showOnCreate } from "../services/backgroundTestCopy";
import type { DesktopApp } from "./desktopApp";
import { createWindow, followScreens, openAppWindow, openExternalUrl, sizeOnScreen, tellFullScreen } from "./windows";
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
    if (existing.webContents.isCrashed()) loadBoard(existing, target);
    else existing.webContents.send("tasks:board-target", target);
    return;
  }
  const size = { width: 1280, height: 800, minWidth: 900, minHeight: 560 };
  const window = new BrowserWindow({
    ...sizeOnScreen(size),
    title: t("Tasks"),
    show: showOnCreate(),
    backgroundColor: desktopApp.windowBackgroundColor ?? "#f7f7f8",
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 16 } } : {}),
    webPreferences: {
      preload: path.join(MAIN_DIRECTORY, "../preload/index.js"),
      additionalArguments: crashReportingActive() ? [CRASH_REPORTS_ACTIVE_ARG] : [],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  showNewWindow(window);
  followScreens(window, size);
  desktopApp.boardWindow = window;
  void desktopApp.debugLogService.write("tasks.board-window.opened", { windowId: window.id });
  tellFullScreen(window);
  // Its own page only: a link out goes to the browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void openExternalUrl(url).catch(() => undefined);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  // "Tasks" in the Window menu, not the page's own title (the app's name, as on the main window).
  window.on("page-title-updated", (event) => event.preventDefault());
  window.on("closed", () => {
    if (desktopApp.boardWindow === window) desktopApp.boardWindow = undefined;
  });
  loadBoard(window, target);
}

function loadBoard(window: BrowserWindow, target: TasksBoardTarget): void {
  const hash = tasksBoardHash(target);
  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) void window.loadURL(`${devServerUrl}#${hash}`);
  else void window.loadFile(path.join(MAIN_DIRECTORY, "../../renderer/index.html"), { hash });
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
