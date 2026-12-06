import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer, type VirtualItem, type Virtualizer } from "@tanstack/react-virtual";

import type { ChatMessage, Conversation, ReviewProgress } from "../../../shared/types";
import { markRenderedMessage } from "../content/markdown-text";
import type { ChatTimelineRow } from "./chat-conversation-data";
import type { ChatMessageFocusRequest } from "./chat-conversation-types";
import { measureRowAndRemember } from "./chat-timeline-row-clip";
import { followsLatestAfterScroll, SUBPIXEL_PX } from "./chat-timeline-follow";
import { useAnchoredVirtualItems, useOlderMessagesTopUp } from "./chat-timeline-scroll";
import { useChatFocusNavigation } from "./use-chat-focus-navigation";
import { cancelTrailingFrames, createTrailingFrames, runInNextFrames } from "../../lib/trailing-frames";
import type { ChatThreadSummary } from "./chat-thread-data";

type ThreadSummaryMap = Map<string, Pick<ChatThreadSummary, "replies" | "latestReplyAt">>;

// How long a roster-jump focus keeps retrying after its page load resolves. Bounds the
// retry effect so an unreachable target (compacted/deleted message, or a thread reply whose
// root never loads) stops re-running on every timeline change for the rest of the session.
const PENDING_FOCUS_DEADLINE_MS = 5000;
const USER_SCROLL_INTENT_MS = 900;

export function useChatConversationViewport(props: {
  conversationId: string;
  messages: Conversation["messages"];
  topLevelMessages: ChatMessage[];
  threadSummaries: ThreadSummaryMap;
  selectedThreadRootId?: string;
  setSelectedThreadRootId: (messageId: string | undefined) => void;
  chatTimelineRows: ChatTimelineRow[];
  hasOlderMessages: boolean;
  olderMessagesLoading: boolean;
  draft: string;
  isRunning: boolean;
  pendingApprovalCount: number;
  latestMessage?: ChatMessage;
  latestProgress?: ReviewProgress;
  thinkingSignature: string;
  messageFocusRequest?: ChatMessageFocusRequest;
  /** The sessions view: a loaded message that is not on the main timeline
   *  opens where it lives (its member's session); true when it did. */
  openOutsideTimeline?: (messageId: string) => boolean;
  /** The sessions view: a message shown on the main timeline that lives in a
   *  member's session (the main session's answer, a "Replied" row there): a
   *  jump to it opens that session and marks it there. */
  livesOutsideTimeline?: (messageId: string) => boolean;
  onLoadOlderMessages: () => void;
  onLoadMessagePageForMessage: (messageId: string) => Promise<boolean>;
}): {
  chatVirtualItems: VirtualItem[];
  chatVirtualizer: Virtualizer<HTMLDivElement, Element>;
  dismissMessageFocus: (target?: EventTarget | null) => boolean;
  focusChatMessage: (messageId: string, threadRootId?: string) => boolean;
  /** Brings a pending card into view where the chat shows it and marks it. */
  focusApproval: (approvalId: string) => void;
  isStuckToBottom: boolean;
  markUserScrollIntent: () => void;
  scrollToChatBottom: () => void;
  timelineRef: React.RefObject<HTMLDivElement>;
  updateStickToBottom: () => void;
  viewRef: React.RefObject<HTMLDivElement>;
} {
  const viewRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const pendingFocusMessageIdRef = useRef<string | undefined>();
  const pendingFocusThreadRootIdRef = useRef<string | undefined>();
  const pendingFocusDeadlineRef = useRef<number>(0);
  const loadingFocusMessageIdRef = useRef<string | undefined>();
  const stickToBottomRef = useRef(true);
  const [isStuckToBottom, setIsStuckToBottom] = useState(true);
  // The position the User last left, or the app last wrote: a scroll event moves
  // from it by the User's own move only.
  const lastScrollTopRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  const noteScrollWritten = (scrollTop: number): void => {
    lastScrollTopRef.current = scrollTop;
  };
  const scrollScheduleIdRef = useRef(0);
  // The frames a scroll to the bottom runs in again (scheduleScrollToChatBottom).
  const [scrollFrames] = useState(createTrailingFrames);
  useEffect(() => () => cancelTrailingFrames(scrollFrames), [scrollFrames]);
  const handledFocusNonceRef = useRef(0);
  const userScrollIntentUntilRef = useRef(0);
  const focusAttemptGenerationRef = useRef(0);
  const rows = props.chatTimelineRows;
  // New only when the rows change: a new key function makes the virtualizer lay out
  // every row again, which it did on every scroll step.
  const getItemKey = useCallback((index: number) => rows[index]?.id ?? index, [rows]);
  const chatVirtualizer = useVirtualizer({
    count: props.chatTimelineRows.length,
    getScrollElement: () => timelineRef.current,
    estimateSize: (index) => {
      const row = props.chatTimelineRows[index];
      if (row?.type === "message") {
        return 170;
      }
      if (row?.type === "approval") {
        return 62; // a settled approval: one line (ChatUsedApprovalLine)
      }
      return 56;
    },
    getItemKey,
    measureElement: measureRowAndRemember,
    // A chat opens at its newest message: lay the first frame out at the end rather
    // than at the top and then jump, which painted blank frames while opening. Not
    // when it opens to jump to a message: that would scroll to the bottom first.
    initialOffset: () => (stickToBottomRef.current && !hasUnconsumedFocusIntent() ? Number.MAX_SAFE_INTEGER : 0),
    overscan: 8,
    useFlushSync: false,
    // The end of a scroll is read from the browser's scrollend event, which reports the
    // position at that moment. The default timer instead re-applied the position of the
    // last scroll event, undoing a position the anchoring had just set.
    useScrollendEvent: true
  });
  const rowsRef = useRef(props.chatTimelineRows);
  rowsRef.current = props.chatTimelineRows;
  // While the User is turning the wheel the view does not snap back to the bottom.
  const chatVirtualItems = useAnchoredVirtualItems(chatVirtualizer, timelineRef, () => stickToBottomRef.current && !hasRecentUserScrollIntent(), noteScrollWritten);
  // A jump to a message is not interrupted by older pages arriving under it.
  // The sessions view's main timeline (it alone opens messages outside it)
  // shows few of the loaded messages: it stops after two pages added none.
  const requestOlderMessages = useOlderMessagesTopUp(timelineRef, {
    ...props, loadedMessageCount: props.messages.length, visibleRowCount: props.topLevelMessages.length, maxBarrenLoads: props.openOutsideTimeline ? 2 : undefined
  }, () => !viewRef.current?.hasAttribute("data-focus-navigating"));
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

  function setStickToBottom(next: boolean): void {
    stickToBottomRef.current = next;
    setIsStuckToBottom((current) => (current === next ? current : next));
  }

  function hasRecentUserScrollIntent(): boolean {
    return Date.now() <= userScrollIntentUntilRef.current;
  }

  function clearUserScrollIntent(): void {
    userScrollIntentUntilRef.current = 0;
  }

  function markUserScrollIntent(): void {
    userScrollIntentUntilRef.current = Date.now() + USER_SCROLL_INTENT_MS;
  }

  function detachFromBottom(): void {
    setStickToBottom(false);
    scrollScheduleIdRef.current += 1;
  }

  function updateStickToBottom(): void {
    const timeline = timelineRef.current;
    if (!timeline) {
      return;
    }
    const moved = timeline.scrollTop - lastScrollTopRef.current;
    const contentShrank = timeline.scrollHeight < lastScrollHeightRef.current;
    lastScrollTopRef.current = timeline.scrollTop;
    lastScrollHeightRef.current = timeline.scrollHeight;
    const wasFollowing = stickToBottomRef.current;
    const follows = followsLatestAfterScroll({
      distanceFromBottom: timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight,
      moved,
      contentShrank,
      userScrolling: hasRecentUserScrollIntent(),
      following: stickToBottomRef.current
    });
    if (follows) {
      setStickToBottom(true);
      // Only coming back to the end ends the User's scroll: a scroll event that moved
      // nothing (one the app's pin queued) must not, or the rest of her drag or
      // smooth scroll would no longer count as hers.
      if (!wasFollowing || moved > SUBPIXEL_PX) {
        clearUserScrollIntent();
      }
    } else {
      detachFromBottom();
    }
    requestOlderMessages();
  }

  function scrollToChatBottom(): void {
    if (props.chatTimelineRows.length === 0) {
      return;
    }
    clearUserScrollIntent();
    // A plain write, not the virtualizer's scrollToIndex: that keeps steering to the
    // last row for up to five seconds, and pulled the view back down as the answer
    // grew when the User had scrolled up within a frame of the pin.
    const timeline = timelineRef.current;
    if (timeline) {
      timeline.scrollTop = timeline.scrollHeight;
      noteScrollWritten(timeline.scrollTop);
    }
  }

  function scheduleScrollToChatBottom(): void {
    const scheduleId = scrollScheduleIdRef.current + 1;
    scrollScheduleIdRef.current = scheduleId;
    const scrollIfCurrent = (): void => {
      if (scrollScheduleIdRef.current === scheduleId && !hasRecentUserScrollIntent()) {
        scrollToChatBottom();
      }
    };

    scrollIfCurrent();
    // The next two frames scroll again, for the newest schedule only (an older
    // one's check does nothing once a newer exists): one frame waits at a time,
    // however many updates arrive while the window draws none.
    runInNextFrames(scrollFrames, scrollIfCurrent, 2);
    window.setTimeout(scrollIfCurrent, 80);
    window.setTimeout(scrollIfCurrent, 180);
  }

  function scrollToLatest(): void {
    clearUserScrollIntent();
    setStickToBottom(true);
    // A jump to a message leaves the virtualizer steering to its row for up to five
    // seconds; an offset target ends that, so an older page landing then cannot pull
    // the view back up.
    const timeline = timelineRef.current;
    if (timeline && props.chatTimelineRows.length > 0) {
      chatVirtualizer.scrollToOffset(timeline.scrollHeight, { align: "start" });
    }
    scheduleScrollToChatBottom();
  }

  function matchingFocusRequest(): ChatMessageFocusRequest | undefined {
    const request = props.messageFocusRequest;
    return request && (!request.conversationId || request.conversationId === props.conversationId)
      ? request
      : undefined;
  }

  function hasUnconsumedFocusIntent(): boolean {
    const request = matchingFocusRequest();
    return Boolean(request && (request.pending || request.nonce !== handledFocusNonceRef.current));
  }

  function suppressAutoScrollForFocus(): void {
    scrollScheduleIdRef.current += 1;
    setStickToBottom(false);
  }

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

  function renderedApprovalElement(approvalId: string): HTMLElement | undefined {
    // The chat's own card, not a copy of it in the side panel (a task's cards).
    return Array.from(viewRef.current?.querySelectorAll<HTMLElement>("[data-app-tool-approval-id]") ?? [])
      .find((candidate) => candidate.dataset.appToolApprovalId === approvalId && !candidate.closest("[data-card-copy]"));
  }

  function focusRenderedApproval(approvalId: string): boolean {
    const approval = renderedApprovalElement(approvalId);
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

  function scheduleFocusRenderedApproval(approvalId: string): void {
    const generation = focusAttemptGenerationRef.current;
    let focused = false;
    const focus = (): boolean => {
      if (focusAttemptGenerationRef.current !== generation) {
        return true;
      }
      if (!focused) {
        focused = focusRenderedApproval(approvalId);
      }
      return focused;
    };
    window.requestAnimationFrame(() => {
      if (focus()) return;
      window.requestAnimationFrame(focus);
      window.setTimeout(focus, 80);
      window.setTimeout(focus, 180);
      window.setTimeout(focus, 320);
      window.setTimeout(focus, 640);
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
      props.setSelectedThreadRootId(rootId);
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

  const latestPlanSignature = props.latestProgress?.agentProgress?.plan
    ?.map((step) => `${step.status}:${step.text}`)
    .join("\n");

  useLayoutEffect(() => {
    if (hasUnconsumedFocusIntent()) {
      suppressAutoScrollForFocus();
      return;
    }
    const timeline = timelineRef.current;
    if (!timeline || !stickToBottomRef.current) {
      return;
    }
    scheduleScrollToChatBottom();
    setStickToBottom(true);
  }, [
    props.topLevelMessages.length,
    props.latestMessage?.content,
    props.latestMessage?.status,
    props.latestMessage?.metadata?.plan?.length,
    props.latestProgress?.message,
    props.latestProgress?.agentProgress?.partialContent,
    props.latestProgress?.agentProgress?.activity,
    props.latestProgress?.agentProgress?.activityEvents?.length,
    latestPlanSignature,
    props.thinkingSignature,
    props.draft,
    props.isRunning,
    props.pendingApprovalCount,
    props.chatTimelineRows.length,
    chatVirtualizer
  ]);

  useLayoutEffect(() => {
    if (hasUnconsumedFocusIntent()) {
      focusNavigation.begin();
      suppressAutoScrollForFocus();
      return;
    }
    focusNavigation.cancel();
    setStickToBottom(true);
    scheduleScrollToChatBottom();
  }, [props.conversationId, props.messageFocusRequest?.nonce, props.messageFocusRequest?.pending]);

  return {
    chatVirtualItems,
    chatVirtualizer,
    dismissMessageFocus,
    focusChatMessage,
    focusApproval: scheduleFocusRenderedApproval,
    isStuckToBottom,
    markUserScrollIntent,
    scrollToChatBottom: scrollToLatest,
    timelineRef,
    updateStickToBottom,
    viewRef
  };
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
