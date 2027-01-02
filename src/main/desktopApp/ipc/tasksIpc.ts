import { ipcMain } from "electron";
import type { HubTasksRequest } from "../../../shared/tasks";
import type { Given } from "../../../shared/types";
import type { DesktopApp } from "../desktopApp";
import { openTaskChat, openTasksBoard, takeTaskChat } from "../boardWindow";

/** Tasks and boards as the User reads and changes them (shared/tasks.ts). */
export function registerTasksIpc(desktopApp: DesktopApp): void {
  ipcMain.handle("tasks:request", (_event, request: Given<HubTasksRequest>) => {
    if (!request || typeof request !== "object" || typeof request.action !== "string") {
      return { ok: false, error: { code: "invalid_request", message: "The task request has no action." } };
    }
    return desktopApp.chatService.taskFiles.sent(request, (taken) => desktopApp.desktopTasks.request(taken));
  });

  ipcMain.handle("tasks:state", () => desktopApp.desktopTasks.current());

  ipcMain.handle("tasks:open-board", (_event, target: unknown) => openTasksBoard(desktopApp, target));
  ipcMain.handle("tasks:open-chat", (_event, target: unknown) => openTaskChat(desktopApp, target));
  ipcMain.handle("tasks:take-chat", () => takeTaskChat(desktopApp));

  // A window that goes away stops watching: told once per window, however
  // often it starts watching again.
  const followed = new Set<number>();
  ipcMain.handle("tasks:watch", (event, watching: unknown) => {
    const contents = event.sender;
    const id = contents.id;
    desktopApp.desktopTasks.watch(id, watching === true);
    if (watching !== true || followed.has(id)) return;
    followed.add(id);
    contents.once("destroyed", () => {
      followed.delete(id);
      desktopApp.desktopTasks.watch(id, false);
    });
  });
}
