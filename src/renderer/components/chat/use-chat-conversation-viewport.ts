import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer, type VirtualItem, type Virtualizer } from "@tanstack/react-virtual";
import type { ChatMessageFocusRequest } from "./chat-conversation-types";
import { measureRowAndRemember } from "./chat-timeline-row-clip";
import { followsLatestAfterScroll, SUBPIXEL_PX } from "./chat-timeline-follow";
import { useAnchoredVirtualItems, useOlderMessagesTopUp } from "./chat-timeline-scroll";
import { cancelTrailingFrames, createTrailingFrames, runInNextFrames } from "../../lib/trailing-frames";
import type { ChatConversationViewportProps } from "./chat-conversation-viewport-types";
import { useChatMessageFocus } from "./use-chat-message-focus";
import { subscribeRunProgress } from "../../app/progress-store";

const USER_SCROLL_INTENT_MS = 900;

export function useChatConversationViewport(props: ChatConversationViewportProps): {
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

  const { focusApproval, focusChatMessage, dismissMessageFocus, focusNavigation } = useChatMessageFocus(props, {
    viewRef,
    timelineRef,
    rowsRef,
    chatVirtualizer,
    handledFocusNonceRef,
    setStickToBottom,
    detachFromBottom,
    suppressAutoScrollForFocus,
    clearUserScrollIntent,
    hasUnconsumedFocusIntent,
    matchingFocusRequest
  });

  const latestPlanSignature = props.latestProgress?.agentProgress?.plan
    ?.map((step) => `${step.status}:${step.text}`)
    .join("\n");

  const pinOnProgressRef = useRef({ hasUnconsumedFocusIntent, scheduleScrollToChatBottom, suppressAutoScrollForFocus });
  pinOnProgressRef.current = { hasUnconsumedFocusIntent, scheduleScrollToChatBottom, suppressAutoScrollForFocus };

  // Follow streaming chunks from the external progress store without re-rendering ChatConversationView.
  useEffect(() => {
    const runIds = props.relevantRunIds;
    if (!runIds || runIds.size === 0) return;
    return subscribeRunProgress(runIds, () => {
      if (pinOnProgressRef.current.hasUnconsumedFocusIntent()) {
        pinOnProgressRef.current.suppressAutoScrollForFocus();
        return;
      }
      if (!timelineRef.current || !stickToBottomRef.current || hasRecentUserScrollIntent()) {
        return;
      }
      pinOnProgressRef.current.scheduleScrollToChatBottom();
    });
  }, [props.relevantRunIds]);

  // Keep the bottom pinned if the composer grows taller (multiline input) without reacting to ordinary keystrokes.
  useEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline || typeof ResizeObserver === "undefined") return;
    let lastHeight = timeline.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextHeight = timeline.clientHeight;
      if (nextHeight === lastHeight) return;
      lastHeight = nextHeight;
      if (!stickToBottomRef.current || hasRecentUserScrollIntent() || pinOnProgressRef.current.hasUnconsumedFocusIntent()) {
        return;
      }
      pinOnProgressRef.current.scheduleScrollToChatBottom();
    });
    observer.observe(timeline);
    return () => observer.disconnect();
  }, [props.conversationId]);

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
    focusApproval,
    isStuckToBottom,
    markUserScrollIntent,
    scrollToChatBottom: scrollToLatest,
    timelineRef,
    updateStickToBottom,
    viewRef
  };
}

export { chatRenderedMessageElement, type ChatMessageFocusPlace } from "./use-chat-message-focus";
