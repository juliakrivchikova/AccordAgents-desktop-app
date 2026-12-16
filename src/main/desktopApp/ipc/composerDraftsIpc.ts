import { ipcMain } from "electron";
import { parseBrowserDraftSnapshot, parseComposerDraftWrites, parseDraftPage } from "../../services/composerDrafts";
import type { DesktopApp } from "../desktopApp";

/** The composer's unsent drafts, kept in the profile (services/composerDrafts.ts). */
export function registerComposerDraftsIpc(desktopApp: DesktopApp): void {
  const drafts = () => desktopApp.composerDraftStore;
  ipcMain.handle("drafts:load", (_event, browser: unknown, page: unknown) => drafts().load(parseBrowserDraftSnapshot(browser), parseDraftPage(page)));
  ipcMain.handle("drafts:write", (_event, writes: unknown, page: unknown) => drafts().write(parseComposerDraftWrites(writes), parseDraftPage(page)));
  // A closing window's last changes, sent without waiting for an answer:
  // the main process writes them after what it is writing, queued at once
  // so a quit that follows waits for them (ComposerDraftStore.busy).
  ipcMain.on("drafts:write-on-close", (_event, writes: unknown, page: unknown) => {
    let written: Promise<string[]>;
    try {
      written = drafts().write(parseComposerDraftWrites(writes), parseDraftPage(page));
    } catch (error) {
      written = Promise.reject(error);
    }
    void written.then((failed) => {
      if (failed.length > 0) void desktopApp.debugLogService.write("composer-drafts.write-on-close-failed", { drafts: failed.length });
    }, (error: unknown) => {
      void desktopApp.debugLogService.write("composer-drafts.write-on-close-failed", { error: error instanceof Error ? error.message : String(error) });
    });
  });
}
