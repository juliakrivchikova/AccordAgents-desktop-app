import { finalTextFromMessageItems, textWithAgentMessageBoundary, trailingTextBlock } from "../codex/appServerText";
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
 * text. A listed block with no text, every unlisted thinking block, and a
 * subagent's frame (its words are not the member's) are left as before.
 */
export function extractClaudeNarrationTexts(event: unknown): string[] {
  const record = asRecord(event);
  if (!record || stringField(record, "type") !== "assistant" || !Array.isArray(record.narration_block_indexes)) {
    return [];
  }
  if (record.parent_tool_use_id !== undefined && record.parent_tool_use_id !== null) {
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
  /** Its last words were narration (no text came after them): the CLI shows
   *  them as a block of their own, so they are the reply's final text. */
  lastNarration?: string;
  /** The next text block starts a paragraph of its own after narration. */
  paragraphBeforeNextText?: boolean;
}

/** A tool call was made: the words the model writes after it are a paragraph
 *  of their own, whatever the words before it end with (a step label such as
 *  "Step 1: reading a.txt" has no full stop). Only a block that follows
 *  another with no step between may continue its sentence. */
export function markClaudeTextAfterToolCall(words: ClaudeStreamedWords): void {
  words.paragraphBeforeNextText = true;
}

/** A text delta of the reply's stream, after its block's boundary. */
export function appendClaudeTextDelta(words: ClaudeStreamedWords, delta: string, onOutput: CliAgentOutputCallback | undefined): void {
  if (words.paragraphBeforeNextText && words.streamedText.trim()) {
    words.streamedText = `${words.streamedText.trimEnd()}\n\n`;
  } else if (words.nextTextBlockStartsBlock) {
    words.streamedText = textWithAgentMessageBoundary(words.streamedText, delta);
  }
  words.paragraphBeforeNextText = false;
  words.nextTextBlockStartsBlock = false;
  words.streamedText += delta;
  emitLiveOutput(onOutput, "text", delta, words.streamedText);
}

/** The frame's narration (extractClaudeNarrationTexts) joins the reply's
 *  text as a block of its own, where the CLI shows it: streamed live (its
 *  thinking deltas are not text, so nothing of it streamed before) and kept
 *  among the messages. */
export function applyClaudeNarration(words: ClaudeStreamedWords, event: unknown, onOutput: CliAgentOutputCallback | undefined): void {
  for (const text of extractClaudeNarrationTexts(event)) {
    words.streamedText = words.streamedText.trim() ? `${words.streamedText.trimEnd()}\n\n${text}` : text;
    words.nextTextBlockStartsBlock = false;
    words.paragraphBeforeNextText = true;
    emitLiveOutput(onOutput, "text", text, words.streamedText);
    words.messages.push(text);
    words.lastNarration = text;
  }
}

/** A text message of the model: its last words are text again. */
export function noteClaudeAssistantText(words: ClaudeStreamedWords, text: string): void {
  words.messages.push(text);
  words.lastNarration = undefined;
}

/** The final text of a reply: the CLI's result text, unless that is empty
 *  because its last words were narration; else its last narration, or its
 *  messages, or the end of what streamed. */
export function claudeFinalText(words: ClaudeStreamedWords, resultText: string | undefined): string {
  if (resultText !== undefined && (resultText.trim() || !words.lastNarration)) {
    return resultText;
  }
  if (words.lastNarration) {
    return words.lastNarration;
  }
  return words.messages.length > 0 ? finalTextFromMessageItems(words.messages) : trailingTextBlock(words.streamedText);
}
