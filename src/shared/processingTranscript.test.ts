// Steps are placed in a streamed reply by an index of where its sentences and
// paragraphs end (sentenceBreaks.ts). It must place every step exactly where
// the scan it replaced did: the old code is kept here as the oracle, and both
// run on realistic replies, on random text full of the characters the rules
// look at, and on a stream as it grows and is corrected.
import assert from "node:assert/strict";
import test from "node:test";

import { phoneWorkedOrder } from "./liveReplyOrder";
import { chatActivityEventsForSegment, chatInlineTranscriptSpans, chatProcessingTranscriptView, chatTextEndsAtSentenceOrParagraphBoundary, type ChatTranscriptSegment } from "./processingTranscript";
import type { ChatAgentActivityEvent } from "./types";

// ---- The oracle: placement as it was before the index (beta 9c8aa25e). ----

function oracleSpans(content: string, activityEvents: ChatAgentActivityEvent[], segment?: ChatTranscriptSegment): ReturnType<typeof chatInlineTranscriptSpans> {
  const normalized = content.replace(/\r\n/g, "\n");
  const fences = oracleFences(normalized);
  const offsetOf = (event: ChatAgentActivityEvent): number => Math.max(0, Math.min(event.afterContentLength ?? 0, normalized.length));
  const events = (segment ? chatActivityEventsForSegment(activityEvents, segment) : activityEvents).map((event) => {
    const afterContentLength = oracleOutsideFence(fences, oracleSnap(normalized, offsetOf(event)));
    return event.afterContentLength === afterContentLength ? event : { ...event, afterContentLength };
  }).sort((left, right) => offsetOf(left) - offsetOf(right) || left.sequence - right.sequence);
  const spans: ReturnType<typeof chatInlineTranscriptSpans>["spans"] = [];
  let cursor = 0;
  for (const event of events) {
    const offset = offsetOf(event);
    if (offset > cursor) spans.push({ kind: "text", from: cursor, to: offset });
    spans.push({ kind: "activity", event });
    cursor = Math.max(cursor, offset);
  }
  if (cursor < normalized.length) spans.push({ kind: "text", from: cursor, to: normalized.length });
  return { normalized, spans };
}

function oracleFences(content: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  if (!content.includes("```") && !content.includes("~~~")) return ranges;
  let open: { start: number; fence: string } | undefined;
  let lineStart = 0;
  while (lineStart <= content.length) {
    const newline = content.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? content.length : newline;
    // "```x```" is code within a line and opens no block; one ends at any indent, as on screen.
    const fence = (open ? /^\s*(`{3,}|~{3,})/ : /^ {0,3}(`{3,}(?![^`]*`)|~{3,})/).exec(content.slice(lineStart, lineEnd))?.[1];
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

function oracleOutsideFence(ranges: ReadonlyArray<[number, number]>, offset: number): number {
  for (const [start, end] of ranges) {
    if (offset > start && offset < end) return end;
    if (start >= offset) break;
  }
  return offset;
}

function oracleSnap(content: string, offset: number): number {
  const at = Math.max(0, Math.min(offset, content.length));
  if (at === 0) return 0;
  if (at >= content.length || oracleEndsAtBoundary(content.slice(0, at))) return at;
  for (let index = at; index < content.length; index += 1) {
    if (content[index] === "\n" && content[index + 1] === "\n") return index;
    const sentenceEnd = oracleSentenceEndAt(content, index);
    if (sentenceEnd !== undefined) return sentenceEnd;
  }
  return content.length;
}

function oracleEndsAtBoundary(text: string): boolean {
  const normalized = text.replace(/\r\n/g, "\n").replace(/[ \t\f\v]+$/g, "");
  if (!normalized) return false;
  if (/[\r\n]$/.test(normalized)) return true;
  for (let index = 0; index < normalized.length; index += 1) {
    if (oracleSentenceEndAt(normalized, index) === normalized.length) return true;
  }
  return false;
}

function oracleSentenceEndAt(content: string, punctuationIndex: number): number | undefined {
  if (!/[.!?:]/.test(content[punctuationIndex] ?? "")) return undefined;
  const end = oracleSkipClosers(content, punctuationIndex + 1);
  if (content[end] === " " && content[end + 1] === "(") {
    const parentheticalEnd = content.indexOf(")", end + 2);
    if (parentheticalEnd > end + 2) {
      const afterParenthetical = oracleSkipClosers(content, parentheticalEnd + 1);
      if (afterParenthetical >= content.length || /\s/.test(content[afterParenthetical]!)) return afterParenthetical;
    }
  }
  if (end >= content.length || /\s/.test(content[end]!)) return end;
  return undefined;
}

function oracleSkipClosers(content: string, start: number): number {
  let cursor = start;
  while (/["')\]}”’]/.test(content[cursor] ?? "")) cursor += 1;
  return cursor;
}

// ---- Inputs ----

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pieces of text the placement rules look at, and plain words. */
const PIECES = ["a", "word", " ", "  ", ".", "!", "?", ":", "(", ")", " (", ". (", "\"", "'", "]", "}", "”", "’", "\n", "\n\n", "\r\n", "\r", "\r\r\n",
  "\t", "\f", "\v", " ", "```", "```ts\n", "\n```\n", "~~~\n", "````", "e.g.", "1. ", "- ", "| a | b |\n"];

function randomText(next: () => number, pieces: number): string {
  let text = "";
  for (let index = 0; index < pieces; index += 1) text += PIECES[Math.floor(next() * PIECES.length)];
  return text;
}

let eventId = 0;
function event(afterContentLength: number | undefined, sequence: number, kind: ChatAgentActivityEvent["kind"] = "command"): ChatAgentActivityEvent {
  eventId += 1;
  return { id: `event-${eventId}`, sequence, kind, label: "Run", createdAt: "2026-12-07T00:00:00.000Z", status: "completed", ...(afterContentLength === undefined ? {} : { afterContentLength }) };
}

function randomEvents(next: () => number, length: number, count: number): ChatAgentActivityEvent[] {
  return Array.from({ length: count }, (_, index) => {
    const roll = next();
    const at = roll < 0.05 ? undefined : roll < 0.1 ? length + 3 : roll < 0.15 ? -2 : Math.floor(next() * (length + 1));
    return event(at, 1 + Math.floor(next() * count), roll > 0.95 ? "status" : "command");
  });
}

const WORDS = ["the", "handler", "reads", "`src/main/chat.ts`", "and", "returns", "a", "window", "(see below)", "\"quoted\"", "value", "e.g.", "it’s"];

/** A reply as members write them: sentences, paragraphs, lists, code. */
function realisticReply(next: () => number, length: number): string {
  let text = "";
  while (text.length < length) {
    const roll = next();
    if (roll < 0.08) {
      text += "```ts\nconst value = read(file);\nif (value) { return value.trim(); }\n```\n\n";
    } else if (roll < 0.16) {
      for (let item = 0; item < 3; item += 1) text += `- ${WORDS[Math.floor(next() * WORDS.length)]} item ${item}: done.\n`;
      text += next() < 0.3 ? "\r\n" : "\n";
    } else {
      for (let sentence = 0; sentence < 3; sentence += 1) {
        const words = Array.from({ length: 4 + Math.floor(next() * 10) }, () => WORDS[Math.floor(next() * WORDS.length)]);
        text += `${words.join(" ")}${[".", "!", "?", ":", ".\"", ". (done)", ")."][Math.floor(next() * 7)]} `;
      }
      text = `${text.trimEnd()}\n\n`;
    }
  }
  return text.slice(0, length);
}

function assertSamePlacement(content: string, events: ChatAgentActivityEvent[], segment?: ChatTranscriptSegment): void {
  const expected = oracleSpans(content, events, segment);
  const actual = chatInlineTranscriptSpans(content, events, segment);
  assert.deepStrictEqual(actual, expected, JSON.stringify({ content, events: events.map((item) => item.afterContentLength) }));
  // A step that did not move keeps its own object (its row is not drawn again).
  const own = (result: typeof expected) => result.spans.map((span) => span.kind === "activity" && events.includes(span.event));
  assert.deepStrictEqual(own(actual), own(expected));
}

// ---- Tests ----

test("sentence and line ends are found as before on every prefix of random text, and as the Codex caller passes it", () => {
  const next = random(7);
  for (let round = 0; round < 1500; round += 1) {
    const text = randomText(next, 1 + Math.floor(next() * 30));
    // The Codex app-server text joins blocks by this on its raw text (appServerText.ts).
    assert.equal(chatTextEndsAtSentenceOrParagraphBoundary(text), oracleEndsAtBoundary(text), JSON.stringify(text));
    for (let length = 0; length <= text.length; length += 1) {
      const prefix = text.slice(0, length);
      assert.equal(chatTextEndsAtSentenceOrParagraphBoundary(prefix), oracleEndsAtBoundary(prefix), JSON.stringify(prefix));
    }
  }
});

test("steps in random text are placed where they were", () => {
  const next = random(11);
  for (let round = 0; round < 3000; round += 1) {
    const content = randomText(next, Math.floor(next() * 40));
    assertSamePlacement(content, randomEvents(next, content.length, Math.floor(next() * 8)));
  }
});

test("steps of a long realistic reply are placed where they were, in it and in its segments", () => {
  const next = random(3);
  for (const steps of [0, 1, 40, 500]) {
    const content = realisticReply(next, 43_000);
    const events = randomEvents(next, content.length, steps);
    assertSamePlacement(content, events);
    const view = chatProcessingTranscriptView(content, content.slice(Math.floor(content.length * 0.7)));
    for (const segment of [...view.leadingSegments, ...(view.finalSegment ? [view.finalSegment] : [])]) {
      assertSamePlacement(segment.content, events, segment);
    }
  }
});

test("a growing and corrected stream places its steps as before at every chunk", () => {
  const next = random(5);
  for (let stream = 0; stream < 12; stream += 1) {
    const reply = realisticReply(next, 3_000);
    const events: ChatAgentActivityEvent[] = [];
    let shown = "";
    let sequence = 0;
    while (shown.length < reply.length) {
      shown = reply.slice(0, shown.length + 1 + Math.floor(next() * 40));
      if (next() < 0.3) events.push(event(shown.length, (sequence += 1)));
      if (next() < 0.03) {
        // The member's text was corrected: earlier words replaced.
        const at = Math.floor(next() * shown.length);
        shown = `${shown.slice(0, at)}${randomText(next, 3)}${shown.slice(at + 2)}`;
      }
      assertSamePlacement(shown, events);
    }
  }
});

/** Texts on which placing steps once walked the same characters again and
 *  again: parentheticals sharing their first `)` before a long run of
 *  closers, steps all along long runs of blanks and closers, and a step in
 *  and after each of many code blocks. */
const WALKED_AGAIN: Record<string, (size: number) => { content: string; events: ChatAgentActivityEvent[] }> = {
  "shared closing run": (size) => {
    const content = `${"Done. (".repeat(size)}ok)${"]".repeat(size)}`;
    return { content, events: [event(Math.floor(content.length / 2), 1), event(content.length - 2, 2)] };
  },
  "steps along runs": (size) => ({
    content: `Start${" ".repeat(size)}${"]".repeat(size)} end.`,
    events: Array.from({ length: 2 * size }, (_, index) => event(5 + index, index + 1))
  }),
  "many code blocks": (size) => {
    // One step after the code's own `.` (moved past its block), one after the text.
    const block = "```\nx = 1.\n```\nText.\n\n";
    return {
      content: block.repeat(size),
      events: Array.from({ length: 2 * size }, (_, index) => event(block.length * (index >> 1) + (index % 2 ? 20 : 10), index + 1))
    };
  }
};

test("steps on texts once walked again and again are placed where they were", () => {
  for (const [name, size] of [["shared closing run", 400], ["steps along runs", 500], ["many code blocks", 500]] as const) {
    const { content, events } = WALKED_AGAIN[name]!(size);
    assertSamePlacement(content, events);
    for (let length = 0; length <= content.length; length += Math.ceil(content.length / 64)) {
      const prefix = content.slice(0, length);
      assert.equal(chatTextEndsAtSentenceOrParagraphBoundary(prefix), oracleEndsAtBoundary(prefix), `${name}: ${length}`);
    }
    assert.equal(chatTextEndsAtSentenceOrParagraphBoundary(content), oracleEndsAtBoundary(content), name);
  }
});

test("placing steps on those texts takes about twice as long for twice the text, not four times", () => {
  const place = ({ content, events }: ReturnType<typeof WALKED_AGAIN[string]>): number => {
    const start = performance.now();
    chatInlineTranscriptSpans(content, events);
    chatTextEndsAtSentenceOrParagraphBoundary(content);
    return performance.now() - start;
  };
  for (const [name, make] of Object.entries(WALKED_AGAIN)) {
    const once = make(4_000);
    const twice = make(8_000);
    // Taken in turns, so other work on the machine weighs on both alike; the
    // fastest of each is the work itself.
    let fastestOnce = Infinity;
    let fastestTwice = Infinity;
    for (let round = 0; round < 7; round += 1) {
      fastestOnce = Math.min(fastestOnce, place(once));
      fastestTwice = Math.min(fastestTwice, place(twice));
    }
    assert.ok(fastestTwice < 3 * fastestOnce, `${name}: ${fastestOnce.toFixed(2)} ms, then ${fastestTwice.toFixed(2)} ms for twice the text`);
  }
});

test("without steps the text is one part, and nothing for no text", () => {
  assert.deepStrictEqual(chatInlineTranscriptSpans("a\r\nb", []), { normalized: "a\nb", spans: [{ kind: "text", from: 0, to: 3 }] });
  assert.deepStrictEqual(chatInlineTranscriptSpans("", []), { normalized: "", spans: [] });
});

test("a turn of labelled steps: each text stays its own paragraph where it was written, on the computer's fold and the phone's", () => {
  const first = "Шаг 1: читаю a.txt";
  const second = "Шаг 2: читаю b.txt";
  const final = "Готово: в файлах one и two";
  // The member's texts join as paragraphs (a text written after a tool call), so a
  // step that stands after a label with no full stop is placed at that paragraph's end.
  const transcript = `${first}\n\n${second}\n\n${final}`;
  const events = [event(first.length, 1), event(first.length + 2 + second.length, 2)];
  const view = chatProcessingTranscriptView(transcript, final);
  const texts = view.leadingSegments.flatMap((segment) => chatInlineTranscriptSpans(segment.content, chatActivityEventsForSegment(events, segment))
    .spans.filter((span) => span.kind === "text").map((span) => segment.content.slice(span.from, span.to).trim()));
  assert.deepStrictEqual(texts, [first, second]);
  const phone = phoneWorkedOrder(view, events)!;
  assert.deepStrictEqual(phone.filter((piece) => "words" in piece).map((piece) => (piece as { words: string }).words), [first, second]);
  // Display-normalized final text (collapsed blank lines or stripped control block) still splits cleanly via rawFinalContent.
  const rawFinal = "Part 1\n\n\nPart 2\n\nParticipant requests: none";
  const normalized = chatProcessingTranscriptView(`Intro.\n\n${rawFinal}`, "Part 1\n\nPart 2", { rawFinalContent: rawFinal });
  assert.deepStrictEqual([normalized.renderFinalContent, normalized.leadingSegments.map((s) => s.content), normalized.finalSegment?.content], [true, ["Intro."], "Part 1\n\nPart 2"]);
});
