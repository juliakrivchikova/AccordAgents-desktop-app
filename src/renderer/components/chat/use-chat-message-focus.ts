import { useCallback, useEffect, useRef } from "react";
import { type Virtualizer } from "@tanstack/react-virtual";
import { markRenderedMessage } from "../content/markdown-text";
import type { ChatMessageFocusRequest } from "./chat-conversation-types";
import { useChatFocusNavigation } from "./use-chat-focus-navigation";
import type { RefObject, MutableRefObject } from "react";
import type { ChatConversationViewportProps } from "./chat-conversation-viewport-types";

// How long a roster-jump focus keeps retrying after its page load resolves. Bounds the
// retry effect so an unreachable target (compacted/deleted message, or a thread reply whose
// root never loads) stops re-running on every timeline change for the rest of the session.
const PENDING_FOCUS_DEADLINE_MS = 5000;

export function useChatMessageFocus(props: ChatConversationViewportProps, deps: {
  viewRef: RefObject<HTMLDivElement>;
  timelineRef: RefObject<HTMLDivElement>;
  rowsRef: MutableRefObject<ChatConversationViewportProps["chatTimelineRows"]>;
  chatVirtualizer: Virtualizer<HTMLDivElement, Element>;
  handledFocusNonceRef: MutableRefObject<number>;
  setStickToBottom: (next: boolean) => void;
  detachFromBottom: () => void;
  suppressAutoScrollForFocus: () => void;
  clearUserScrollIntent: () => void;
  hasUnconsumedFocusIntent: () => boolean;
  matchingFocusRequest: () => ChatMessageFocusRequest | undefined;
}) {
  const { viewRef, timelineRef, rowsRef, chatVirtualizer, handledFocusNonceRef, setStickToBottom, detachFromBottom, suppressAutoScrollForFocus, clearUserScrollIntent, hasUnconsumedFocusIntent, matchingFocusRequest } = deps;
  const pendingFocusMessageIdRef = useRef<string | undefined>();
  const pendingFocusThreadRootIdRef = useRef<string | undefined>();
  const pendingFocusDeadlineRef = useRef<number>(0);
  const loadingFocusMessageIdRef = useRef<string | undefined>();
  const focusAttemptGenerationRef = useRef(0);
  const focusNavigation = useChatFocusNavigation({
    viewRef,
    renderedMessageElement,
    scrollParentForMessage,
    alignRenderedMessageToTimelineStart,
    alignRenderedMessageElementToTimelineStart,
    onHandled: (nonce) => {
      handledFocusNonceRef.current = nonce;
    }
  });

  function scheduleFocusRenderedMessage(messageId: string): void {
    const generation = focusAttemptGenerationRef.current;
    let focused = false;
    const focus = (): boolean => {
      if (focusAttemptGenerationRef.current !== generation) {
        // The focus was dismissed; stop retrying so the highlight is not re-applied.
        return true;
      }
      if (!focused) {
        focused = alignRenderedMessageToTimelineStart(messageId);
      }
      return focused;
    };
    window.requestAnimationFrame(() => {
      if (focus()) {
        return;
      }
      window.requestAnimationFrame(() => {
        if (focus()) {
          return;
        }
        window.setTimeout(focus, 80);
        window.setTimeout(focus, 180);
        window.setTimeout(focus, 320);
        window.setTimeout(focus, 640);
      });
    });
  }

  /** Where a jump to a message marks it (chatRenderedMessageElement): on
   *  the timeline when it is one of its rows, so a copy of it in the side
   *  panel (a member's open card) is not marked instead, and the row is
   *  waited for while it is not drawn yet; where it lives otherwise (a
   *  thread, a member's session, the main session's answer to a member). */
  function messageFocusPlace(messageId: string): ChatMessageFocusPlace {
    if (props.livesOutsideTimeline?.(messageId)) return "outside";
    return rowsRef.current.some((row) => row.type === "message" && row.message.id === messageId) ? "timeline" : "outside";
  }

  function renderedMessageElement(messageId: string, place: ChatMessageFocusPlace = messageFocusPlace(messageId)): HTMLElement | undefined {
    return chatRenderedMessageElement(viewRef.current, timelineRef.current, messageId, place);
  }

  function renderedApprovalElement(approvalId: string, inMemberSession: boolean): HTMLElement | undefined {
    // The chat's own card, not a copy of it in the side panel (a task's cards).
    return Array.from(viewRef.current?.querySelectorAll<HTMLElement>("[data-app-tool-approval-id]") ?? [])
      .find((candidate) => candidate.dataset.appToolApprovalId === approvalId && !candidate.closest("[data-card-copy]") &&
        (!inMemberSession || candidate.closest(".chat-member-session-panel")));
  }

  function focusRenderedApproval(approvalId: string, inMemberSession: boolean): boolean {
    const approval = renderedApprovalElement(approvalId, inMemberSession);
    if (!approval) {
      return false;
    }
    viewRef.current?.querySelectorAll<HTMLElement>(".approval-focused").forEach((element) => {
      element.classList.remove("approval-focused");
    });
    approval.classList.add("approval-focused");
    approval.focus({ preventScroll: true });
    // As a jump to a message: the view stays on it, not pulled to the end
    // (a chat the board's Open in chat has just opened scrolls there).
    suppressAutoScrollForFocus();
    return alignRenderedMessageElementToTimelineStart(approval);
  }

  function scheduleFocusRenderedApproval(approvalId: string, participantId?: string): void {
    const generation = focusAttemptGenerationRef.current;
    let focused = false;
    // Named a member, its session is waited for; a member that has none (it
    // left) has its card on the timeline.
    const focus = (last = false): boolean => {
      if (focusAttemptGenerationRef.current !== generation) {
        return true;
      }
      if (!focused) {
        focused = focusRenderedApproval(approvalId, Boolean(participantId) && !last);
      }
      return focused;
    };
    window.requestAnimationFrame(() => {
      if (focus()) return;
      window.requestAnimationFrame(() => focus());
      for (const wait of [80, 180, 320]) window.setTimeout(focus, wait);
      window.setTimeout(focus, 640, true);
    });
  }

  function alignRenderedMessageToTimelineStart(messageId: string, place?: ChatMessageFocusPlace): boolean {
    const view = viewRef.current;
    const message = renderedMessageElement(messageId, place);
    if (!view || !message) {
      return false;
    }
    // One mark in the whole chat, timeline and side panel.
    markRenderedMessage(view, message, { scroll: false });
    return alignRenderedMessageElementToTimelineStart(message);
  }

  function alignRenderedMessageElementToTimelineStart(message: HTMLElement): boolean {
    const scroller = message ? scrollParentForMessage(message) : timelineRef.current;
    if (!scroller) {
      return true;
    }
    const scrollPaddingTop = Number.parseFloat(window.getComputedStyle(scroller).scrollPaddingTop);
    const focusOffset = Number.isFinite(scrollPaddingTop) ? scrollPaddingTop : 0;
    const delta = message.getBoundingClientRect().top - scroller.getBoundingClientRect().top - focusOffset;
    if (Number.isFinite(delta) && Math.abs(delta) > 1) {
      scroller.scrollTop += delta;
    }
    return true;
  }

  function scrollParentForMessage(message: HTMLElement): HTMLElement | undefined {
    let current = message.parentElement;
    while (current && current !== viewRef.current?.parentElement) {
      const style = window.getComputedStyle(current);
      if (/(auto|scroll)/.test(style.overflowY) && current.scrollHeight > current.clientHeight + 2) {
        return current;
      }
      current = current.parentElement;
    }
    return timelineRef.current ?? undefined;
  }

  function scheduleScrollToRowAndFocus(messageId: string): void {
    const generation = focusAttemptGenerationRef.current;
    let focused = false;
    const attempt = (): boolean => {
      if (focused || focusAttemptGenerationRef.current !== generation) {
        return true;
      }
      detachFromBottom();
      // Looked up on every attempt: rows added above in between move the message to another index.
      const rowIndex = rowsRef.current.findIndex((row) => row.type === "message" && row.message.id === messageId);
      if (rowIndex >= 0) {
        chatVirtualizer.scrollToIndex(rowIndex, { align: "start" });
      }
      focused = alignRenderedMessageToTimelineStart(messageId, "timeline");
      return focused;
    };
    if (attempt()) {
      return;
    }
    window.requestAnimationFrame(() => {
      if (attempt()) {
        return;
      }
      window.requestAnimationFrame(attempt);
      window.setTimeout(attempt, 80);
      window.setTimeout(attempt, 180);
      window.setTimeout(attempt, 320);
      window.setTimeout(attempt, 640);
    });
  }

  function focusLoadedChatMessage(messageId: string, threadRootId?: string): boolean {
    const onTimeline = props.chatTimelineRows.some((row) => row.type === "message" && row.message.id === messageId);
    // The main session's answer to a member: shown on the main timeline as a
    // row, read in its member's session, where a jump to it goes.
    const livesOutside = props.livesOutsideTimeline?.(messageId) === true;
    if (onTimeline && !livesOutside) {
      scheduleScrollToRowAndFocus(messageId);
      return true;
    }

    for (const [rootId, summary] of props.threadSummaries) {
      if ((threadRootId && rootId !== threadRootId) || !summary.replies.some((reply) => reply.id === messageId)) {
        continue;
      }
      // The reply renders only inside its thread panel, which opens only when the root is a
      // loaded top-level message. If the root is paginated out of the window, selecting it
      // is immediately reverted (see the selectedThreadRootId guard effect), so the panel
      // never opens and the flash never lands. Report failure here so the caller pages the
      // root in first; loadConversationMessagePageForMessage extends the window contiguously,
      // so the reply stays loaded once the root arrives and the retry effect opens the thread.
      if (!props.topLevelMessages.some((message) => message.id === rootId)) {
        return false;
      }
      detachFromBottom();
      props.setSelectedThreadRootId(rootId, messageId);
      scheduleFocusRenderedMessage(messageId);
      return true;
    }

    if (props.openOutsideTimeline?.(messageId)) {
      detachFromBottom();
      scheduleFocusRenderedMessage(messageId);
      return true;
    }
    if (onTimeline) {
      scheduleScrollToRowAndFocus(messageId);
      return true;
    }
    return false;
  }

  async function loadAndFocusMessage(messageId: string, threadRootId?: string): Promise<void> {
    const loadKey = `${threadRootId ?? ""}:${messageId}`;
    if (loadingFocusMessageIdRef.current === loadKey) {
      return;
    }
    loadingFocusMessageIdRef.current = loadKey;
    pendingFocusMessageIdRef.current = messageId;
    pendingFocusThreadRootIdRef.current = threadRootId;
    // Bound the retry even if the load below throws or never resolves.
    pendingFocusDeadlineRef.current = Date.now() + PENDING_FOCUS_DEADLINE_MS;
    try {
      const isLoaded = (id: string): boolean => props.messages.some((message) => message.id === id);
      const loaded = threadRootId && !isLoaded(threadRootId)
        ? await props.onLoadMessagePageForMessage(threadRootId)
        : !isLoaded(messageId)
          ? await props.onLoadMessagePageForMessage(messageId)
          : true;
      if (loaded) {
        // Restart the clock now that paging is done, giving the focus/thread-open retry a
        // full window regardless of how long the load itself took.
        pendingFocusDeadlineRef.current = Date.now() + PENDING_FOCUS_DEADLINE_MS;
        detachFromBottom();
        scheduleFocusRenderedMessage(messageId);
        return;
      }
      if (pendingFocusMessageIdRef.current === messageId) {
        pendingFocusMessageIdRef.current = undefined;
        pendingFocusThreadRootIdRef.current = undefined;
        pendingFocusDeadlineRef.current = 0;
      }
    } finally {
      if (loadingFocusMessageIdRef.current === loadKey) {
        loadingFocusMessageIdRef.current = undefined;
      }
    }
  }

  function focusChatMessage(messageId: string, threadRootId?: string): boolean {
    if (focusLoadedChatMessage(messageId, threadRootId)) {
      return true;
    }
    if (props.hasOlderMessages && !props.olderMessagesLoading) {
      void loadAndFocusMessage(messageId, threadRootId);
      return true;
    }
    return false;
  }

  function dismissMessageFocus(target?: EventTarget | null): boolean {
    const view = viewRef.current;
    const focused = view?.querySelector<HTMLElement>(".approval-focused")
      ?? view?.querySelector<HTMLElement>(".message-focused");
    if (!view || !focused) {
      return false;
    }
    if (target instanceof Node && focused.contains(target)) {
      return false;
    }
    // Invalidate in-flight focus retries so none re-applies the highlight, stop the
    // reveal loop, and record the request as handled so auto-scroll suppression ends.
    focusAttemptGenerationRef.current += 1;
    pendingFocusMessageIdRef.current = undefined;
    pendingFocusThreadRootIdRef.current = undefined;
    pendingFocusDeadlineRef.current = 0;
    focusNavigation.cancel();
    const request = matchingFocusRequest();
    if (request) {
      handledFocusNonceRef.current = request.nonce;
    }
    view.querySelectorAll<HTMLElement>(".message-focused, .approval-focused").forEach((element) => {
      element.classList.remove("message-focused", "message-flash", "approval-focused");
    });
    return true;
  }

  useEffect(() => {
    pendingFocusMessageIdRef.current = undefined;
    pendingFocusThreadRootIdRef.current = undefined;
    pendingFocusDeadlineRef.current = 0;
    loadingFocusMessageIdRef.current = undefined;
    clearUserScrollIntent();
    if (hasUnconsumedFocusIntent()) {
      suppressAutoScrollForFocus();
    } else {
      setStickToBottom(true);
    }
  }, [props.conversationId]);

  useEffect(() => {
    const pendingMessageId = pendingFocusMessageIdRef.current;
    if (!pendingMessageId) {
      return;
    }
    if (focusLoadedChatMessage(pendingMessageId, pendingFocusThreadRootIdRef.current)) {
      pendingFocusMessageIdRef.current = undefined;
      pendingFocusThreadRootIdRef.current = undefined;
      pendingFocusDeadlineRef.current = 0;
      return;
    }
    // Unreachable target: give up once the deadline passes so this effect stops re-running
    // on every timeline change for the rest of the session. The next change after the
    // deadline clears it (the effect is change-driven, so there is no wasted timer tick).
    if (pendingFocusDeadlineRef.current && Date.now() > pendingFocusDeadlineRef.current) {
      pendingFocusMessageIdRef.current = undefined;
      pendingFocusThreadRootIdRef.current = undefined;
      pendingFocusDeadlineRef.current = 0;
    }
  }, [props.chatTimelineRows, props.selectedThreadRootId, props.threadSummaries]);

  useEffect(() => {
    const request = matchingFocusRequest();
    if (!request || request.pending || !request.messageId) {
      return;
    }
    if (focusChatMessage(request.messageId, request.threadRootId)) {
      if (request.approvalId) {
        scheduleFocusRenderedApproval(request.approvalId);
      }
      focusNavigation.revealWhenStable(request.messageId, request.nonce);
    }
  }, [props.messageFocusRequest?.nonce, props.messageFocusRequest?.pending, props.messageFocusRequest?.approvalId]);

  const focusHandlersRef = useRef({ focusChatMessage, scheduleFocusRenderedApproval });
  focusHandlersRef.current = { focusChatMessage, scheduleFocusRenderedApproval };
  const stableFocusChatMessage = useCallback(
    (messageId: string, threadRootId?: string) => focusHandlersRef.current.focusChatMessage(messageId, threadRootId),
    []
  );
  const stableFocusApproval = useCallback(
    (approvalId: string, participantId?: string) => focusHandlersRef.current.scheduleFocusRenderedApproval(approvalId, participantId),
    []
  );

  return { focusApproval: stableFocusApproval, focusChatMessage: stableFocusChatMessage, dismissMessageFocus, focusNavigation };
}

/** Where a jump marks a message: its row on the timeline, or a copy of it
 *  outside the timeline (a thread, the side panel). */
export type ChatMessageFocusPlace = "timeline" | "outside";

/** The drawn copy of a message a jump marks in that place; none while that
 *  copy is not drawn yet (the jump waits for it rather than mark another). */
export function chatRenderedMessageElement(
  view: ParentNode | null,
  timeline: HTMLElement | null,
  messageId: string,
  place: ChatMessageFocusPlace
): HTMLElement | undefined {
  const copies = Array.from(view?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []).filter((copy) => copy.dataset.messageId === messageId);
  if (!timeline) return copies[0];
  return copies.find((copy) => timeline.contains(copy) === (place === "timeline"));
}
