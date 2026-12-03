import { useCallback, useRef, useState } from "react";

/**
 * What the chat's right panel shows besides artifacts and files: a thread
 * (the classic view), or in the sessions view the members list, one
 * member's whole session, an Accord or one of the chat's tasks
 * (docs/main-session.md).
 */
export type ChatRightPanel =
  | { kind: "thread"; rootId: string }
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
  selectThread: (rootId: string | undefined) => void;
  openMembers: () => void;
  /** The members list with its Agents list's Add open (Accord needs one more). */
  openAgentsToAdd: () => void;
  /** Opens a member's session, at a message of it when one is named. */
  openMember: (participantId: string, focusMessageId?: string) => void;
  openAccord: (launchId: string) => void;
  openTask: (taskId: string) => void;
  close: () => void;
  reset: () => void;
}

export function useChatRightPanel(): ChatRightPanelState {
  const [panel, setPanel] = useState<ChatRightPanel | undefined>();
  const selectThread = useCallback((rootId: string | undefined) => {
    setPanel(rootId ? { kind: "thread", rootId } : undefined);
  }, []);
  const openMembers = useCallback(() => setPanel({ kind: "members" }), []);
  const focusNonce = useRef(0);
  const openAgentsToAdd = useCallback(() => {
    focusNonce.current += 1;
    setPanel({ kind: "members", addAgent: focusNonce.current });
  }, []);
  const openMember = useCallback((participantId: string, focusMessageId?: string) => {
    focusNonce.current += 1;
    setPanel({ kind: "member", participantId, ...(focusMessageId ? { focus: { messageId: focusMessageId, nonce: focusNonce.current } } : {}) });
  }, []);
  const openAccord = useCallback((launchId: string) => setPanel({ kind: "accord", launchId }), []);
  const openTask = useCallback((taskId: string) => setPanel({ kind: "task", taskId }), []);
  const close = useCallback(() => setPanel(undefined), []);
  const reset = useCallback(() => {
    setPanel(undefined);
  }, []);
  return {
    panel,
    selectedThreadRootId: panel?.kind === "thread" ? panel.rootId : undefined,
    selectThread,
    openMembers,
    openAgentsToAdd,
    openMember,
    openAccord,
    openTask,
    close,
    reset
  };
}
