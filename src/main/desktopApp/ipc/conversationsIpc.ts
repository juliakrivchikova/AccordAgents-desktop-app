import { ipcMain } from "electron";
import type { ChatSearchRequest, ConversationMessagePageRequest } from "../../../shared/types";
import type { DesktopApp } from "../desktopApp";

export function registerConversationsIpc(desktopApp: DesktopApp, ipc: Pick<typeof ipcMain, "handle" | "on"> = ipcMain): void {
  // The chat list ranks chats by their last message (Recents).
  ipc.handle("conversations:list", () => desktopApp.storageService.listConversations({ lastMessageAt: true }));
  ipc.handle("chat-search:query", (_event, request: ChatSearchRequest) => desktopApp.chatSearchService.search(request));

  ipc.handle("conversations:get", async (_event, id: string) => {
    const conversation = await desktopApp.storageService.getConversation(id);
    return conversation ? desktopApp.chatService.hydrateContextUsage(conversation) : conversation;
  });

  const windows = desktopApp.chatWindowUpdates;
  ipc.on("conversations:window-ready", (event, id: string, revision: number) => {
    if (event.sender === desktopApp.mainWindow?.webContents) windows.acknowledge(id, revision);
  });

  ipc.handle("conversations:resync-update", async (_event, id: string, loaded?: number) => {
    const baseline = windows.sentRevision(id);
    await desktopApp.chatService.settleForConversationRead(id);
    if (!Number.isSafeInteger(loaded) || loaded! <= 0) return desktopApp.storageService.getConversation(id);
    const count = Math.max(80, loaded!);
    // A real gap must repair edits and deletions anywhere in the loaded
    // stretch. Ordinary windows need one read; deeper windows use keyset pages.
    for (;;) {
      const first = await desktopApp.storageService.openConversation(id, count);
      if (!first) return undefined;
      let page = first;
      const pages = [first.conversation.messages];
      let length = pages[0].length;
      while (length < count && page.messagePage.hasMoreBefore && page.conversation.messages.length) {
        const next = await desktopApp.storageService.openConversation(id, count - length, { beforeMessageId: page.conversation.messages[0].id });
        if (!next) return undefined;
        page = next;
        if (page.saveToken !== first.saveToken) break;
        pages.push(page.conversation.messages);
        length += page.conversation.messages.length;
      }
      if (page.saveToken !== first.saveToken) continue;
      // Pending replies and cards can live before the repair window. Use
      // storage's whole-chat summary for those flags, as on a normal delta.
      const summary = page.messagePage.hasMoreBefore
        ? (await desktopApp.storageService.listConversations({ lastMessageAt: true })).find(chat => chat.id === id) : undefined;
      windows.forget(id, baseline);
      return { ...first.conversation, messages: pages.reverse().flat(), ...(summary ? { messageDelta: {
        totalMessages: page.messagePage.totalMessages, tailCount: length, removedIds: [],
        waitingChoice: summary.waitingChoice, replyPending: summary.replyPending, waitsForUser: summary.waitsForUser, lastMessageAt: summary.lastMessageAt
      } } : {}), windowReset: {
        ...first.messagePage, oldestSequence: page.messagePage.oldestSequence, hasMoreBefore: page.messagePage.hasMoreBefore
      } };
    }
  });
  let latestSelection = 0;
  ipc.handle("conversations:open", async (_event, id: string, limit?: number, selectWindow = false) => {
    const selection = selectWindow ? ++latestSelection : undefined;
    let checkedToken: string | undefined;
    let checked = false;
    for (;;) {
      const start = windows.begin(id);
      try {
        await desktopApp.chatService.settleForConversationRead(id);
        const result = await desktopApp.storageService.openConversation(id, limit);
        if (!result) return undefined;
        if ((windows.lastUpdate.get(id) ?? 0) > start) continue;
        const { conversation, messagePage, saveToken, pendingRecovery } = result;
        if ((!checked || checkedToken !== saveToken) && await desktopApp.chatService.checkOpened(conversation, pendingRecovery, result.pendingReplyRunIds)) {
          checked = true;
          checkedToken = saveToken;
          continue;
        }
        // Checking ownership can yield even on a clean window.
        if ((windows.lastUpdate.get(id) ?? 0) > start) continue;
        setImmediate(() => {
          void Promise.all([
            desktopApp.chatService.backfillSessionsTaskTitles(conversation),
            desktopApp.chatService.maintainOpened(conversation, saveToken)
          ]).catch((error: unknown) => console.warn("[chat] Open maintenance failed", error));
        });
        // A task drawer also reads windows. Only the latest navigation can
        // change the base for packets sent to the selected timeline.
        if (selection !== latestSelection) return { conversation, messagePage, revision: start };
        desktopApp.chatService.noteOpened(id, saveToken);
        return windows.window({ conversation, messagePage });
      } finally {
        windows.end(id);
      }
    }
  });

  ipc.handle("conversations:list-messages", (_event, request: ConversationMessagePageRequest) => desktopApp.storageService.listConversationMessages(request));

  ipc.handle("conversations:find-running-participant-message", (_event, conversationId: string, participantId: string) =>
    typeof conversationId === "string" && typeof participantId === "string"
      ? desktopApp.storageService.findRunningParticipantMessage(conversationId, participantId)
      : undefined);
}
