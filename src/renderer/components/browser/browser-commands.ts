import { toast } from "sonner";

import type { BrowserCommand, BrowserPreferencesUpdate, BrowserServerCommand } from "../../../shared/browser";
import { cleanIpcError } from "../../lib/ipc-error";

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

/** `machineId`: a server of the project's copy there. */
export const devServerCommand = (conversationId: string, command: BrowserServerCommand, machineId?: string): Promise<void> =>
  run(window.consensus.browserServerCommand(conversationId, command, machineId));

export const updateBrowserPreferences = (update: BrowserPreferencesUpdate): Promise<void> =>
  run(window.consensus.updateBrowserPreferences(update));

export const clearBrowserData = (machineId?: string): Promise<void> => run(window.consensus.clearBrowserData(machineId));
