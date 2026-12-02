import { textWithAgentMessageBoundary } from "../codex/appServerText";
import { textFromAssistantMessageItem } from "../codex/execOutput";
import { emitLiveOutput } from "../runs/outputText";
import { asRecord, stringField } from "../runs/records";
import type { CliAgentOutputCallback } from "../types";


export function extractClaudeStreamEventTextDelta(event: unknown): string | undefined {
  const record = asRecord(event);
  if (!record) {
    return undefined;
  }
  if (stringField(record, "type") !== "stream_event") {
    return undefined;
  }
  const inner = asRecord(record.event);
  if (!inner) {
    return undefined;
  }
  if (stringField(inner, "type") !== "content_block_delta") {
    return undefined;
  }
  const delta = asRecord(inner.delta);
  if (!delta) {
    return undefined;
  }
  if (stringField(delta, "type") !== "text_delta") {
    return undefined;
  }
  return stringField(delta, "text");
}

export function extractClaudeWarmAssistantText(event: unknown): string | undefined {
  const record = asRecord(event);
  if (!record) {
    return undefined;
  }
  const type = stringField(record, "type");
  if (type !== "assistant") {
    return undefined;
  }
  const message = asRecord(record.message);
  if (message) {
    return textFromAssistantMessageItem(message);
  }
  return textFromAssistantMessageItem(record);
}

export function extractClaudeWarmResultText(event: unknown): string | undefined {
  const record = asRecord(event);
  if (!record) {
    return undefined;
  }
  return stringField(record, "result") ?? stringField(record, "content") ?? stringField(record, "message");
}

/**
 * The model's words Claude Code sends as narration: thinking blocks whose
 * signature the server tagged block kind `narration` (its summaries of the
 * prose between tool calls), listed by index in the assistant frame's
 * `narration_block_indexes` (Claude Code 2.1.333). The CLI's terminal shows
 * them as the model's words, not as its reasoning, so a reply shows them as
 * text. A listed block with no text, and every unlisted thinking block, is
 * reasoning as before.
 */
export function extractClaudeNarrationTexts(event: unknown): string[] {
  const record = asRecord(event);
  if (!record || stringField(record, "type") !== "assistant" || !Array.isArray(record.narration_block_indexes)) {
    return [];
  }
  const content = asRecord(record.message)?.content;
  if (!Array.isArray(content)) {
    return [];
  }
  const texts: string[] = [];
  for (const index of record.narration_block_indexes) {
    if (typeof index !== "number" || !Number.isInteger(index)) continue;
    const block = asRecord(content[index]);
    const text = block && stringField(block, "type") === "thinking" ? stringField(block, "thinking")?.trim() : undefined;
    if (text) texts.push(text);
  }
  return texts;
}

/** What a Claude reply has of its text so far: what streamed, and the
 *  model's messages, whose last block is its final text. */
export interface ClaudeStreamedWords {
  streamedText: string;
  nextTextBlockStartsBlock: boolean;
  messages: string[];
}

/** The frame's narration (extractClaudeNarrationTexts) joins the reply's
 *  text as a block of its own, where the CLI shows it: streamed live (its
 *  thinking deltas are not text, so nothing of it streamed before) and kept
 *  among the messages a segment's final text is taken from. */
export function applyClaudeNarration(words: ClaudeStreamedWords, event: unknown, onOutput: CliAgentOutputCallback | undefined): void {
  for (const text of extractClaudeNarrationTexts(event)) {
    words.streamedText = textWithAgentMessageBoundary(words.streamedText, text) + text;
    words.nextTextBlockStartsBlock = false;
    emitLiveOutput(onOutput, "text", text, words.streamedText);
    words.messages.push(text);
  }
}
