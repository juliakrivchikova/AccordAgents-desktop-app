import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionSnapshotItem, SessionSnapshotPart } from "../../../../shared/types";
import {
  CHAT_MODEL, ERROR_DETAILS, ERROR_MESSAGE, GENERATOR, GENERIC, GENERIC_RESULT, MEDIA, MEDIA_METADATA, PLANNER, PROMPT, PROMPT_SOURCE, STEP,
  STEP_METADATA, STEP_STATUS, STEP_TYPE, SYSTEM_MESSAGE, TEXT_OR_SCOPE, TOOL_CALL, USER_INPUT, WireMessage
} from "./agyProto";
import type { AgyStepRow } from "./agyStore";
import { blocked } from "./types";
import type { UncarriedParts } from "./uncarried";

/**
 * What agy's model holds of a conversation, from agy's own record
 * (step0-antigravity.md, "Сборка запроса из записи"; the same rules as
 * probes/antigravity/exportConversation.py, checked byte for byte against
 * the requests agy sent). agy keeps the exact model input only in its latest
 * generation (`gen_metadata`, `chat_model.message_prompts`, its output last):
 * that is read as it is, then the steps agy recorded after that generation.
 * A conversation no generation was recorded for yet (one an import made) is
 * read from its steps. Its system prompt and tools are not part of it. What
 * agy keeps in a form not known here, a step that did not finish and an
 * attachment that is no picture go as `uncarried` says (uncarried.ts).
 */

type ToolResultItem = Extract<SessionSnapshotItem, { type: "tool_result" }>;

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

export async function snapshotItems(steps: AgyStep[], generation: AgyGeneration | undefined, uncarried: UncarriedParts): Promise<SessionSnapshotItem[]> {
  const reader: AgyReader = { pictures: pictureSources(steps), uncarried };
  const checkpoint = latestCheckpoint(steps);
  if (!generation) {
    if (checkpoint !== undefined) pendingCompaction();
    return uncarried.settled(await stepItems(steps, reader));
  }
  const boundary = generationBoundary(generation);
  if (checkpoint !== undefined && checkpoint >= boundary) pendingCompaction();
  const items = await promptItems(generation.prompts, reader, checkpoint !== undefined);
  items.push(...await stepItems(steps.filter((step) => step.idx > boundary), reader));
  return uncarried.settled(items, await recordedResults(items, steps, reader));
}

interface AgyReader {
  pictures: PictureSources;
  uncarried: UncarriedParts;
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

/** The results of calls the latest request's output made and nothing answers
 *  yet: agy counts their steps to that request, and gives them to its model
 *  with the next one. */
async function recordedResults(items: SessionSnapshotItem[], steps: AgyStep[], reader: AgyReader): Promise<Map<string, ToolResultItem>> {
  const unanswered = new Set(items.flatMap((item) => (item.type === "tool_call" ? [item.id] : [])));
  for (const item of items) if (item.type === "tool_result") unanswered.delete(item.callId);
  const results = new Map<string, ToolResultItem>();
  for (const step of steps) {
    const callId = answeredCallId(step);
    if (callId && unanswered.delete(callId)) results.set(callId, await toolResultStepItem(step, callId, reader));
  }
  return results;
}

async function promptItems(prompts: WireMessage[], reader: AgyReader, afterCompaction: boolean): Promise<SessionSnapshotItem[]> {
  const { uncarried } = reader;
  const items: SessionSnapshotItem[] = [];
  let firstUser = true;
  for (const [index, prompt] of prompts.entries()) {
    // The output of a request that failed: a message of nothing.
    if (prompt.fields.length === 0) continue;
    const id = `prompt:${index}`;
    const text = prompt.string(PROMPT.prompt);
    const media = prompt.messages(PROMPT.media);
    const others = [
      ...(prompt.has(PROMPT.images) ? uncarried.attachment(`${id}:images`, "An attachment (images)") : []),
      ...(prompt.has(PROMPT.steps) ? uncarried.unknownPart("prompt", "steps", `${id}:steps`, undefined) : []),
      ...(prompt.has(PROMPT.promptStruct) ? uncarried.unknownPart("prompt", "struct", `${id}:struct`, undefined) : [])
    ];
    const source = prompt.uint(PROMPT.source);
    if (source === PROMPT_SOURCE.user) {
      const summary = firstUser && afterCompaction && text.includes(CONTEXT_SUMMARY_TAG);
      firstUser = false;
      const parts = [...textPart(text), ...await pictureParts(media, reader, id), ...others];
      if (parts.length > 0) items.push(summary ? { type: "message", role: "user", parts, compactionSummary: true } : { type: "message", role: "user", parts });
      continue;
    }
    if (source === PROMPT_SOURCE.system) {
      items.push(...modelResponseItems(prompt, PROMPT_REASONING, text, id, uncarried));
      items.push(...uncarried.message([...await strayPictureParts(media, reader, id), ...others]));
      continue;
    }
    const callId = prompt.string(PROMPT.toolCallId);
    if (source === PROMPT_SOURCE.tool && callId) {
      const content = [...textPart(text), ...await pictureParts(media, reader, id, callId), ...others];
      items.push(prompt.bool(PROMPT.toolResultIsError) ? { type: "tool_result", callId, isError: true, content } : { type: "tool_result", callId, content });
      continue;
    }
    items.push(...(source === PROMPT_SOURCE.tool ? uncarried.note(id, "A tool result that names no call", text) : uncarried.unknownItem("source", source, id, text)));
    items.push(...uncarried.message([...await strayPictureParts(media, reader, id), ...others]));
  }
  return items;
}

async function stepItems(steps: AgyStep[], reader: AgyReader): Promise<SessionSnapshotItem[]> {
  const items: SessionSnapshotItem[] = [];
  for (const step of steps) items.push(...await stepItem(step, reader));
  return items;
}

async function stepItem(recorded: AgyStep, reader: AgyReader): Promise<SessionSnapshotItem[]> {
  const { type, status, step } = recorded;
  const { uncarried } = reader;
  const id = `step:${recorded.idx}`;
  const callId = answeredCallId(recorded);
  if (callId) return [await toolResultStepItem(recorded, callId, reader)];
  const finished = status === STEP_STATUS.done;
  switch (type) {
    case STEP_TYPE.userInput: {
      const input = step.message(STEP.userInput);
      if (!input) return blocked("unreadable", "A message in Antigravity's record of the conversation has no content.");
      return finished ? await userInputItems(input, id, reader) : uncarried.note(id, "A message Antigravity did not finish taking in", userInputText(input));
    }
    case STEP_TYPE.plannerResponse: {
      const planner = step.message(STEP.plannerResponse);
      const text = planner?.string(PLANNER.modifiedResponse) || planner?.string(PLANNER.response) || "";
      if (!finished) return uncarried.note(id, "A reply Antigravity did not finish", text);
      if (!planner) return blocked("unreadable", "A response in Antigravity's record of the conversation has no content.");
      return [
        ...modelResponseItems(planner, PLANNER_REASONING, text, id, uncarried),
        ...uncarried.message([
          ...await strayPictureParts(planner.messages(PLANNER.media), reader, id),
          ...(planner.has(PLANNER.steps) ? uncarried.unknownPart("response", "steps", `${id}:steps`, undefined) : [])
        ])
      ];
    }
    case STEP_TYPE.systemMessage:
      return uncarried.note(id, "A message Antigravity gave its model itself", step.message(STEP.systemMessage)?.string(SYSTEM_MESSAGE.message));
    case STEP_TYPE.errorMessage:
      return uncarried.note(id, "Antigravity stopped here on an error", errorText(step.message(STEP.errorMessage)?.message(ERROR_MESSAGE.details)));
    case STEP_TYPE.generic:
      return uncarried.note(id, "A tool result that names no call", genericText(step));
    default:
      return uncarried.unknownItem("step", type, id, errorText(step.message(STEP.error)));
  }
}

function userInputText(input: WireMessage): string {
  return input.string(USER_INPUT.userResponse) || input.messages(USER_INPUT.items).map((item) => item.string(TEXT_OR_SCOPE.text)).join("");
}

async function userInputItems(input: WireMessage, id: string, reader: AgyReader): Promise<SessionSnapshotItem[]> {
  const { uncarried } = reader;
  const parts = [...textPart(userInputText(input)), ...await pictureParts(input.messages(USER_INPUT.media), reader, id)];
  if (input.has(USER_INPUT.images)) parts.push(...uncarried.attachment(`${id}:images`, "An attachment (images)"));
  // A file, a symbol or another scope the User named in the message, not its words.
  if (input.messages(USER_INPUT.items).some((item) => !item.has(TEXT_OR_SCOPE.text))) parts.push(...uncarried.unknownPart("message", "scope", `${id}:scope`, undefined));
  return parts.length > 0 ? [{ type: "message", role: "user", parts }] : [];
}

/** The call a tool's step answers (any kind of tool step names its own; a reply's calls are its content). */
function answeredCallId({ type, step }: AgyStep): string | undefined {
  if (type === STEP_TYPE.plannerResponse || type === STEP_TYPE.userInput) return undefined;
  return step.message(STEP.metadata)?.message(STEP_METADATA.toolCall)?.string(TOOL_CALL.id) || undefined;
}

function errorText(error: WireMessage | undefined): string {
  return error?.string(ERROR_DETAILS.fullError) || error?.string(ERROR_DETAILS.shortError) || "";
}

function genericText(step: WireMessage): string {
  return step.message(STEP.generic)?.message(GENERIC.result)?.string(GENERIC_RESULT.result) || errorText(step.message(STEP.error));
}

/** A finished tool step's result as agy's model gets it; one of a tool agy
 *  keeps in a form of its own, or of a call that did not finish, says so. */
async function toolResultStepItem({ idx, type, status, step }: AgyStep, callId: string, reader: AgyReader): Promise<ToolResultItem> {
  const { uncarried } = reader;
  const id = `step:${idx}`;
  const result = step.message(STEP.generic)?.message(GENERIC.result);
  const text = genericText(step);
  const known = type === STEP_TYPE.generic && (status === STEP_STATUS.done || status === STEP_STATUS.error);
  const structured = !text && (result?.has(GENERIC_RESULT.resultStruct) || result?.has(GENERIC_RESULT.resultValue));
  const content = known && !structured ? textPart(text) : uncarried.part("note", id, unreadResultWhat(status), text);
  content.push(...await pictureParts(result?.messages(GENERIC_RESULT.media) ?? [], reader, id, callId));
  return status === STEP_STATUS.error ? { type: "tool_result", callId, isError: true, content } : { type: "tool_result", callId, content };
}

function unreadResultWhat(status: number): string {
  if (status === STEP_STATUS.done) return "This call finished; its result is in a form only Antigravity reads";
  return status === STEP_STATUS.error ? "This call failed" : status === STEP_STATUS.cancelled ? "This call was cancelled before it finished" : "This call did not finish";
}

/** A model response: its reasoning (when it has any), its text, its calls. */
function modelResponseItems(message: WireMessage, fields: ReasoningFields, text: string, id: string, uncarried: UncarriedParts): SessionSnapshotItem[] {
  const calls = message.messages(fields.toolCalls);
  const items: SessionSnapshotItem[] = [];
  const native = reasoningNative(message, fields, calls);
  if (native) items.push({ type: "reasoning", provider: "gemini-cli", native });
  items.push(...textPart(text).map((part): SessionSnapshotItem => ({ type: "message", role: "assistant", parts: [part] })));
  for (const [index, call] of calls.entries()) {
    const callId = call.string(TOOL_CALL.id);
    if (!callId) blocked("unreadable", "A tool call in Antigravity's record has no id.");
    // Arguments that are no JSON are kept apart: the words the model wrote.
    items.push({ type: "tool_call", id: callId, name: call.string(TOOL_CALL.name), arguments: call.string(TOOL_CALL.invalidJson) || call.string(TOOL_CALL.argumentsJson) });
    if (call.has(TOOL_CALL.functionCallParts)) items.push(...uncarried.unknownItem("call", "parts", `${id}:call:${index}`, undefined));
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

async function pictureParts(media: WireMessage[], { pictures: sources, uncarried }: AgyReader, id: string, callId?: string): Promise<SessionSnapshotPart[]> {
  const parts: SessionSnapshotPart[] = [];
  for (const [position, picture] of media.entries()) {
    const mimeType = picture.string(MEDIA.mimeType);
    const notMoved = (): SessionSnapshotPart[] => uncarried.attachment(`${id}:media:${position}`, `An attachment (${mimeType || "of an unnamed type"})`, picture.string(MEDIA.displayName));
    if (!mimeType.startsWith("image/")) {
      parts.push(...notMoved());
      continue;
    }
    const sha256 = picture.message(MEDIA.intrinsicMetadata)?.string(MEDIA_METADATA.sha256);
    const data = nonEmpty(picture.bytes(MEDIA.inlineData))
      ?? (sha256 ? sources.bySha256.get(sha256) : undefined)
      ?? nonEmpty(callId ? sources.byCall.get(callId)?.[position]?.bytes(MEDIA.inlineData) : undefined)
      ?? await pictureFile(picture);
    parts.push(...(data ? [{ type: "image" as const, mimeType, dataBase64: data.toString("base64") }] : notMoved()));
  }
  return parts;
}

/** Pictures that stand in no message of the User's (in a reply of the model's):
 *  only a user message takes one in every CLI, so each says whose it is not. */
async function strayPictureParts(media: WireMessage[], reader: AgyReader, id: string): Promise<SessionSnapshotPart[]> {
  const parts = await pictureParts(media, reader, id);
  return parts.flatMap((part, index) => {
    if (part.type !== "image") return [part];
    const said = reader.uncarried.part("note", `${id}:stray:${index}`, "A picture Antigravity's record holds here, not sent by the user");
    return said.length > 0 ? [...said, part] : [];
  });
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
