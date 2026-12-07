import { useLayoutEffect, useReducer, useState, type RefObject } from "react";
import {
  Virtualizer,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type Rect,
  type VirtualItem,
  type VirtualizerOptions
} from "@tanstack/react-virtual";

import { useAnchoredVirtualItems } from "./chat-timeline-scroll";

type TimelineVirtualizer = Virtualizer<HTMLDivElement, Element>;

export type TimelineVirtualizerOptions = Omit<
  VirtualizerOptions<HTMLDivElement, Element>,
  "observeElementRect" | "observeElementOffset" | "scrollToFn" | "onChange"
>;

/** What the main timeline needs of its chat's viewport
 *  (useChatConversationViewport): the same object for the chat's life. */
export interface ChatTimelineViewport {
  virtualizer: TimelineVirtualizer;
  timelineRef: RefObject<HTMLDivElement>;
  /** Called on each change of the virtualizer's range or scrolling state. */
  subscribe: (listener: () => void) => () => void;
  /** Whether the view follows the newest message right now. */
  followsLatest: () => boolean;
  /** Told each position the timeline writes, so it is not taken for the User's scroll. */
  noteScrollWritten: (scrollTop: number) => void;
}

// The size of the timeline last drawn. A chat opened next has a timeline of the
// same size: its first frame lays out its rows at once instead of none until
// the scroller is measured, which took a second commit to open a chat.
let lastTimelineRect: Rect | undefined;

/** The size a new timeline starts from (the virtualizer's initialRect). */
export function lastKnownTimelineRect(): Rect | undefined {
  return lastTimelineRect;
}

interface DetachedVirtualizer {
  virtualizer: TimelineVirtualizer;
  subscribe: (listener: () => void) => () => void;
}

/**
 * @tanstack/react-virtual's useVirtualizer, except that a change of the range
 * re-renders only what subscribed to it (the timeline, useChatTimelineItems),
 * not the component that owns it. It was owned by the chat view, so every
 * scroll step drew the whole view again: its model, header, dock and composer.
 */
export function useDetachedVirtualizer(options: TimelineVirtualizerOptions): DetachedVirtualizer {
  const [owned] = useState(() => {
    const listeners = new Set<() => void>();
    const notify = (): void => {
      for (const listener of listeners) listener();
    };
    const resolve = (next: TimelineVirtualizerOptions): VirtualizerOptions<HTMLDivElement, Element> => ({
      observeElementRect,
      observeElementOffset,
      scrollToFn: elementScroll,
      ...next,
      onChange: notify
    });
    return {
      resolve,
      virtualizer: new Virtualizer<HTMLDivElement, Element>(resolve(options)),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }
    };
  });
  owned.virtualizer.setOptions(owned.resolve(options));
  useLayoutEffect(() => owned.virtualizer._didMount(), [owned]);
  useLayoutEffect(() => {
    owned.virtualizer._willUpdate();
  });
  return owned;
}

/** The rows the timeline draws now, kept in place as the layout changes
 *  (useAnchoredVirtualItems); re-rendered by the virtualizer's changes. */
export function useChatTimelineItems(viewport: ChatTimelineViewport): VirtualItem[] {
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  useLayoutEffect(() => viewport.subscribe(rerender), [viewport]);
  // The scroller is drawn here: attach it before the anchoring below reads it.
  useLayoutEffect(() => {
    viewport.virtualizer._willUpdate();
    const rect = viewport.virtualizer.scrollRect;
    if (rect && rect.height > 0) lastTimelineRect = rect;
  });
  return useAnchoredVirtualItems(viewport.virtualizer, viewport.timelineRef, viewport.followsLatest, viewport.noteScrollWritten);
}
