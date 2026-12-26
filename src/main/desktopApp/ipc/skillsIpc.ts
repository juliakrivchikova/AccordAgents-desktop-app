import { ipcMain } from "electron";
import type {
  PluginChangeResult, PluginListRequest, PluginListResult, UserSkillDiagnosticsRequest, UserSkillListRequest, UserSkillSearchRequest
} from "../../../shared/types";
import { isPluginId, isPluginMirrorProviderKind } from "../../../shared/pluginMirror";
import { withPluginInstalls } from "../../services/pluginMirror/pluginCatalog";
import { resolvePluginListRequest } from "./pluginRequests";
import type { DesktopApp } from "../desktopApp";
import { machinesWithoutPlugins } from "../machineFirstChoice";
import { sendToMainWindow } from "../windowState";

export function registerSkillsIpc(desktopApp: DesktopApp): void {
  ipcMain.handle("skills:search", async (_event, request: UserSkillSearchRequest) => {
    const conversationId = typeof request?.conversationId === "string" ? request.conversationId : "";
    const content = typeof request?.content === "string" ? request.content : "";
    if (conversationId) {
      const conversation = await desktopApp.storageService.getConversation(conversationId);
      if (!conversation || conversation.kind !== "chat") {
        return {
          target: { participantIds: [], providerKinds: [], hasClearTargets: false },
          skills: []
        };
      }
      return desktopApp.userSkillsService.search(
        {
          conversationId: conversation.id,
          query: typeof request?.query === "string" ? request.query : "",
          content,
          limit: typeof request?.limit === "number" ? request.limit : undefined
        },
        desktopApp.chatService.userSkillRunContext(conversation, content)
      );
    }
    return desktopApp.userSkillsService.search(
      {
        query: typeof request?.query === "string" ? request.query : "",
        repoPath: typeof request?.repoPath === "string" ? request.repoPath : undefined,
        participants: Array.isArray(request?.participants) ? request.participants : [],
        content,
        limit: typeof request?.limit === "number" ? request.limit : undefined
      },
      await desktopApp.chatService.prospectiveUserSkillRunContext({
        repoPath: typeof request?.repoPath === "string" ? request.repoPath : undefined,
        participants: Array.isArray(request?.participants) ? request.participants : [],
        assistantProviderKind: request?.assistantProviderKind,
        content
      })
    );
  });

  ipcMain.handle("skills:diagnostics", async (_event, request?: UserSkillDiagnosticsRequest) => {
    const conversationId = typeof request?.conversationId === "string" ? request.conversationId : "";
    const conversation = conversationId ? await desktopApp.storageService.getConversation(conversationId) : undefined;
    return desktopApp.userSkillsService.diagnostics(
      conversation?.kind === "chat" ? conversation.repoPath : undefined,
      conversation?.kind === "chat" ? desktopApp.chatService.userSkillRunContext(conversation, "") : undefined
    );
  });

  ipcMain.handle("skills:list-all", (_event, request?: UserSkillListRequest) => {
    return desktopApp.userSkillsService.listAll({
      repoPath: typeof request?.repoPath === "string" ? request.repoPath : undefined,
      query: typeof request?.query === "string" ? request.query : undefined,
      limit: typeof request?.limit === "number" ? request.limit : undefined
    });
  });

  // Settings → Plugins (includeAvailable) gets what the CLIs have and offer,
  // with Install and Remove; the composer's menu only what can run.
  const catalog = async (result: PluginListResult, request: PluginListRequest | undefined, refresh: boolean): Promise<PluginListResult> => {
    if (request?.includeAvailable !== true) return result;
    if (refresh) await desktopApp.pluginMirror.refresh({ available: true });
    else await desktopApp.pluginMirror.ensureRead({ available: true });
    return withPluginInstalls(result, desktopApp.pluginMirror, await machinesWithoutPlugins(desktopApp));
  };

  ipcMain.handle("plugins:list", async (_event, request?: PluginListRequest) => {
    const resolved = await resolvePluginListRequest(desktopApp, request);
    return catalog(await desktopApp.pluginService.list(resolved.request, resolved.skills), request, false);
  });

  ipcMain.handle("plugins:refresh", async (_event, request?: PluginListRequest) => {
    const resolved = await resolvePluginListRequest(desktopApp, request);
    return catalog(await desktopApp.pluginService.refresh(resolved.request, resolved.skills), request, true);
  });

  ipcMain.handle("plugins:install", async (_event, request: unknown): Promise<PluginChangeResult> => {
    const target = pluginTarget(request);
    const sha = (request as { acceptCommandSha256?: unknown } | undefined)?.acceptCommandSha256;
    const outcome = await desktopApp.pluginMirror.install(target.providerKind, target.pluginId,
      typeof sha === "string" && /^[a-f0-9]{64}$/.test(sha) ? sha : undefined);
    sendToMainWindow(desktopApp, "plugins:changed");
    return outcome;
  });

  ipcMain.handle("plugins:remove", async (_event, request: unknown): Promise<PluginChangeResult> => {
    const target = pluginTarget(request);
    const outcome = await desktopApp.pluginMirror.remove(target.providerKind, target.pluginId);
    sendToMainWindow(desktopApp, "plugins:changed");
    return outcome;
  });
}

function pluginTarget(request: unknown): { providerKind: "claude-code" | "codex-cli"; pluginId: string } {
  const record = request && typeof request === "object" ? request as { providerKind?: unknown; pluginId?: unknown } : {};
  if (!isPluginMirrorProviderKind(record.providerKind) || !isPluginId(record.pluginId)) {
    throw new Error("Only Claude Code and Codex plugins, by their own id (name@marketplace), install from here.");
  }
  return { providerKind: record.providerKind, pluginId: record.pluginId };
}
