import { ipcMain } from "electron";
import type { HubTasksRequest } from "../../../shared/tasks";
import type { DesktopApp } from "../desktopApp";

/** Tasks and boards as the User reads and changes them (shared/tasks.ts). */
export function registerTasksIpc(desktopApp: DesktopApp): void {
  ipcMain.handle("tasks:request", (_event, request: HubTasksRequest) => {
    if (!request || typeof request !== "object" || typeof request.action !== "string") {
      return { ok: false, error: { code: "invalid_request", message: "The task request has no action." } };
    }
    return desktopApp.desktopTasks.request(request);
  });

  ipcMain.handle("tasks:state", () => desktopApp.desktopTasks.current());

  ipcMain.handle("tasks:watch", (event, watching: unknown) => {
    const contents = event.sender;
    desktopApp.desktopTasks.watch(contents.id, watching === true);
    // A window that goes away stops watching.
    if (watching === true) contents.once("destroyed", () => desktopApp.desktopTasks.watch(contents.id, false));
  });
}
