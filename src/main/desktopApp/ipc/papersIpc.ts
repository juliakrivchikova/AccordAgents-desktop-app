import { ipcMain, type WebContents } from "electron";

import type { OpenPaperRequest, PaperTabsChange, PaperViewRequest, SharedDraft } from "../../../shared/types";
import type { DesktopApp } from "../desktopApp";
import { appWindows } from "../windowState";

/** Papers in windows of their own (paperWindows.ts), and what all windows that show papers share. */
export function registerPapersIpc(desktopApp: DesktopApp): void {
  const papers = () => desktopApp.paperWindows;
  ipcMain.handle("papers:open-window", ({ sender }, request: OpenPaperRequest) => papers().open(sender, request));
  ipcMain.handle("papers:window", ({ sender }) => papers().stateOf(sender));
  ipcMain.on("papers:tabs", ({ sender }, change: PaperTabsChange) => papers().change(sender, change));
  ipcMain.handle("papers:in-windows", () => papers().inWindows());
  ipcMain.handle("papers:chat", (_event, conversationId: string) => papers().chat(conversationId));

  const viewing = new Set<number>();
  ipcMain.handle("papers:view", ({ sender }, request: PaperViewRequest) => {
    if (!viewing.has(sender.id)) forgetWhenGone(sender);
    return papers().views.say(sender.id, request);
  });
  /** A page that goes, or is loaded anew, says nothing of what it had open. */
  const forgetWhenGone = (page: WebContents): void => {
    const { id } = page;
    viewing.add(id);
    page.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument) papers().views.forget(id); });
    page.on("render-process-gone", () => papers().views.forget(id));
    page.once("destroyed", () => {
      viewing.delete(id);
      papers().views.forget(id);
    });
  };

  // What is typed in one window is in the others at once: each writes the whole of what it has.
  ipcMain.handle("drafts:read", () => desktopApp.composerDraftStore.saved());
  ipcMain.on("drafts:share", ({ sender }, draft: SharedDraft) => {
    for (const window of appWindows(desktopApp)) if (window !== desktopApp.boardWindow && window.webContents !== sender) window.webContents.send("drafts:shared", draft);
  });
}
