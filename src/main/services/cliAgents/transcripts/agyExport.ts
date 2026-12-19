import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionSnapshotItem, SessionSnapshotPart, SessionTransferBlock, SessionTransferBlockCode } from "../../../../shared/types";
import {
  CHAT_MODEL, ERROR_DETAILS, GENERATOR, GENERIC, GENERIC_RESULT, MEDIA, MEDIA_METADATA, PLANNER, PROMPT, PROMPT_SOURCE, STEP,
  STEP_METADATA, STEP_STATUS, STEP_TYPE, TEXT_OR_SCOPE, TOOL_CALL, USER_INPUT, WireMessage
} from "./agyProto";
import type { AgyStepRow } from "./agyStore";

/**
 * What agy's model holds of a conversation, from agy's own record
 * (step0-antigravity.md, "Сборка запроса из записи"; the same rules as
 * probes/antigravity/exportConversation.py, checked byte for byte against
 * the requests agy sent). agy keeps the exact model input only in its latest
 * generation (`gen_metadata`, `chat_model.message_prompts`, its output last):
 * that is read as it is, then the steps agy recorded after that generation.
 * A conversation no generation was recorded for yet (one an import made) is
 * read from its steps. Its system prompt and tools are not part of it.
 */

export class AgyRecordBlock extends Error {
  constructor(readonly block: SessionTransferBlock) {
    super(block.detail ?? block.code);
  }
}

export function blocked(code: SessionTransferBlockCode, detail: string): never {
  throw new AgyRecordBlock({ code, detail });
}

/** agy's own reasoning of one model response, its fields unchanged: the
 *  thought text (kept, sent only for Claude models), its signatures (Gemini's
 *  `thoughtSignature` on a call, Claude's on the text) and the provider's
 *  pass-back context. Only agy reads it back (agyImport.ts). */
export interface AgyReasoningNative {
  agyReasoning: 1;
  thinking?: string;
  rawThinking?: string;
  signature?: string;
  /** Base64 of the signature bytes. */
  thinkingSignature?: string;
  thinkingRedacted?: true;
  /** Base64 of each `google.protobuf.Any`, as agy keeps it. */
  passbackContext?: string[];
  calls?: AgyCallSignature[];
}

export interface AgyCallSignature {
  id: string;
  thoughtSignature?: string;
  /** Base64 of the signature bytes. */
  thinkingSignature?: string;
}

/** Where a model response keeps its reasoning: a step's planner response or a prompt of a generation. */
interface ReasoningFields {
  thinking: number;
  rawThinking: number;
  signature: number;
  thinkingSignature: number;
  thinkingRedacted: number;
  passbackContext: number;
  toolCalls: number;
}

const PLANNER_REASONING: ReasoningFields = {
  thinking: PLANNER.thinking, rawThinking: PLANNER.rawThinking, signature: PLANNER.signature, thinkingSignature: PLANNER.thinkingSignature,
  thinkingRedacted: PLANNER.thinkingRedacted, passbackContext: PLANNER.passbackContext, toolCalls: PLANNER.toolCalls
};

const PROMPT_REASONING: ReasoningFields = {
  thinking: PROMPT.thinking, rawThinking: PROMPT.rawThinking, signature: PROMPT.signature, thinkingSignature: PROMPT.thinkingSignature,
  thinkingRedacted: PROMPT.thinkingRedacted, passbackContext: PROMPT.passbackContext, toolCalls: PROMPT.toolCalls
};

export interface AgyStep {
  idx: number;
  type: number;
  status: number;
  step: WireMessage;
}

export interface AgyGeneration {
  /** The steps this generation made. */
  stepIndices: number[];
  /** The model input, then the model's output. */
  prompts: WireMessage[];
  model?: string;
}

/** The text agy wraps a compaction's summary in, as the first user message after it (step 0). */
const CONTEXT_SUMMARY_TAG = "<CONTEXT_SUMMARY>";

export function decodeSteps(rows: AgyStepRow[]): AgyStep[] {
  return rows.map((row) => {
    if (row.stepFormat !== 0) blocked("unreadable", "Antigravity keeps a step of this conversation in a format the switch does not read.");
    let step: WireMessage;
    try {
      step = WireMessage.decode(row.payload);
    } catch {
      return blocked("unreadable", "A step of Antigravity's record of the conversation could not be read.");
    }
    return { idx: row.idx, type: row.stepType, status: row.status, step };
  });
}

/** A generation record that keeps the model input, or none. */
export function generationWithInput(data: Buffer): AgyGeneration | undefined {
  let metadata: WireMessage;
  try {
    metadata = WireMessage.decode(data);
  } catch {
    return blocked("unreadable", "A generation in Antigravity's record of the conversation could not be read.");
  }
  const chatModel = metadata.message(GENERATOR.chatModel);
  const prompts = chatModel?.messages(CHAT_MODEL.messagePrompts) ?? [];
  if (prompts.length === 0) return undefined;
  const model = chatModel?.string(CHAT_MODEL.responseModel);
  return { stepIndices: metadata.ints(GENERATOR.stepIndices), prompts, ...(model ? { model } : {}) };
}

export async function snapshotItems(steps: AgyStep[], generation: AgyGeneration | undefined): Promise<SessionSnapshotItem[]> {
  const pictures = pictureSources(steps);
  const checkpoint = latestCheckpoint(steps);
  if (!generation) {
    if (checkpoint !== undefined) pendingCompaction();
    return stepItems(steps, pictures);
  }
  const boundary = generationBoundary(generation);
  if (checkpoint !== undefined && checkpoint >= boundary) pendingCompaction();
  const items = await promptItems(generation.prompts, pictures, checkpoint !== undefined);
  items.push(...await stepItems(steps.filter((step) => step.idx > boundary), pictures));
  return items;
}

function pendingCompaction(): never {
  return blocked("compaction-pending", "Antigravity compacted this conversation and writes what its model now holds only with its next turn.");
}

function latestCheckpoint(steps: AgyStep[]): number | undefined {
  let latest: number | undefined;
  for (const step of steps) if (step.type === STEP_TYPE.checkpoint) latest = step.idx;
  return latest;
}

/** The last step the generation's input or output covers. */
function generationBoundary(generation: AgyGeneration): number {
  const indices = [
    ...generation.stepIndices,
    ...generation.prompts.flatMap((prompt) => [prompt.int(PROMPT.stepIdx), ...prompt.ints(PROMPT.mergedStepIdxs)])
  ];
  const boundary = Math.max(-1, ...indices);
  if (boundary < 0) blocked("unreadable", "Antigravity's record of its latest request names none of the conversation's steps.");
  return boundary;
}

async function promptItems(prompts: WireMessage[], pictures: PictureSources, afterCompaction: boolean): Promise<SessionSnapshotItem[]> {
  const items: SessionSnapshotItem[] = [];
  let firstUser = true;
  for (const prompt of prompts) {
    if (prompt.has(PROMPT.images) || prompt.has(PROMPT.steps) || prompt.has(PROMPT.promptStruct)) {
      blocked("unsupported-item", "Antigravity's model holds a message in a form the switch does not know.");
    }
    const text = prompt.string(PROMPT.prompt);
    const media = prompt.messages(PROMPT.media);
    switch (prompt.uint(PROMPT.source)) {
      case PROMPT_SOURCE.user: {
        const summary = firstUser && afterCompaction && text.includes(CONTEXT_SUMMARY_TAG);
        firstUser = false;
        const parts = [...textPart(text), ...await pictureParts(media, pictures)];
        items.push(summary ? { type: "message", role: "user", parts, compactionSummary: true } : { type: "message", role: "user", parts });
        break;
      }
      case PROMPT_SOURCE.system:
        if (media.length > 0) blocked("unsupported-item", "Antigravity's model holds a response with an attachment.");
        items.push(...modelResponseItems(prompt, PROMPT_REASONING, text));
        break;
      case PROMPT_SOURCE.tool: {
        const callId = prompt.string(PROMPT.toolCallId);
        if (!callId) blocked("unreadable", "A tool result Antigravity's model holds names no call.");
        const content = [...textPart(text), ...await pictureParts(media, pictures, callId)];
        items.push(prompt.bool(PROMPT.toolResultIsError) ? { type: "tool_result", callId, isError: true, content } : { type: "tool_result", callId, content });
        break;
      }
      default:
        blocked("unsupported-item", "Antigravity's model holds a message from a source the switch does not know.");
    }
  }
  return items;
}

async function stepItems(steps: AgyStep[], pictures: PictureSources): Promise<SessionSnapshotItem[]> {
  const items: SessionSnapshotItem[] = [];
  for (const { type, status, step } of steps) {
    if (status !== STEP_STATUS.done && !(status === STEP_STATUS.error && type === STEP_TYPE.generic)) {
      blocked("unsupported-item", "Antigravity holds a step of this conversation that has not finished.");
    }
    switch (type) {
      case STEP_TYPE.userInput:
        items.push(await userInputItem(step.message(STEP.userInput), pictures));
        break;
      case STEP_TYPE.plannerResponse: {
        const planner = step.message(STEP.plannerResponse);
        if (!planner) return blocked("unreadable", "A response in Antigravity's record of the conversation has no content.");
        if (planner.has(PLANNER.media) || planner.has(PLANNER.steps)) blocked("unsupported-item", "Antigravity holds a response in a form the switch does not know.");
        items.push(...modelResponseItems(planner, PLANNER_REASONING, planner.string(PLANNER.modifiedResponse) || planner.string(PLANNER.response)));
        break;
      }
      case STEP_TYPE.generic:
        items.push(await toolResultStepItem(step, status, pictures));
        break;
      default:
        blocked("unsupported-item", `Antigravity holds a step of a kind the switch does not know (type ${type}).`);
    }
  }
  return items;
}

async function userInputItem(input: WireMessage | undefined, pictures: PictureSources): Promise<SessionSnapshotItem> {
  if (!input) return blocked("unreadable", "A message in Antigravity's record of the conversation has no content.");
  const items = input.messages(USER_INPUT.items);
  if (input.has(USER_INPUT.images) || items.some((item) => !item.has(TEXT_OR_SCOPE.text))) {
    blocked("unsupported-item", "Antigravity holds a message with a part the switch does not know.");
  }
  const text = input.string(USER_INPUT.userResponse) || items.map((item) => item.string(TEXT_OR_SCOPE.text)).join("");
  return { type: "message", role: "user", parts: [...textPart(text), ...await pictureParts(input.messages(USER_INPUT.media), pictures)] };
}

async function toolResultStepItem(step: WireMessage, status: number, pictures: PictureSources): Promise<SessionSnapshotItem> {
  const callId = step.message(STEP.metadata)?.message(STEP_METADATA.toolCall)?.string(TOOL_CALL.id);
  if (!callId) return blocked("unsupported-item", "Antigravity holds a tool step that answers no call.");
  const result = step.message(STEP.generic)?.message(GENERIC.result);
  const error = step.message(STEP.error);
  const text = result?.string(GENERIC_RESULT.result) || error?.string(ERROR_DETAILS.fullError) || error?.string(ERROR_DETAILS.shortError) || "";
  if (!text && (result?.has(GENERIC_RESULT.resultStruct) || result?.has(GENERIC_RESULT.resultValue))) {
    blocked("unsupported-item", "Antigravity holds a structured tool result the switch does not know how to read.");
  }
  const content = [...textPart(text), ...await pictureParts(result?.messages(GENERIC_RESULT.media) ?? [], pictures, callId)];
  return status === STEP_STATUS.error ? { type: "tool_result", callId, isError: true, content } : { type: "tool_result", callId, content };
}

/** A model response: its reasoning (when it has any), its text, its calls. */
function modelResponseItems(message: WireMessage, fields: ReasoningFields, text: string): SessionSnapshotItem[] {
  const calls = message.messages(fields.toolCalls);
  const items: SessionSnapshotItem[] = [];
  const native = reasoningNative(message, fields, calls);
  if (native) items.push({ type: "reasoning", provider: "gemini-cli", native });
  items.push(...textPart(text).map((part): SessionSnapshotItem => ({ type: "message", role: "assistant", parts: [part] })));
  for (const call of calls) {
    if (call.string(TOOL_CALL.invalidJson) || call.has(TOOL_CALL.functionCallParts)) {
      blocked("unsupported-item", "Antigravity holds a tool call in a form the switch does not know.");
    }
    const id = call.string(TOOL_CALL.id);
    if (!id) blocked("unreadable", "A tool call in Antigravity's record has no id.");
    items.push({ type: "tool_call", id, name: call.string(TOOL_CALL.name), arguments: call.string(TOOL_CALL.argumentsJson) });
  }
  return items;
}

function reasoningNative(message: WireMessage, fields: ReasoningFields, calls: WireMessage[]): AgyReasoningNative | undefined {
  const native: AgyReasoningNative = { agyReasoning: 1 };
  const thinking = message.string(fields.thinking);
  if (thinking) native.thinking = thinking;
  if (message.has(fields.rawThinking)) native.rawThinking = message.string(fields.rawThinking);
  const signature = message.string(fields.signature);
  if (signature) native.signature = signature;
  const thinkingSignature = message.bytes(fields.thinkingSignature);
  if (thinkingSignature?.length) native.thinkingSignature = thinkingSignature.toString("base64");
  if (message.bool(fields.thinkingRedacted)) native.thinkingRedacted = true;
  const passback = message.bytesList(fields.passbackContext);
  if (passback.length > 0) native.passbackContext = passback.map((bytes) => bytes.toString("base64"));
  const callSignatures = calls.flatMap((call): AgyCallSignature[] => {
    const thought = call.string(TOOL_CALL.thoughtSignature);
    const bytes = call.bytes(TOOL_CALL.thinkingSignature);
    if (!thought && !bytes?.length) return [];
    return [{ id: call.string(TOOL_CALL.id), ...(thought ? { thoughtSignature: thought } : {}), ...(bytes?.length ? { thinkingSignature: bytes.toString("base64") } : {}) }];
  });
  if (callSignatures.length > 0) native.calls = callSignatures;
  return Object.keys(native).length > 1 ? native : undefined;
}

function textPart(text: string): SessionSnapshotPart[] {
  return text ? [{ type: "text", text }] : [];
}

/** Where the bytes of a picture agy refers to are: a generation's prompt may
 *  keep only the picture's hash, its step keeps the bytes (step 0). */
interface PictureSources {
  bySha256: Map<string, Buffer>;
  byCall: Map<string, WireMessage[]>;
}

function pictureSources(steps: AgyStep[]): PictureSources {
  const sources: PictureSources = { bySha256: new Map(), byCall: new Map() };
  const remember = (media: WireMessage) => {
    const data = media.bytes(MEDIA.inlineData);
    const sha256 = media.message(MEDIA.intrinsicMetadata)?.string(MEDIA_METADATA.sha256);
    if (data?.length && sha256) sources.bySha256.set(sha256, data);
  };
  for (const { type, step } of steps) {
    if (type === STEP_TYPE.userInput) step.message(STEP.userInput)?.messages(USER_INPUT.media).forEach(remember);
    if (type !== STEP_TYPE.generic) continue;
    const media = step.message(STEP.generic)?.message(GENERIC.result)?.messages(GENERIC_RESULT.media) ?? [];
    media.forEach(remember);
    const callId = step.message(STEP.metadata)?.message(STEP_METADATA.toolCall)?.string(TOOL_CALL.id);
    if (callId && media.length > 0) sources.byCall.set(callId, media);
  }
  return sources;
}

async function pictureParts(media: WireMessage[], sources: PictureSources, callId?: string): Promise<SessionSnapshotPart[]> {
  const parts: SessionSnapshotPart[] = [];
  for (const [position, picture] of media.entries()) {
    const mimeType = picture.string(MEDIA.mimeType);
    if (!mimeType.startsWith("image/")) blocked("unsupported-item", "Antigravity's model holds an attachment that is not a picture.");
    const sha256 = picture.message(MEDIA.intrinsicMetadata)?.string(MEDIA_METADATA.sha256);
    const data = nonEmpty(picture.bytes(MEDIA.inlineData))
      ?? (sha256 ? sources.bySha256.get(sha256) : undefined)
      ?? nonEmpty(callId ? sources.byCall.get(callId)?.[position]?.bytes(MEDIA.inlineData) : undefined)
      ?? await pictureFile(picture);
    if (!data) blocked("unreadable", "A picture Antigravity's model holds could not be read.");
    parts.push({ type: "image", mimeType, dataBase64: data.toString("base64") });
  }
  return parts;
}

function nonEmpty(bytes: Buffer | undefined): Buffer | undefined {
  return bytes?.length ? bytes : undefined;
}

/** A picture agy keeps as a file (`brain/<id>/.user_uploaded/` in ACP). */
async function pictureFile(media: WireMessage): Promise<Buffer | undefined> {
  for (const location of [media.string(MEDIA.uri), media.string(MEDIA.sourceUri)]) {
    if (!location) continue;
    try {
      const file = location.startsWith("file:") ? fileURLToPath(location) : location;
      if (path.isAbsolute(file)) return await readFile(file);
    } catch {
      // Try the other location.
    }
  }
  return undefined;
}
