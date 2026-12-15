import { ipcMain } from "electron";
import { parseBrowserDraftSnapshot, parseComposerDraftWrites } from "../../services/composerDrafts";
import type { DesktopApp } from "../desktopApp";

/** The composer's unsent drafts, kept in the profile (services/composerDrafts.ts). */
export function registerComposerDraftsIpc(desktopApp: DesktopApp): void {
  const drafts = () => desktopApp.composerDraftStore;
  ipcMain.handle("drafts:load", (_event, browser: unknown) => drafts().load(parseBrowserDraftSnapshot(browser)));
  ipcMain.handle("drafts:write", (_event, writes: unknown) => drafts().write(parseComposerDraftWrites(writes)));
  // A closing window's last changes, sent without waiting for an answer:
  // the main process writes them after what it is writing.
  ipcMain.on("drafts:write-on-close", (_event, writes: unknown) => {
    void Promise.resolve().then(() => drafts().write(parseComposerDraftWrites(writes))).then((failed) => {
      if (failed.length > 0) void desktopApp.debugLogService.write("composer-drafts.write-on-close-failed", { drafts: failed.length });
    }, (error: unknown) => {
      void desktopApp.debugLogService.write("composer-drafts.write-on-close-failed", { error: error instanceof Error ? error.message : String(error) });
    });
  });
}
