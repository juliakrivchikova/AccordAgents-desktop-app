import { randomUUID } from "node:crypto";
import { ipcMain } from "electron";
import type {
  ListChatAttachmentsRequest, ListChatFeedPicturesRequest, ReadChatAttachmentRequest, ResolveChatAttachmentPathRequest, RespondToChatAppToolApprovalRequest, RespondToChatChoiceRequest, RespondToChatMentionsRequest,
  ChatCommentsRequest, ToggleChatReactionRequest, CloseAccordCardRequest, DismissTurnFinishedNoteRequest, EditQueuedMessageRequest
} from "../../../shared/types";
import { emitReviewProgress, publishDesktopRunFailure } from "../chatServices";
import type { DesktopApp } from "../desktopApp";

export function registerChatCardsIpc(desktopApp: DesktopApp, ipc: Pick<typeof ipcMain, "handle"> = ipcMain): void {
  ipc.handle("chat:read-attachment", async (_event, request: ReadChatAttachmentRequest) => {
    return desktopApp.chatService.readChatAttachment(request);
  });

  ipc.handle("chat:resolve-attachment-path", async (_event, request: ResolveChatAttachmentPathRequest) => {
    return desktopApp.chatService.resolveChatAttachmentPath(request);
  });

  ipc.handle("chat:list-attachments", async (_event, request: ListChatAttachmentsRequest) => {
    return desktopApp.chatService.listChatAttachments(request);
  });

  ipc.handle("chat:list-feed-pictures", async (_event, request: ListChatFeedPicturesRequest) => {
    return desktopApp.chatService.listChatFeedPictures(request);
  });

  ipc.handle("chat:toggle-reaction", async (_event, request: ToggleChatReactionRequest) => {
    return desktopApp.chatService.toggleReaction(request);
  });

  ipc.handle("chat:dismiss-turn-finished-note", async (_event, request: DismissTurnFinishedNoteRequest) => {
    await desktopApp.chatService.dismissTurnFinishedNote(request);
  });

  ipc.handle("chat:edit-queued-message", async (_event, request: EditQueuedMessageRequest) => desktopApp.chatService.editQueuedMessage(request));

  ipc.handle("chat:comments", async (_event, request: ChatCommentsRequest) => {
    if (request.action !== "send") return desktopApp.chatService.comments.change(request);
    const { runId } = request;
    const controller = new AbortController();
    desktopApp.activeReviews.set(runId, controller);
    try {
      return await desktopApp.chatService.comments.change(request, controller.signal, (progress) => emitReviewProgress(desktopApp, progress));
    } catch (error) {
      publishDesktopRunFailure(desktopApp, runId, controller.signal, error);
      throw error;
    } finally {
      desktopApp.activeReviews.delete(runId);
    }
  });

  ipc.handle("chat:close-accord-card", async (_event, request: CloseAccordCardRequest) => {
    await desktopApp.chatService.closeAccordCard(request);
  });

  // Answers to cards a member waits on go to the User's server (agreement
  // Д9): the device the member runs on applies them, once, whichever device
  // answered first; this returns once the server took the answer.
  ipc.handle("chat:respond-to-mentions", async (_event, request: RespondToChatMentionsRequest) => {
    const runId = request.runId ?? randomUUID();
    const controller = new AbortController();
    desktopApp.activeReviews.set(runId, controller);
    try {
      return await desktopApp.chatService.answerMentionsCard({ ...request, runId }, controller.signal, (progress) => emitReviewProgress(desktopApp, progress));
    } catch (error) {
      publishDesktopRunFailure(desktopApp, runId, controller.signal, error);
      throw error;
    } finally {
      desktopApp.activeReviews.delete(runId);
    }
  });

  ipc.handle("chat:respond-to-choice", async (_event, request: RespondToChatChoiceRequest) => {
    await desktopApp.chatService.answerChoiceCard(request);
    return { conversation: await desktopApp.storageService.getConversation(request.conversationId), warnings: [] };
  });

  ipc.handle("chat:respond-to-app-tool-approval", async (_event, request: RespondToChatAppToolApprovalRequest) => {
    await desktopApp.chatService.answerAppToolApprovalCard(request);
    return desktopApp.storageService.getConversation(request.conversationId);
  });
}
