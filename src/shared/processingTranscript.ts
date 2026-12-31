import { endsAtSentenceOrParagraph, lowerBound, nextSentenceOrParagraphEnd, sentenceBreaks, type SentenceBreaks } from "./sentenceBreaks";
import { isReplyCardEvent } from "./replyCards";
import type { ChatAgentActivityEvent } from "./types";
import { type AppText, appSentence } from "./i18n/appText";

export interface ChatTranscriptSegment {
  key: "prefix" | "final" | "full";
  content: string;
  startOffset: number;
  endOffset: number;
}

export interface ChatProcessingTranscriptView {
  leadingSegments: ChatTranscriptSegment[];
  finalSegment?: ChatTranscriptSegment;
  renderFinalContent: boolean;
  /** Span `[start, end)` in LF-normalized `full` segment content holding the final reply text when `renderFinalContent` is false. */
  fullFinalSpan?: { start: number; end: number };
  notices: string[];
}

export type ChatInlineTranscriptPart =
  | { kind: "text"; text: string }
  | { kind: "activity"; event: ChatAgentActivityEvent };

export type ChatInlineTranscriptBlock =
  | { kind: "text"; text: string }
  | { kind: "activity-group"; events: ChatAgentActivityEvent[] }
  | { kind: "activity"; event: ChatAgentActivityEvent };

/**
 * Consecutive activities form one group. Notices about the run itself (a stalled provider, a
 * failed background task, a failed approval) are not commands: they stay visible as their own
 * rows and end the group around them.
 */
export function chatInlineTranscriptBlocks(parts: ChatInlineTranscriptPart[]): ChatInlineTranscriptBlock[] {
  const blocks: ChatInlineTranscriptBlock[] = [];
  for (const part of parts) {
    if (part.kind === "text") {
      // Whitespace between two activities renders nothing, so it must not split their group.
      if (part.text.trim()) {
        blocks.push({ kind: "text", text: part.text });
      }
      continue;
    }
    if (chatActivityStandsAlone(part.event)) {
      blocks.push({ kind: "activity", event: part.event });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (last?.kind === "activity-group") {
      last.events.push(part.event);
    } else {
      blocks.push({ kind: "activity-group", events: [part.event] });
    }
  }
  return blocks;
}

/** A notice about the run itself rather than a step of the member's (a
 *  stalled provider, a re-sign-in, a background task running or finished):
 *  shown as its own row where it came, never folded into a running reply's
 *  one live step line (the User, 2026-11-27). */
export function chatActivityStandsAlone(event: Pick<ChatAgentActivityEvent, "kind" | "status"> & { id?: string }): boolean {
  // An answered card placed in its reply stands where it was asked too (replyCards.ts).
  return event.kind === "status" || event.kind === "warning" || (event.kind === "approval" && event.status === "failed") || (event.id !== undefined && isReplyCardEvent({ id: event.id }));
}

export function chatActivityGroupSummary(count: number): AppText {
  return appSentence(`${count} ${count === 1 ? "command" : "commands"}`);
}

export function chatProcessingTranscriptPrefix(transcriptContent: string, finalContent: string): string {
  const transcript = normalizeComparableText(transcriptContent);
  const final = normalizeComparableText(finalContent);
  if (!transcript || !final || transcript === final || !transcript.endsWith(final)) {
    return "";
  }
  return transcript.slice(0, transcript.length - final.length).trimEnd();
}

export function chatProcessingTranscriptView(
  transcriptContent: string | undefined,
  finalContent: string,
  options: {
    retainedStart?: number;
    truncated?: boolean;
    omittedActivityEventCount?: number;
    /** Stored reply text before display normalization (e.g. stripping control blocks or collapsing extra blank lines). */
    rawFinalContent?: string;
  } = {}
): ChatProcessingTranscriptView {
  const transcript = normalizeComparableText(transcriptContent ?? "");
  const final = normalizeComparableText(finalContent);
  const rawFinal = options.rawFinalContent !== undefined ? normalizeComparableText(options.rawFinalContent) : "";
  const retainedStart = Math.max(0, options.retainedStart ?? 0);
  const notices = transcriptNotices(options);
  if (!transcript || !final) {
    return {
      leadingSegments: [],
      finalSegment: final ? {
        key: "final",
        content: finalContent,
        startOffset: retainedStart,
        endOffset: retainedStart + transcript.length
      } : undefined,
      renderFinalContent: true,
      notices
    };
  }
  const matchedFinal = rawFinal && (transcript === rawFinal || transcript.endsWith(rawFinal))
    ? rawFinal
    : (transcript === final || transcript.endsWith(final)) ? final : undefined;
  if (matchedFinal === transcript) {
    return {
      leadingSegments: [],
      finalSegment: {
        key: "final",
        content: finalContent,
        startOffset: retainedStart,
        endOffset: retainedStart + transcript.length
      },
      renderFinalContent: true,
      notices
    };
  }
  if (!matchedFinal) {
    const rawNormalized = (transcriptContent ?? "").replace(/\r\n/g, "\n");
    const fullFinalSpan = (rawFinal && rawFinal !== final ? findStandaloneFinalSpan(rawNormalized, rawFinal) : undefined)
      ?? findStandaloneFinalSpan(rawNormalized, final);
    return {
      leadingSegments: [{
        key: "full",
        content: transcriptContent ?? "",
        startOffset: retainedStart,
        endOffset: retainedStart + transcript.length
      }],
      renderFinalContent: false,
      ...(fullFinalSpan ? { fullFinalSpan } : {}),
      notices
    };
  }
  const finalStart = transcript.length - matchedFinal.length;
  const prefixRaw = transcript.slice(0, finalStart);
  const prefix = prefixRaw.trimEnd();
  return {
    leadingSegments: prefix ? [{
      key: "prefix",
      content: prefix,
      startOffset: retainedStart,
      endOffset: retainedStart + prefixRaw.length
    }] : [],
    finalSegment: {
      key: "final",
      content: finalContent,
      startOffset: retainedStart + finalStart,
      endOffset: retainedStart + transcript.length
    },
    renderFinalContent: true,
    notices
  };
}

export function chatProcessingTranscriptViewHasHidden(view: ChatProcessingTranscriptView, activityEvents: ChatAgentActivityEvent[]): boolean {
  if (view.notices.length > 0) {
    return true;
  }
  if (view.leadingSegments.some((segment) => segment.content.trim() || chatActivityEventsForSegment(activityEvents, segment).length > 0)) {
    return true;
  }
  return Boolean(view.finalSegment && chatActivityEventsForSegment(activityEvents, view.finalSegment).length > 0);
}

export function chatActivityEventsForSegment(activityEvents: ChatAgentActivityEvent[], segment: ChatTranscriptSegment): ChatAgentActivityEvent[] {
  const contentLength = segment.content.replace(/\r\n/g, "\n").length;
  const events: ChatAgentActivityEvent[] = [];
  for (const event of activityEvents) {
    const rawOffset = event.afterContentLength ?? 0;
    if (rawOffset < segment.startOffset || rawOffset > segment.endOffset) {
      continue;
    }
    if (segment.key === "prefix" && rawOffset === segment.endOffset) {
      continue;
    }
    events.push({
      ...event,
      afterContentLength: Math.max(0, Math.min(rawOffset - segment.startOffset, contentLength))
    });
  }
  return events.sort((left, right) => {
    const offsetDelta = (left.afterContentLength ?? 0) - (right.afterContentLength ?? 0);
    return offsetDelta || left.sequence - right.sequence;
  });
}

export function chatInlineTranscriptParts(
  content: string,
  activityEvents: ChatAgentActivityEvent[],
  segment?: ChatTranscriptSegment
): ChatInlineTranscriptPart[] {
  const { normalized, spans } = chatInlineTranscriptSpans(content, activityEvents, segment);
  return spans.map((span) => span.kind === "text" ? { kind: "text", text: normalized.slice(span.from, span.to) } : span);
}

/** Like `chatInlineTranscriptParts`, but excises `[omit.start, omit.end)` from text spans while keeping all surrounding text and activity events in place. */
export function chatInlineTranscriptPartsWithoutSpan(
  content: string,
  activityEvents: ChatAgentActivityEvent[],
  segment: ChatTranscriptSegment,
  omit: { start: number; end: number }
): ChatInlineTranscriptPart[] {
  const { normalized, spans } = chatInlineTranscriptSpans(content, activityEvents, segment);
  const parts: ChatInlineTranscriptPart[] = [];
  for (const span of spans) {
    if (span.kind === "activity") {
      parts.push(span);
      continue;
    }
    if (span.to <= omit.start || span.from >= omit.end) {
      parts.push({ kind: "text", text: normalized.slice(span.from, span.to) });
      continue;
    }
    if (span.from < omit.start) parts.push({ kind: "text", text: normalized.slice(span.from, omit.start) });
    if (span.to > omit.end) parts.push({ kind: "text", text: normalized.slice(omit.end, span.to) });
  }
  return parts;
}

/** Whether `segment` has non-whitespace text outside an optional omitted final span. */
export function chatSegmentHasVisibleText(segment: ChatTranscriptSegment, omit?: { start: number; end: number }): boolean {
  if (!omit) return Boolean(segment.content.trim());
  const normalized = segment.content.replace(/\r\n/g, "\n");
  return Boolean((normalized.slice(0, omit.start) + normalized.slice(omit.end)).trim());
}

export type ChatInlineTranscriptSpan =
  | { kind: "text"; from: number; to: number }
  | { kind: "activity"; event: ChatAgentActivityEvent };

/** The streamed text and the activity in the order they came, each text
 *  part as where it sits in the text (its line ends made "\n"). */
export function chatInlineTranscriptSpans(
  content: string,
  activityEvents: ChatAgentActivityEvent[],
  segment?: ChatTranscriptSegment
): { normalized: string; spans: ChatInlineTranscriptSpan[] } {
  const normalized = content.replace(/\r\n/g, "\n");
  const placed = segment ? chatActivityEventsForSegment(activityEvents, segment) : activityEvents;
  if (placed.length === 0) {
    return { normalized, spans: normalized ? [{ kind: "text", from: 0, to: normalized.length }] : [] };
  }
  // Built once for the text and only when a step falls inside it.
  let fences: CodeFences | undefined;
  let breaks: SentenceBreaks | undefined;
  const place = (offset: number): number => {
    if (offset <= 0 || offset >= normalized.length) return offset;
    breaks ??= sentenceBreaks(normalized);
    fences ??= codeFenceRanges(normalized);
    const snapped = endsAtSentenceOrParagraph(breaks, offset) ? offset : nextSentenceOrParagraphEnd(breaks, offset);
    return outsideCodeFence(fences, snapped);
  };
  // An event keeps its own object when its place does not move, so a row
  // drawn from it is not drawn again on every streamed update.
  const events = placed.map((event) => {
    const afterContentLength = place(activityEventOffset(event, normalized.length));
    return event.afterContentLength === afterContentLength ? event : { ...event, afterContentLength };
  }).sort((left, right) => {
    const offsetDelta = activityEventOffset(left, normalized.length) - activityEventOffset(right, normalized.length);
    return offsetDelta || left.sequence - right.sequence;
  });
  const spans: ChatInlineTranscriptSpan[] = [];
  let cursor = 0;
  for (const event of events) {
    const offset = activityEventOffset(event, normalized.length);
    if (offset > cursor) {
      spans.push({ kind: "text", from: cursor, to: offset });
    }
    spans.push({ kind: "activity", event });
    cursor = Math.max(cursor, offset);
  }
  if (cursor < normalized.length) {
    spans.push({ kind: "text", from: cursor, to: normalized.length });
  }
  return { normalized, spans };
}

function transcriptNotices(options: { truncated?: boolean; omittedActivityEventCount?: number }): string[] {
  const notices: string[] = [];
  if (options.truncated) {
    notices.push("Earlier stream output omitted.");
  }
  if (options.omittedActivityEventCount && options.omittedActivityEventCount > 0) {
    const count = options.omittedActivityEventCount;
    notices.push(`${count} earlier ${count === 1 ? "activity" : "activities"} omitted.`);
  }
  return notices;
}

/** Finds the last standalone line-bounded occurrence of a trimmed `needle` inside LF-normalized transcript text. */
function findStandaloneFinalSpan(rawNormalized: string, needle: string): { start: number; end: number } | undefined {
  if (!needle) return undefined;
  let searchFrom = rawNormalized.length;
  while (searchFrom >= 0) {
    const start = rawNormalized.lastIndexOf(needle, searchFrom);
    if (start < 0) return undefined;
    const prevNl = start > 0 ? rawNormalized.lastIndexOf("\n", start - 1) : -1;
    let beforeBlank = true;
    for (let i = start - 1; i > prevNl; i -= 1) {
      if (rawNormalized[i]!.trim()) { beforeBlank = false; break; }
    }
    if (beforeBlank) {
      const end = start + needle.length;
      const nextNl = rawNormalized.indexOf("\n", end);
      const lineEnd = nextNl < 0 ? rawNormalized.length : nextNl;
      let afterBlank = true;
      for (let i = end; i < lineEnd; i += 1) {
        if (rawNormalized[i]!.trim()) { afterBlank = false; break; }
      }
      if (afterBlank) return { start, end };
    }
    // Any earlier match on this same line would still have non-whitespace after it (the failed candidate itself).
    if (prevNl <= 0) return undefined;
    searchFrom = prevNl - 1;
  }
  return undefined;
}

function normalizeComparableText(value: string): string {
  return value.replace(/\r\n/g, "\n").trim();
}

function activityEventOffset(event: ChatAgentActivityEvent, contentLength: number): number {
  return Math.max(0, Math.min(event.afterContentLength ?? 0, contentLength));
}

/** Where a text's fenced code blocks are, each from the start of its opening
 *  fence line (`starts`) to the end of its closing one (`ends`, or the end of
 *  the text while it is still open), ascending; blocks never overlap. */
interface CodeFences {
  starts: number[];
  ends: number[];
}

function codeFenceRanges(content: string): CodeFences {
  const ranges: CodeFences = { starts: [], ends: [] };
  if (!content.includes("```") && !content.includes("~~~")) {
    return ranges;
  }
  let open: { start: number; fence: string } | undefined;
  let lineStart = 0;
  while (lineStart <= content.length) {
    const newline = content.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? content.length : newline;
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(content.slice(lineStart, lineEnd))?.[1];
    if (fence && !open) {
      open = { start: lineStart, fence };
    } else if (fence && open && fence[0] === open.fence[0] && fence.length >= open.fence.length
      && !content.slice(lineStart, lineEnd).trim().slice(fence.length).trim()) {
      ranges.starts.push(open.start);
      ranges.ends.push(lineEnd);
      open = undefined;
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  if (open) {
    ranges.starts.push(open.start);
    ranges.ends.push(content.length);
  }
  return ranges;
}

/** A step made inside a code block is placed after the block, so the block
 *  is never cut in two (its two halves would draw as broken code). Only the
 *  last block opened before the step can hold it. */
function outsideCodeFence(fences: CodeFences, offset: number): number {
  const block = lowerBound(fences.starts, offset) - 1;
  return block >= 0 && offset < fences.ends[block]! ? fences.ends[block]! : offset;
}

export function chatTextEndsAtSentenceOrParagraphBoundary(text: string): boolean {
  const normalized = text.replace(/\r\n/g, "\n");
  return endsAtSentenceOrParagraph(sentenceBreaks(normalized), normalized.length);
}
