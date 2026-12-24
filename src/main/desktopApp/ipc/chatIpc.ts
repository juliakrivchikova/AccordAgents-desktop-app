import { randomUUID } from "node:crypto";
import { ipcMain } from "electron";
import type {
  AddChatParticipantRequest, CompactChatParticipantRequest, RestartChatParticipantRequest, CreateChatConversationRequest,
  DeleteChatConversationRequest, DismissConversationWarningsRequest, RenameChatConversationRequest, SetChatArchivedRequest,
  SetChatPinnedRequest, ChatPinState, ChatTitleState, SendChatMessageRequest, StartChatAccordRequest,
  UpdateChatParticipantRuntimeRequest, UpdateChatSubagentProvidersRequest, RemoveChatParticipantRequest, StopWaitingTaskRequest,
  CheckChatProviderSwitchRequest, SwitchChatParticipantProviderRequest
} from "../../../shared/types";
import type { LinkedMemoryFolderRequest } from "../../../shared/cliMemory";
import { assertAppPage } from "../windows";
import {
  isUnknownMemoryAction,
  type MemoryFullContentRequest,
  type MemoryNote,
  type MemoryNoteIdRequest,
  type MemoryResult,
  type MemorySetScopeRequest,
  type MemorySettingsListRequest,
  type SemanticSettingsResult,
  type SemanticSettingsView
} from "../../../shared/memory";
import { emitReviewProgress, publishDesktopRunFailure } from "../chatServices";
import { listMemoryNotesForSettings } from "../toolWiring";
import { observeAddedMember } from "../usageSignals";
import type { DesktopApp } from "../desktopApp";

export function registerChatIpc(desktopApp: DesktopApp): void {
  ipcMain.handle("chat:create", async (event, request: CreateChatConversationRequest) => {
    const runId = request.runId ?? randomUUID();
    if (desktopApp.activeReviews.has(runId)) throw new Error("This chat action is already running.");
    const controller = new AbortController();
    desktopApp.activeReviews.set(runId, controller);
    desktopApp.activeChatCreations.add(controller);
    const cancelCreation = (): void => controller.abort();
    event.sender.once("destroyed", cancelCreation);
    try {
      const created = await desktopApp.chatService.createConversation({ ...request, runId }, controller.signal, (progress) => emitReviewProgress(desktopApp, progress));
      // Roles and a mixed chat are seen in the new chat itself; its members'
      // rules only in what was asked for.
      if ((request.participants ?? []).some((member) => (member.behaviorRuleIds?.length ?? 0) > 0)) {
        desktopApp.usageMilestones?.reach("behavior_rule_attached");
      }
      // A new project, or a member used once more: the phone's New chat
      // offers what this one does.
      desktopApp.hubPhonePublisher.scheduleCatalog();
      return created;
    } catch (error) {
      if (controller.signal.aborted) throw new Error("Chat creation cancelled.");
      throw error;
    } finally {
      event.sender.removeListener("destroyed", cancelCreation);
      desktopApp.activeChatCreations.delete(controller);
      desktopApp.activeReviews.delete(runId);
    }
  });

  ipcMain.handle("chat:rename", async (_event, request: RenameChatConversationRequest): Promise<ChatTitleState | undefined> => {
    const saved = await desktopApp.chatService.renameConversation(request);
    return saved ? { conversationId: saved.id, title: saved.title } : undefined;
  });

  ipcMain.handle("chat:set-archived", async (_event, request: SetChatArchivedRequest) => {
    const askedAt = Date.now();
    const saved = await desktopApp.chatService.setArchived(request);
    // Put away by this call because nothing was said in it: after a failed
    // first send (a chat archived before is not this one's doing).
    const archivedAt = typeof saved?.metadata.archivedAt === "string" ? Date.parse(saved.metadata.archivedAt) : Number.NaN;
    if (saved && request.archived && request.onlyIfEmpty && saved.metadata.archived === true && archivedAt >= askedAt) {
      try {
        desktopApp.usageMilestones?.noteEmptyChatArchived(saved);
      } catch {
        // Usage signals never get in the way of a chat.
      }
    }
    return saved;
  });

  ipcMain.handle("chat:stop-waiting-task", async (_event, request: StopWaitingTaskRequest) => {
    return desktopApp.chatService.requestSettling.stopWaitingTasks(request);
  });

  ipcMain.handle("chat:set-pinned", async (_event, request: SetChatPinnedRequest): Promise<ChatPinState | undefined> => {
    const saved = await desktopApp.chatService.setPinned(request);
    if (!saved) return undefined;
    const pinned = saved.metadata.pinned === true;
    const pinnedAt = typeof saved.metadata.pinnedAt === "string" ? saved.metadata.pinnedAt : undefined;
    return { conversationId: saved.id, pinned, ...(pinned && pinnedAt ? { pinnedAt } : {}) };
  });


  ipcMain.handle("chat:delete", async (_event, request: DeleteChatConversationRequest) => {
    return desktopApp.chatService.deleteConversation(request);
  });

  ipcMain.handle("chat:dismiss-warnings", async (_event, request: DismissConversationWarningsRequest) => {
    return desktopApp.chatService.dismissConversationWarnings(request);
  });

  ipcMain.handle("chat:add-participant", async (_event, request: AddChatParticipantRequest) => {
    const updated = await desktopApp.chatService.addParticipant(request);
    if (updated && "participant" in request && Array.isArray(updated.metadata?.participants)) {
      observeAddedMember(desktopApp, request.participant, updated.metadata.participants as Array<{ handle?: string; roleConfigId?: string }>);
    }
    return updated;
  });

  ipcMain.handle("chat:update-participant-runtime", async (_event, request: UpdateChatParticipantRuntimeRequest) => {
    return desktopApp.chatService.updateParticipantRuntime(request);
  });

  ipcMain.handle("chat:check-provider-switch", async (_event, request: CheckChatProviderSwitchRequest) => {
    return desktopApp.chatService.providerSwitches.check(request);
  });

  ipcMain.handle("chat:switch-participant-provider", async (_event, request: SwitchChatParticipantProviderRequest) => {
    return desktopApp.chatService.providerSwitches.switchProvider(request);
  });

  ipcMain.handle("chat:update-subagent-providers", async (_event, request: UpdateChatSubagentProvidersRequest) => {
    return desktopApp.chatService.updateSubagentProviders(request);
  });

  ipcMain.handle("chat:remove-participant", async (_event, request: RemoveChatParticipantRequest) => {
    return desktopApp.chatService.removeParticipant(request);
  });

  ipcMain.handle("chat:compact-participant", async (_event, request: CompactChatParticipantRequest) => {
    const runId = request.runId ?? randomUUID();
    const controller = new AbortController();
    desktopApp.activeReviews.set(runId, controller);

    try {
      return await desktopApp.chatService.compactParticipant(
        { ...request, triggeredBy: "user", runId },
        controller.signal,
        (progress) => emitReviewProgress(desktopApp, progress)
      );
    } catch (error) {
      publishDesktopRunFailure(desktopApp, runId, controller.signal, error);
      throw error;
    } finally {
      desktopApp.activeReviews.delete(runId);
    }
  });

  ipcMain.handle("chat:restart-participant", async (_event, request: RestartChatParticipantRequest) => {
    const runId = request.runId ?? randomUUID();
    const controller = new AbortController();
    desktopApp.activeReviews.set(runId, controller);
    try {
      await desktopApp.chatService.restartParticipant({ ...request, runId }, controller.signal, (progress) => emitReviewProgress(desktopApp, progress));
    } catch (error) {
      publishDesktopRunFailure(desktopApp, runId, controller.signal, error);
      throw error;
    } finally {
      desktopApp.activeReviews.delete(runId);
    }
  });

  ipcMain.handle("chat:start-accord", async (_event, request: StartChatAccordRequest) => {
    const runId = randomUUID();
    const controller = new AbortController();
    desktopApp.activeReviews.set(runId, controller);

    try {
      return await desktopApp.chatService.startAccord(
        request,
        controller.signal,
        (progress) => emitReviewProgress(desktopApp, progress),
        runId
      );
    } catch (error) {
      publishDesktopRunFailure(desktopApp, runId, controller.signal, error);
      throw error;
    } finally {
      desktopApp.activeReviews.delete(runId);
    }
  });

  ipcMain.handle("chat:get-prompt-suggestions", (_event, conversationId: unknown) =>
    typeof conversationId === "string" ? desktopApp.chatService.listPromptSuggestions(conversationId) : []);

  ipcMain.handle("chat:get-background-tasks", (_event, conversationId: unknown) =>
    typeof conversationId === "string" ? desktopApp.chatService.backgroundTasksForConversation(conversationId) : {});

  ipcMain.handle("chat:get-background-task-members", () => desktopApp.chatService.backgroundTaskMembersByConversation());

  ipcMain.handle("chat:get-environment-pending", (_event, conversationId: unknown) =>
    typeof conversationId === "string" ? desktopApp.chatService.environmentPendingForConversation(conversationId) : []);

  ipcMain.handle("chat:send", async (_event, request: SendChatMessageRequest) => {
    const runId = request.runId ?? randomUUID();
    const controller = new AbortController();
    desktopApp.activeReviews.set(runId, controller);

    try {
      return await desktopApp.chatService.sendMessage(
        { ...request, runId },
        controller.signal,
        (progress) => emitReviewProgress(desktopApp, progress)
      );
    } catch (error) {
      publishDesktopRunFailure(desktopApp, runId, controller.signal, error);
      // Not a Stop: a first message that could not be sent is a first turn
      // that did not start, once its empty chat is put away.
      if (!controller.signal.aborted) {
        try {
          desktopApp.usageMilestones?.noteSendFailed(request.conversationId, error);
        } catch {
          // Usage signals never get in the way of a chat.
        }
      }
      throw error;
    } finally {
      desktopApp.activeReviews.delete(runId);
    }
  });

  ipcMain.handle("memory:list", (_event, request: MemorySettingsListRequest) => listMemoryNotesForSettings(desktopApp, request));

  ipcMain.handle("memory:read", (_event, request: MemoryNoteIdRequest) =>
    desktopApp.serverChatLink.memory<MemoryNote>({ action: "owner-read", noteId: String(request?.noteId ?? "") }));

  ipcMain.handle("memory:set-scope", (_event, request: MemorySetScopeRequest) =>
    desktopApp.serverChatLink.memory<MemoryNote>({
      action: "owner-set-scope",
      noteId: String(request?.noteId ?? ""),
      scope: request?.scope,
      ...(typeof request?.projectPath === "string" ? { projectPath: request.projectPath } : {})
    }));

  // The User's switch: the server keeps the note's version, so a member's
  // change on top of it is no conflict.
  ipcMain.handle("memory:full-content", async (_event, request: MemoryFullContentRequest): Promise<MemoryResult<MemoryNote>> => {
    const result = await desktopApp.serverChatLink.memory<MemoryNote>({
      action: "full-content", noteId: String(request?.noteId ?? ""), loadFullContent: request?.loadFullContent === true
    });
    return isUnknownMemoryAction(result)
      ? { ok: false, error: { code: "invalid_request", message: "Your server is older than this app; it loads notes in full once it updates." } }
      : result;
  });

  // The User's consent to read a folder: only her click on the app's page gives it.
  ipcMain.handle("memory:linked-folders", (event) => {
    assertAppPage(desktopApp, event, "Linked memory", "linked-memory.refused-sender");
    return desktopApp.cliMemorySync.linkedFolders();
  });
  ipcMain.handle("memory:allow-linked-folder", (event, request: LinkedMemoryFolderRequest) => {
    assertAppPage(desktopApp, event, "Linked memory", "linked-memory.refused-sender");
    return desktopApp.cliMemorySync.setLinkedFolderAllowed({
      link: String(request?.link ?? ""), target: String(request?.target ?? ""), allowed: request?.allowed === true
    });
  });

  // Search by meaning: the key goes to the User's server and stays there;
  // only whether one is set comes back (SemanticSettingsView).
  ipcMain.handle("semantic-search:settings", async (): Promise<SemanticSettingsResult> => {
    const result = await desktopApp.serverChatLink.memory<SemanticSettingsView>({ action: "semantic-settings" });
    if (result.ok) return { status: "ok", view: result.value };
    const older = isUnknownMemoryAction(result);
    return { status: "unavailable", message: older ? "Your server is older than this app; it searches by meaning once it updates." : result.error.message };
  });
  ipcMain.handle("semantic-search:set-key", (_event, request: { key?: unknown }) =>
    desktopApp.serverChatLink.memory<SemanticSettingsView>({ action: "semantic-key", key: typeof request?.key === "string" ? request.key : "" }));
  ipcMain.handle("semantic-search:remove-key", () =>
    desktopApp.serverChatLink.memory<SemanticSettingsView>({ action: "semantic-key", remove: true }));

  ipcMain.handle("memory:delete", async (_event, request: MemoryNoteIdRequest) => {
    const noteId = String(request?.noteId ?? "");
    // Deleted by the User: it leaves the computer's copy first, so it never
    // comes back with a move to another server, even if the server's answer
    // is lost.
    await desktopApp.memoryMirror.forget(noteId);
    return desktopApp.serverChatLink.memory<{ deleted: boolean }>({ action: "delete", noteId });
  });

  ipcMain.handle("conversations:cancel-review", (_event, runId: string, options?: unknown) => {
    // Stop is unconditional and idempotent. A member running on another
    // device is stopped through the User's server (its turn there).
    if (typeof runId !== "string") return;
    const controller = desktopApp.activeReviews.get(runId);
    if (controller) {
      controller.abort();
      return;
    }
    const memberStop = Boolean(options && typeof options === "object" && (options as { memberStop?: unknown }).memberStop === true);
    desktopApp.chatService.cancelRun(runId, memberStop ? { memberStop: true } : undefined);
  });

  ipcMain.handle("chat:send-now", async (_event, runId: string, waitingRunId?: string) => {
    // Send now is not a Stop (RunCancel.sendNow): it leaves a run held in
    // activeReviews alone, which only Stop ends.
    if (typeof runId !== "string" || desktopApp.activeReviews.has(runId)) return;
    await desktopApp.chatService.sendNow(runId, typeof waitingRunId === "string" ? waitingRunId : undefined);
  });
}
