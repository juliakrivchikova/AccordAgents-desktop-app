/** What the browser is given by the program it runs in, the same in the
 *  desktop app and on a machine (src/main/services/browser). */

import { BROWSER_PERMISSION_TOOL } from "../shared/toolPermissionScope";
import { BrowserTools } from "./services/browser/browserTools";
import type { ChatBrowser } from "./services/browser/chatBrowser";
import type { ChatService } from "./services/chat";
import { toolPermissionPolicyFor } from "./services/chat/approvals/toolPermissionRules";
import { chatParticipants } from "./services/chat/members/identity";
import { chatFolderPath } from "./services/chat/store/chatFolder";
import { liveRunPositions } from "./services/chat/turns/liveRunPositions";
import type { StorageService } from "./services/storage";

/** Where a chat's members work: its project here, else the chat's own folder. */
export function chatFolders(storage: Pick<StorageService, "conversationRepoPath">, userData: string): Pick<ChatBrowser, "projectRoot" | "chatFolder"> {
  const chatFolder = (conversationId: string): string => chatFolderPath(userData, conversationId);
  return { chatFolder, projectRoot: async (conversationId) => (await storage.conversationRepoPath(conversationId))?.repoPath || chatFolder(conversationId) };
}

/** The app_browser_* tools of the members that run here. */
export function memberBrowserTools({ browser, chat, storage, log }: {
  browser: ChatBrowser;
  chat: ChatService;
  storage: Pick<StorageService, "getConversation">;
  log: (event: string, payload: Record<string, unknown>) => void;
}): BrowserTools {
  return new BrowserTools({
    browser,
    askUser: (actor, request, signal) => chat.requestToolPermissionFromTool(actor, request, signal),
    allowedInChat: async ({ conversationId, participantId }) => {
      const conversation = await storage.getConversation(conversationId);
      const member = conversation && chatParticipants(conversation).find(({ id }) => id === participantId);
      // Kept while the member's turn lasts: without the chat's messages.
      const rules = conversation && { ...conversation, messages: [] };
      return (url) => Boolean(rules && member && toolPermissionPolicyFor(rules, member, BROWSER_PERMISSION_TOOL, { url }));
    },
    turnRuns: (runId) => runId !== undefined && liveRunPositions.has(runId),
    opened: (actor, url) => chat.noteOpenedSite(actor.runId, url),
    log
  });
}
