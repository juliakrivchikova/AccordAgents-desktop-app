import { ipcMain } from "electron";
import { parseComposerDraftEntries, parseComposerDraftKeys, parseComposerDraftOwner, parseComposerDraftWrites } from "../../services/composerDrafts";
import type { DesktopApp } from "../desktopApp";

/** The composer's unsent drafts, kept in the profile (services/composerDrafts.ts). */
export function registerComposerDraftsIpc(desktopApp: DesktopApp): void {
  const drafts = () => desktopApp.composerDraftStore;
  ipcMain.handle("drafts:load", () => drafts().load());
  ipcMain.handle("drafts:write", (_event, writes: unknown) => drafts().write(parseComposerDraftWrites(writes)));
  ipcMain.handle("drafts:replace", (_event, entries: unknown, owner: unknown, leave: unknown) => (
    drafts().replaceAll(parseComposerDraftEntries(entries), parseComposerDraftOwner(owner), parseComposerDraftKeys(leave))
  ));
  ipcMain.handle("drafts:set-owner", (_event, owner: unknown) => drafts().setOwner(parseComposerDraftOwner(owner)));
}
