import { ipcMain } from "electron";
import type {
  ProjectTreeCloseRequest,
  ProjectTreeFilterRequest,
  ProjectTreeIgnoredRequest,
  ProjectTreeListRequest
} from "../../../shared/types";
import type { DesktopApp } from "../desktopApp";
import { assertAppPage } from "../windows";

/** The project files tree of the chat's side panel: only the app's own page may list the project's folders. */
export function registerProjectTreeIpc(desktopApp: DesktopApp): void {
  const service = () => desktopApp.projectTreeService;
  const guard = (event: Electron.IpcMainInvokeEvent): void => assertAppPage(desktopApp, event, "The project tree", "project-tree.refused-sender");

  ipcMain.handle("project-tree:list", (event, request: ProjectTreeListRequest) => {
    guard(event);
    return service().list(request);
  });
  ipcMain.handle("project-tree:close", (event, request: ProjectTreeCloseRequest) => {
    guard(event);
    service().close(request);
  });
  ipcMain.handle("project-tree:close-project", (event, root: unknown) => {
    guard(event);
    service().closeProject(root);
  });
  ipcMain.handle("project-tree:refresh", (event, conversationId: unknown) => {
    guard(event);
    return service().refresh(conversationId);
  });
  ipcMain.handle("project-tree:git", (event, conversationId: unknown) => {
    guard(event);
    return service().git(conversationId);
  });
  ipcMain.handle("project-tree:ignored", (event, request: ProjectTreeIgnoredRequest) => {
    guard(event);
    return service().ignored(request);
  });
  ipcMain.handle("project-tree:filter", (event, request: ProjectTreeFilterRequest) => {
    guard(event);
    return service().filter(request);
  });
}
