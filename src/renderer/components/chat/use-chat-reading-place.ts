import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Virtualizer } from "@tanstack/react-virtual";

import { holdPlace } from "../../lib/hold-place";
import type { ChatMessage } from "../../../shared/types";
import type { ChatTimelineRow } from "./chat-conversation-data";
import { drawnPanelRows, readPanelScroll } from "./chat-panel-scroll";
import { chatLeft, chatShown, readingPlaceToOpenAt, type ReadingPlace } from "./chat-reading-place";

type HeldRow = ReadingPlace["rows"][number];

/** The place a chat opens at when the window's Back brought it from a link
 *  (chat-reading-place.ts), while a row of it is among those loaded. */
export function useReadingPlaceToOpenAt(conversationId: string, rows: readonly ChatTimelineRow[]): {
  /** The row that holds it, when it is above the newest message. */
  row: HeldRow | undefined;
  sizeOf: (row: ChatTimelineRow | undefined) => number | undefined;
  /** Where the timeline is scrolled at first, its rows as high as `size` says. */
  offset: (size: (index: number) => number) => number | undefined;
} {
  const [opening] = useState(() => {
    const place = readingPlaceToOpenAt(conversationId);
    const indexById = new Map(place?.rows.length ? rows.map((row, index) => [row.id, index]) : []);
    const held = place?.rows.find((row) => indexById.has(row.id));
    return {
      row: held,
      sizeOf: (row: ChatTimelineRow | undefined) => (row ? place?.rowSizes.get(row.id) : undefined),
      offset: (size: (index: number) => number) => {
        if (!held) return undefined;
        let start = 0;
        for (let before = 0; before < indexById.get(held.id)!; before += 1) start += size(before);
        return start + held.offset;
      }
    };
  });
  return opening;
}

/** Holds the timeline at the place it opened at while its rows are measured,
 *  and keeps where it stood once the chat leaves the screen. */
export function useChatReadingPlace(
  conversationId: string,
  deps: {
    opening: ReturnType<typeof useReadingPlaceToOpenAt>;
    viewRef: RefObject<HTMLDivElement>;
    timelineRef: RefObject<HTMLDivElement>;
    rowsRef: RefObject<readonly ChatTimelineRow[]>;
    messages: readonly ChatMessage[];
    virtualizer: Virtualizer<HTMLDivElement, Element>;
    followsLatest: () => boolean;
    noteScrollWritten: (scrollTop: number) => void;
    /** It stands there, or something else was asked for. */
    onSettled: () => void;
    /** A message was asked for meanwhile: the place gives way. */
    givesWay: () => boolean;
  }
): void {
  const latest = useRef(deps);
  latest.current = deps;
  useLayoutEffect(() => {
    chatShown(conversationId);
    const { row } = deps.opening;
    const stop = row && holdPlace(() => putAtRow(latest.current, row), () => latest.current.onSettled());
    return () => {
      stop?.();
      chatLeft(conversationId, placeNow(latest.current));
    };
  }, [conversationId]);
}

type Shown = Parameters<typeof useChatReadingPlace>[1];

function putAtRow({ virtualizer, timelineRef, noteScrollWritten, givesWay }: Shown, row: HeldRow): "held" | "moved" | "over" {
  const timeline = timelineRef.current;
  const item = virtualizer.measurementsCache.find((candidate) => candidate.key === row.id);
  if (!timeline || !item || givesWay()) return "over";
  const top = Math.min(item.start + Math.min(row.offset, item.size), timeline.scrollHeight - timeline.clientHeight);
  if (Math.abs(timeline.scrollTop - top) <= 1) return "held";
  timeline.scrollTop = top;
  noteScrollWritten(timeline.scrollTop);
  return "moved";
}

function placeNow({ viewRef, timelineRef, rowsRef, messages, virtualizer, followsLatest }: Shown): ReadingPlace {
  const items = virtualizer.measurementsCache;
  const { scrollTop = 0, clientHeight = 0 } = timelineRef.current ?? {};
  const rows = followsLatest() ? [] : items
    .filter((item) => item.end > scrollTop && item.start < scrollTop + clientHeight && rowsRef.current?.[item.index]?.type !== "load-older")
    .map((item) => ({ id: String(item.key), offset: scrollTop - item.start }));
  const panel = readPanelScroll(viewRef.current);
  const read = new Set([...rows.map((row) => row.id), ...(panel?.anchor ? drawnPanelRows(viewRef.current) : [])]);
  const oldest = messages.find((message) => read.has(message.id));
  return {
    rows,
    rowSizes: new Map(items.map((item) => [String(item.key), item.size])),
    ...(oldest ? { messageId: oldest.id } : {}),
    ...(panel ? { panel } : {})
  };
}
