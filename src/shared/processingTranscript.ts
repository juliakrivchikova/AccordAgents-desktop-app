import type { ChatAgentActivityEvent } from "./types";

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
export function chatActivityStandsAlone(event: Pick<ChatAgentActivityEvent, "kind" | "status">): boolean {
  return event.kind === "status" || (event.kind === "approval" && event.status === "failed");
}

export function chatActivityGroupSummary(count: number): string {
  return `${count} ${count === 1 ? "command" : "commands"}`;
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
  } = {}
): ChatProcessingTranscriptView {
  const transcript = normalizeComparableText(transcriptContent ?? "");
  const final = normalizeComparableText(finalContent);
  const retainedStart = Math.max(0, options.retainedStart ?? 0);
  const notices = transcriptNotices(options);
  if (!transcript || !final || transcript === final) {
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
  if (!transcript.endsWith(final)) {
    return {
      leadingSegments: [{
        key: "full",
        content: transcriptContent ?? "",
        startOffset: retainedStart,
        endOffset: retainedStart + transcript.length
      }],
      renderFinalContent: false,
      notices
    };
  }
  const finalStart = transcript.length - final.length;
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
  const fences = codeFenceRanges(normalized);
  // An event keeps its own object when its place does not move, so a row
  // drawn from it is not drawn again on every streamed update.
  const events = (segment ? chatActivityEventsForSegment(activityEvents, segment) : activityEvents).map((event) => {
    const afterContentLength = outsideCodeFence(fences, snapActivityOffset(normalized, activityEventOffset(event, normalized.length)));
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

function normalizeComparableText(value: string): string {
  return value.replace(/\r\n/g, "\n").trim();
}

function activityEventOffset(event: ChatAgentActivityEvent, contentLength: number): number {
  return Math.max(0, Math.min(event.afterContentLength ?? 0, contentLength));
}

/** Where the text's fenced code blocks are, each from the start of its
 *  opening fence line to the end of its closing one (or the end of the text,
 *  while it is still open). */
function codeFenceRanges(content: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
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
      ranges.push([open.start, lineEnd]);
      open = undefined;
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  if (open) ranges.push([open.start, content.length]);
  return ranges;
}

/** A step made inside a code block is placed after the block, so the block
 *  is never cut in two (its two halves would draw as broken code). */
function outsideCodeFence(ranges: ReadonlyArray<[number, number]>, offset: number): number {
  for (const [start, end] of ranges) {
    if (offset > start && offset < end) return end;
    if (start >= offset) break;
  }
  return offset;
}

function snapActivityOffset(content: string, offset: number): number {
  const normalizedOffset = Math.max(0, Math.min(offset, content.length));
  if (normalizedOffset === 0) {
    return 0;
  }
  if (normalizedOffset >= content.length || chatTextEndsAtSentenceOrParagraphBoundary(content.slice(0, normalizedOffset))) {
    return normalizedOffset;
  }
  for (let index = normalizedOffset; index < content.length; index += 1) {
    if (content[index] === "\n" && content[index + 1] === "\n") {
      return index;
    }
    const sentenceEnd = sentenceBoundaryEndAt(content, index);
    if (sentenceEnd !== undefined) {
      return sentenceEnd;
    }
  }
  return content.length;
}

export function chatTextEndsAtSentenceOrParagraphBoundary(text: string): boolean {
  const normalized = text.replace(/\r\n/g, "\n").replace(/[ \t\f\v]+$/g, "");
  if (!normalized) {
    return false;
  }
  if (/[\r\n]$/.test(normalized)) {
    return true;
  }
  for (let index = 0; index < normalized.length; index += 1) {
    if (sentenceBoundaryEndAt(normalized, index) === normalized.length) {
      return true;
    }
  }
  return false;
}

function sentenceBoundaryEndAt(content: string, punctuationIndex: number): number | undefined {
  if (!/[.!?:]/.test(content[punctuationIndex] ?? "")) {
    return undefined;
  }
  let end = consumeClosingBoundaryChars(content, punctuationIndex + 1);
  if (content[end] === " " && content[end + 1] === "(") {
    const parentheticalEnd = content.indexOf(")", end + 2);
    if (parentheticalEnd > end + 2) {
      const afterParenthetical = consumeClosingBoundaryChars(content, parentheticalEnd + 1);
      if (afterParenthetical >= content.length || /\s/.test(content[afterParenthetical])) {
        return afterParenthetical;
      }
    }
  }
  if (end >= content.length || /\s/.test(content[end])) {
    return end;
  }
  return undefined;
}

function consumeClosingBoundaryChars(content: string, start: number): number {
  let cursor = start;
  while (/["')\]}”’]/.test(content[cursor] ?? "")) {
    cursor += 1;
  }
  return cursor;
}
