import { toast } from "sonner";

import type { BrowserCommand, BrowserPreferencesUpdate, BrowserServerCommand } from "../../../shared/browser";
import { cleanIpcError } from "../../lib/ipc-error";
import { setChatSlotPanel } from "../chat/chat-right-panel-store";

async function run(action: Promise<unknown>): Promise<void> {
  try {
    await action;
  } catch (error) {
    toast.error(cleanIpcError(error) || "The browser could not do this.");
  }
}

/** What the User does in the browser panel; a refusal is told in a notice. */
export const browserCommand = (conversationId: string, command: BrowserCommand): Promise<void> =>
  run(window.consensus.browserCommand(conversationId, command));

/** Shows a page in the chat's browser panel: in the tab that has it, else in a new one. */
export function openInBrowserPanel(conversationId: string, url: string): void {
  setChatSlotPanel(conversationId, { kind: "browser" });
  void browserCommand(conversationId, { type: "open", address: url, reuseTab: true });
}

export const devServerCommand = (conversationId: string, command: BrowserServerCommand): Promise<void> =>
  run(window.consensus.browserServerCommand(conversationId, command));

export const updateBrowserPreferences = (update: BrowserPreferencesUpdate): Promise<void> =>
  run(window.consensus.updateBrowserPreferences(update));

export const clearBrowserData = (): Promise<void> => run(window.consensus.clearBrowserData());
