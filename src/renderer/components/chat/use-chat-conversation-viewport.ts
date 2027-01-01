import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatMessageFocusRequest } from "./chat-conversation-types";
import type { ChatTimelineRow } from "./chat-conversation-data";
import { measureRowAndRemember } from "./chat-timeline-row-clip";
import { followsLatestAfterScroll, isWrittenIn, SUBPIXEL_PX, watchCommentPress } from "./chat-timeline-follow";
import { useOlderMessagesTopUp, useStableRowKeys } from "./chat-timeline-scroll";
import { lastKnownTimelineRect, useDetachedVirtualizer, type ChatTimelineViewport } from "./chat-timeline-virtualizer";
import { cancelTrailingFrames, createTrailingFrames, runInNextFrames } from "../../lib/trailing-frames";
import type { ChatConversationViewportProps } from "./chat-conversation-viewport-types";
import { useChatMessageFocus } from "./use-chat-message-focus";
import { useChatReadingPlace, useReadingPlaceToOpenAt } from "./use-chat-reading-place";
import { subscribeRunProgress } from "../../app/progress-store";

const USER_SCROLL_INTENT_MS = 900;
// After a pin, the view is pinned again at these delays: rows measured or
// images laid out late grow the content after the frames that followed it.
const PIN_SETTLE_DELAYS_MS = [80, 180];
// Pages in a row that add no row before the top-up stops loading by itself
// ("Load older messages" goes on). The sessions view shows few of the
// loaded messages; the classic view hides only thread replies.
const MAX_BARREN_LOADS_SESSIONS = 2;
const MAX_BARREN_LOADS_CLASSIC = 3;

export function useChatConversationViewport(props: ChatConversationViewportProps): {
  /** The same object for the chat's life: what the timeline draws its rows from. */
  timeline: ChatTimelineViewport;
  dismissMessageFocus: (target?: EventTarget | null) => boolean;
  focusChatMessage: (messageId: string, threadRootId?: string) => boolean;
  /** Brings a pending card into view where the chat shows it (in a member's
   *  open session when one is named) and marks it. */
  focusApproval: (approvalId: string, participantId?: string) => void;
  isStuckToBottom: boolean;
  markUserScrollIntent: () => void;
  scrollToChatBottom: () => void;
  updateStickToBottom: () => void;
  viewRef: React.RefObject<HTMLDivElement>;
} {
  const viewRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const opening = useReadingPlaceToOpenAt(props.conversationId, props.chatTimelineRows);
  const stickToBottomRef = useRef(!opening.row);
  const [isStuckToBottom, setIsStuckToBottom] = useState(!opening.row);
  const holdsPlaceRef = useRef(Boolean(opening.row));
  // The position the User last left, or the app last wrote: a scroll event moves
  // from it by the User's own move only.
  const lastScrollTopRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  const noteScrollWritten = (scrollTop: number): void => {
    lastScrollTopRef.current = scrollTop;
  };
  const scrollScheduleIdRef = useRef(0);
  // The frames and timers a pin to the bottom runs in again (scheduleScrollToChatBottom).
  const [scrollFrames] = useState(createTrailingFrames);
  const settleTimersRef = useRef<number[]>([]);
  useEffect(() => () => {
    cancelTrailingFrames(scrollFrames);
    clearSettleTimers(settleTimersRef.current);
  }, [scrollFrames]);
  const handledFocusNonceRef = useRef(0);
  const userScrollIntentUntilRef = useRef(0);
  const rowsRef = useRef(props.chatTimelineRows);
  rowsRef.current = props.chatTimelineRows;
  const rowKeys = useStableRowKeys(props.chatTimelineRows);
  const getItemKey = useCallback((index: number) => rowKeys[index] ?? index, [rowKeys]);
  const estimateSize = useCallback((index: number) => opening.sizeOf(rowsRef.current[index]) ?? estimatedRowSize(rowsRef.current[index]), [opening]);
  const initialRect = useRef(lastKnownTimelineRect() ?? { width: 0, height: 0 });
  const { virtualizer: chatVirtualizer, subscribe } = useDetachedVirtualizer({
    count: props.chatTimelineRows.length,
    getScrollElement: () => timelineRef.current,
    estimateSize,
    getItemKey,
    measureElement: measureRowAndRemember,
    // A chat opens at its newest message: lay the first frame out at the end rather
    // than at the top and then jump, which painted blank frames while opening. Not
    // when it opens to jump to a message: that would scroll to the bottom first; nor
    // where the window's Back brings it at the place it was left at.
    initialOffset: () => opening.offset(estimateSize) ?? (stickToBottomRef.current && !hasUnconsumedFocusIntent() ? Number.MAX_SAFE_INTEGER : 0),
    initialRect: initialRect.current,
    overscan: 8,
    // The end of a scroll is read from the browser's scrollend event, which reports the
    // position at that moment. The default timer instead re-applied the position of the
    // last scroll event, undoing a position the anchoring had just set.
    useScrollendEvent: true
  });
  // While the User is turning the wheel or writing in it the view does not snap back to the bottom.
  const [timeline] = useState<ChatTimelineViewport>(() => ({
    virtualizer: chatVirtualizer,
    timelineRef,
    subscribe,
    followsLatest: () => stickToBottomRef.current && !staysPut(),
    noteScrollWritten
  }));
  // A jump to a message is not interrupted by older pages arriving under it.
  // The sessions view's main timeline (it alone opens messages outside it)
  // shows few of the loaded messages.
  const requestOlderMessages = useOlderMessagesTopUp(timelineRef, {
    ...props, loadedMessageCount: props.messages.length, visibleRowCount: props.topLevelMessages.length,
    maxBarrenLoads: props.openOutsideTimeline ? MAX_BARREN_LOADS_SESSIONS : MAX_BARREN_LOADS_CLASSIC
  }, () => !viewRef.current?.hasAttribute("data-focus-navigating"));

  function setStickToBottom(next: boolean): void {
    stickToBottomRef.current = next;
    setIsStuckToBottom((current) => (current === next ? current : next));
  }

  function hasRecentUserScrollIntent(): boolean {
    return Date.now() <= userScrollIntentUntilRef.current;
  }

  function staysPut(): boolean {
    return hasRecentUserScrollIntent() || isWrittenIn(timelineRef.current);
  }

  function clearUserScrollIntent(): void {
    userScrollIntentUntilRef.current = 0;
  }

  function markUserScrollIntent(): void {
    userScrollIntentUntilRef.current = Date.now() + USER_SCROLL_INTENT_MS;
  }

  function detachFromBottom(): void {
    setStickToBottom(false);
    cancelPins();
  }

  // No pin asked for before now runs any more.
  function cancelPins(): void {
    scrollScheduleIdRef.current += 1;
    cancelTrailingFrames(scrollFrames);
    clearSettleTimers(settleTimersRef.current);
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
    if (rowsRef.current.length === 0) {
      return;
    }
    clearUserScrollIntent();
    // A plain write, not the virtualizer's scrollToIndex: that keeps steering to the
    // last row for up to five seconds, and pulled the view back down as the answer
    // grew when the User had scrolled up within a frame of the pin. None when the
    // view is at the end already: a pin runs on every streamed chunk.
    const timeline = timelineRef.current;
    if (timeline && timeline.scrollHeight - timeline.clientHeight - timeline.scrollTop > SUBPIXEL_PX) {
      timeline.scrollTop = timeline.scrollHeight;
      noteScrollWritten(timeline.scrollTop);
    }
  }

  /**
   * Pins the view to the end now (`now`: the DOM already shows the change, as in
   * a layout effect) and again in the next two frames and after the settle
   * delays, for the newest pin only: a newer one replaces the frames and timers of
   * the one before (an older one's check does nothing once a newer exists), and
   * leaving the end cancels them. One frame waits at a time, however many updates
   * arrive while the window draws none.
   */
  function scheduleScrollToChatBottom(now: boolean): void {
    const scheduleId = scrollScheduleIdRef.current + 1;
    scrollScheduleIdRef.current = scheduleId;
    clearSettleTimers(settleTimersRef.current);
    const scrollIfCurrent = (): void => {
      if (scrollScheduleIdRef.current === scheduleId && stickToBottomRef.current && !staysPut()) {
        scrollToChatBottom();
      }
    };
    if (now) {
      scrollIfCurrent();
    }
    runInNextFrames(scrollFrames, scrollIfCurrent, 2);
    settleTimersRef.current = PIN_SETTLE_DELAYS_MS.map((delay) => window.setTimeout(scrollIfCurrent, delay));
  }

  function scrollToLatest(): void {
    clearUserScrollIntent();
    setStickToBottom(true);
    // A jump to a message leaves the virtualizer steering to its row for up to five
    // seconds; an offset target ends that, so an older page landing then cannot pull
    // the view back up.
    const timeline = timelineRef.current;
    if (timeline && rowsRef.current.length > 0) {
      chatVirtualizer.scrollToOffset(timeline.scrollHeight, { align: "start" });
    }
    scheduleScrollToChatBottom(true);
  }

  function matchingFocusRequest(): ChatMessageFocusRequest | undefined {
    const request = props.messageFocusRequest;
    return request && (!request.conversationId || request.conversationId === props.conversationId)
      ? request
      : undefined;
  }

  function hasUnconsumedFocusIntent(): boolean {
    return holdsPlaceRef.current || asksForMessage();
  }

  function asksForMessage(): boolean {
    const request = matchingFocusRequest();
    return Boolean(request && (request.pending || request.nonce !== handledFocusNonceRef.current));
  }

  function suppressAutoScrollForFocus(): void {
    cancelPins();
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
  useChatReadingPlace(props.conversationId, {
    opening, viewRef, timelineRef, rowsRef, messages: props.messages, virtualizer: chatVirtualizer, noteScrollWritten,
    followsLatest: () => stickToBottomRef.current,
    givesWay: asksForMessage,
    onSettled: () => {
      holdsPlaceRef.current = false;
      if (!asksForMessage()) focusNavigation.cancel();
    }
  });

  const latestPlanSignature = props.latestProgress?.agentProgress?.plan
    ?.map((step) => `${step.status}:${step.text}`)
    .join("\n");

  const pinOnProgressRef = useRef({ hasUnconsumedFocusIntent, scheduleScrollToChatBottom, suppressAutoScrollForFocus });
  pinOnProgressRef.current = { hasUnconsumedFocusIntent, scheduleScrollToChatBottom, suppressAutoScrollForFocus };

  // Follow streaming chunks from the external progress store without re-rendering ChatConversationView.
  // A chunk is told before its row draws it, so the pin waits for the next frame.
  useEffect(() => {
    const runIds = props.relevantRunIds;
    if (!runIds || runIds.size === 0) return;
    return subscribeRunProgress(runIds, () => {
      if (pinOnProgressRef.current.hasUnconsumedFocusIntent()) {
        pinOnProgressRef.current.suppressAutoScrollForFocus();
        return;
      }
      if (!timelineRef.current || !stickToBottomRef.current || staysPut()) {
        return;
      }
      pinOnProgressRef.current.scheduleScrollToChatBottom(false);
    });
  }, [props.relevantRunIds]);

  // Keep the bottom pinned if the composer grows taller (multiline input) without reacting to ordinary keystrokes.
  useEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline || typeof ResizeObserver === "undefined") return;
    let lastHeight = timeline.clientHeight;
    const commentPress = watchCommentPress(timeline, detachFromBottom);
    const observer = new ResizeObserver(() => {
      const nextHeight = timeline.clientHeight;
      if (nextHeight === lastHeight) return;
      lastHeight = nextHeight;
      // A comment just added here puts the waiting line over the composer: its place stays under her eyes.
      if (!stickToBottomRef.current || staysPut() || commentPress.isRecent() || pinOnProgressRef.current.hasUnconsumedFocusIntent()) {
        return;
      }
      pinOnProgressRef.current.scheduleScrollToChatBottom(true);
    });
    observer.observe(timeline);
    return () => { observer.disconnect(); commentPress.stop(); };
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
    scheduleScrollToChatBottom(true);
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
    props.chatTimelineRows.length
  ]);

  useLayoutEffect(() => {
    if (hasUnconsumedFocusIntent()) {
      focusNavigation.begin();
      suppressAutoScrollForFocus();
      return;
    }
    focusNavigation.cancel();
    setStickToBottom(true);
    scheduleScrollToChatBottom(true);
  }, [props.conversationId, props.messageFocusRequest?.nonce, props.messageFocusRequest?.pending]);

  // The same functions for the chat's life: the memoized timeline gets them.
  const handlersRef = useRef({ updateStickToBottom, scrollToLatest, dismissMessageFocus });
  handlersRef.current = { updateStickToBottom, scrollToLatest, dismissMessageFocus };
  const [stable] = useState(() => ({
    updateStickToBottom: () => handlersRef.current.updateStickToBottom(),
    scrollToChatBottom: () => handlersRef.current.scrollToLatest(),
    dismissMessageFocus: (target?: EventTarget | null) => handlersRef.current.dismissMessageFocus(target),
    markUserScrollIntent
  }));

  return {
    timeline,
    dismissMessageFocus: stable.dismissMessageFocus,
    focusChatMessage,
    focusApproval,
    isStuckToBottom,
    markUserScrollIntent: stable.markUserScrollIntent,
    scrollToChatBottom: stable.scrollToChatBottom,
    updateStickToBottom: stable.updateStickToBottom,
    viewRef
  };
}

function estimatedRowSize(row: ChatTimelineRow | undefined): number {
  if (row?.type === "message") {
    return 170;
  }
  if (row?.type === "approval") {
    return 62; // a settled approval: one line (ChatUsedApprovalLine)
  }
  return 56;
}

function clearSettleTimers(timers: number[]): void {
  for (const timer of timers.splice(0)) window.clearTimeout(timer);
}

export { chatRenderedMessageElement, type ChatMessageFocusPlace } from "./use-chat-message-focus";
