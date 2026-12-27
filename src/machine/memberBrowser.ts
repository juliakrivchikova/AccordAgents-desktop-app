import path from "node:path";
import { chatFolders, memberBrowserTools } from "../main/browserWiring";
import type { AppMcpService } from "../main/services/appMcp";
import type { ChatService } from "../main/services/chat";
import type { MachineHostService } from "../main/services/machineHost";
import { MachineBrowser } from "../main/services/machineBrowser/machineBrowser";
import type { StorageService } from "../main/services/storage";
import { rootHelperKnows } from "./diskPass";

/** The browser of this machine's members (services/machineBrowser). */
export function createMemberBrowser({ userData, storage, chat, appMcp, host, log }: {
  userData: string;
  storage: StorageService;
  chat: ChatService;
  appMcp: AppMcpService;
  host: () => MachineHostService | undefined;
  log: (event: string, payload: Record<string, unknown>) => void;
}): MachineBrowser {
  const browser = new MachineBrowser({
    ...chatFolders(storage, userData),
    dataDir: path.join(userData, "browser"),
    supported: machineHasBrowser,
    tell: (news) => host()?.tellBrowser(news) ?? false,
    openViewRoom: async (handlers) => {
      const link = host();
      if (!link) throw new Error("This machine is not connected yet.");
      return link.openViewRoom(handlers);
    },
    log
  });
  appMcp.setBrowserTools(memberBrowserTools({ browser, chat, storage, log }));
  chat.setConversationDeletedHandler(async ({ id }) => browser.forgetChat(id));
  return browser;
}

/** A browser is for amd64 and arm64 Linux, and starts with a root helper
 *  that knows how: one of an older program is renewed by the watchdog. */
function machineHasBrowser(): boolean {
  return process.platform === "linux" && (process.arch === "x64" || process.arch === "arm64") && rootHelperKnows("browser");
}
