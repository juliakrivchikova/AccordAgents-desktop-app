import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { ChatVirtualPanelAnchor } from "./chat-virtual-panel-list";
import {
  closeChatSlotPanelIf,
  getChatSlotPanel,
  isChatRightPanelKind,
  setChatSlotPanel,
  subscribeChatSlotPanels,
  touchChatSlotPanel
} from "./chat-right-panel-store";

export type ThreadRestoreAnchor = Omit<ChatVirtualPanelAnchor, "nonce">;

/**
 * What the chat's right panel shows besides artifacts and files: a thread
 * (the classic view), or in the sessions view the members list, one
 * member's whole session, an Accord or one of the chat's tasks
 * (docs/main-session.md).
 */
export type ChatRightPanel =
  | {
      kind: "thread";
      rootId: string;
      focus?: { messageId: string; nonce: number };
      restoreAnchor?: ChatVirtualPanelAnchor;
    }
  /** addAgent: opened from the Accord button to add an agent (its Agents
   *  list's Add open), a new number for each time. */
  | { kind: "members"; addAgent?: number }
  | { kind: "member"; participantId: string; focus?: { messageId: string; nonce: number } }
  | { kind: "accord"; launchId: string }
  /** One task of the chat (its tasks are on top of the members list). */
  | { kind: "task"; taskId: string };

export interface ChatRightPanelState {
  panel?: ChatRightPanel;
  selectedThreadRootId?: string;
  /** Opens a classic thread, at a reply of it when one is named. */
  selectThread: (rootId: string | undefined, focusMessageId?: string) => void;
  /** Reopens a classic thread at a saved anchor row (Back to thread). */
  restoreThread?: (rootId: string, anchor: ThreadRestoreAnchor) => void;
  openMembers: () => void;
  /** The members list with its Agents list's Add open (Accord needs one more). */
  openAgentsToAdd: () => void;
  /** Opens a member's session, at a message of it when one is named. */
  openMember: (participantId: string, focusMessageId?: string) => void;
  openAccord: (launchId: string) => void;
  openTask: (taskId: string) => void;
  close: () => void;
  /** Clears transient one-shot open triggers without wiping the chat's saved panel. */
  reset: () => void;
}

interface TransientRightPanel {
  conversationId: string | undefined;
  addAgent?: number;
  memberFocus?: { participantId: string; messageId: string; nonce: number };
  threadFocus?: { rootId: string; messageId: string; nonce: number };
  threadRestore?: { rootId: string; rowId: string; offsetInRow: number; nonce: number };
}

export function useChatRightPanel(conversationId: string | undefined): ChatRightPanelState {
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;
  const slot = useSyncExternalStore(
    subscribeChatSlotPanels,
    () => getChatSlotPanel(conversationId)
  );
  useEffect(() => {
    touchChatSlotPanel(conversationId);
  }, [conversationId]);
  const storedPanel = slot && isChatRightPanelKind(slot) ? slot : undefined;
  const [transient, setTransient] = useState<TransientRightPanel>({ conversationId });
  const focusNonce = useRef(0);

  const activeTransient = transient.conversationId === conversationId ? transient : undefined;
  const panel = useMemo<ChatRightPanel | undefined>(() => {
    if (!storedPanel) return undefined;
    if (storedPanel.kind === "members" && activeTransient?.addAgent !== undefined) {
      return { kind: "members", addAgent: activeTransient.addAgent };
    }
    if (storedPanel.kind === "member" && activeTransient?.memberFocus?.participantId === storedPanel.participantId) {
      return {
        kind: "member",
        participantId: storedPanel.participantId,
        focus: { messageId: activeTransient.memberFocus.messageId, nonce: activeTransient.memberFocus.nonce }
      };
    }
    if (storedPanel.kind === "thread") {
      if (activeTransient?.threadFocus?.rootId === storedPanel.rootId) {
        return {
          kind: "thread",
          rootId: storedPanel.rootId,
          focus: { messageId: activeTransient.threadFocus.messageId, nonce: activeTransient.threadFocus.nonce }
        };
      }
      if (activeTransient?.threadRestore?.rootId === storedPanel.rootId) {
        return {
          kind: "thread",
          rootId: storedPanel.rootId,
          restoreAnchor: {
            rowId: activeTransient.threadRestore.rowId,
            offsetInRow: activeTransient.threadRestore.offsetInRow,
            nonce: activeTransient.threadRestore.nonce
          }
        };
      }
    }
    return storedPanel;
  }, [storedPanel, activeTransient]);

  const selectThread = useCallback((rootId: string | undefined, focusMessageId?: string) => {
    const id = conversationIdRef.current;
    if (rootId) {
      if (focusMessageId) {
        focusNonce.current += 1;
        setTransient({
          conversationId: id,
          threadFocus: { rootId, messageId: focusMessageId, nonce: focusNonce.current }
        });
      } else {
        clearTransient(setTransient);
      }
      setChatSlotPanel(id, { kind: "thread", rootId });
      return;
    }
    clearTransient(setTransient);
    closeChatSlotPanelIf(id, isChatRightPanelKind);
  }, []);

  const restoreThread = useCallback((rootId: string, anchor: ThreadRestoreAnchor) => {
    const id = conversationIdRef.current;
    focusNonce.current += 1;
    setTransient({
      conversationId: id,
      threadRestore: {
        rootId,
        rowId: anchor.rowId,
        offsetInRow: anchor.offsetInRow,
        nonce: focusNonce.current
      }
    });
    setChatSlotPanel(id, { kind: "thread", rootId });
  }, []);

  const openMembers = useCallback(() => {
    const id = conversationIdRef.current;
    clearTransient(setTransient);
    setChatSlotPanel(id, { kind: "members" });
  }, []);

  const openAgentsToAdd = useCallback(() => {
    const id = conversationIdRef.current;
    focusNonce.current += 1;
    setTransient({ conversationId: id, addAgent: focusNonce.current });
    setChatSlotPanel(id, { kind: "members" });
  }, []);

  const openMember = useCallback((participantId: string, focusMessageId?: string) => {
    const id = conversationIdRef.current;
    if (focusMessageId) {
      focusNonce.current += 1;
      setTransient({
        conversationId: id,
        memberFocus: { participantId, messageId: focusMessageId, nonce: focusNonce.current }
      });
    } else {
      clearTransient(setTransient);
    }
    setChatSlotPanel(id, { kind: "member", participantId });
  }, []);

  const openAccord = useCallback((launchId: string) => {
    const id = conversationIdRef.current;
    clearTransient(setTransient);
    setChatSlotPanel(id, { kind: "accord", launchId });
  }, []);

  const openTask = useCallback((taskId: string) => {
    const id = conversationIdRef.current;
    clearTransient(setTransient);
    setChatSlotPanel(id, { kind: "task", taskId });
  }, []);

  const close = useCallback(() => {
    const id = conversationIdRef.current;
    clearTransient(setTransient);
    closeChatSlotPanelIf(id, isChatRightPanelKind);
  }, []);

  const reset = useCallback(() => {
    clearTransient(setTransient);
  }, []);

  return {
    panel,
    selectedThreadRootId: panel?.kind === "thread" ? panel.rootId : undefined,
    selectThread,
    restoreThread,
    openMembers,
    openAgentsToAdd,
    openMember,
    openAccord,
    openTask,
    close,
    reset
  };
}


function clearTransient(set: React.Dispatch<React.SetStateAction<TransientRightPanel>>): void {
  set((current) =>
    current.memberFocus || current.threadFocus || current.threadRestore || current.addAgent !== undefined
      ? { conversationId: undefined }
      : current
  );
}
