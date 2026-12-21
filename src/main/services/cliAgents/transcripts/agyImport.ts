import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { SessionSnapshotItem, SessionSnapshotPart, SessionSnapshotReasoning } from "../../../../shared/types";
import type { AgyCallSignature, AgyReasoningNative } from "./agyExport";
import {
  ERROR_DETAILS, GENERIC, GENERIC_RESULT, MAP_ENTRY, MEDIA, MEDIA_METADATA, PLANNER, STEP, STEP_INFO, STEP_METADATA, STEP_SOURCE,
  STEP_STATUS, STEP_TYPE, TEXT_OR_SCOPE, TOOL_CALL, TRAJECTORY_METADATA, USER_INPUT, WORKSPACE, WireWriter, timestamp
} from "./agyProto";
import type { NewConversationRows } from "./agyStore";

/**
 * A snapshot as the steps of a new agy conversation, by the rules
 * probes/antigravity/buildImportedConversation.py proved (agy took the
 * result over `--conversation` and ACP `session/load`, step 0): a user
 * message is a USER_INPUT (text, pictures inline), a model response (its own
 * reasoning, text, calls with their ids and names) is one PLANNER_RESPONSE,
 * each result is a GENERIC step for its call (an error: status ERROR and the
 * text as the error). agy drops a call whose parallel results come in
 * reverse order, so each run of results is written in the order of its
 * calls; they stay linked by id, so nothing is lost.
 */

type ToolCallItem = Extract<SessionSnapshotItem, { type: "tool_call" }>;
type ToolResultItem = Extract<SessionSnapshotItem, { type: "tool_result" }>;

interface ResponseDraft {
  reasoning?: AgyReasoningNative;
  text?: string;
  calls: ToolCallItem[];
}

type StepDraft =
  | { kind: "user"; parts: SessionSnapshotPart[] }
  | { kind: "response"; response: ResponseDraft }
  | { kind: "result"; call: ToolCallItem; result: ToolResultItem };

export interface ImportIdentity {
  conversationId: string;
  trajectoryId: string;
  executionId: string;
  createdAt: Date;
}

export function newImportIdentity(): ImportIdentity {
  return { conversationId: randomUUID(), trajectoryId: randomUUID(), executionId: randomUUID(), createdAt: new Date() };
}

export function conversationRows(items: SessionSnapshotItem[], identity: ImportIdentity, folders: string[]): NewConversationRows {
  return {
    conversationId: identity.conversationId,
    trajectoryId: identity.trajectoryId,
    trajectoryMetadata: trajectoryMetadata(identity, folders),
    steps: stepDrafts(items).map((draft, index) => encodeStep(draft, index, identity))
  };
}

/** The steps the items make, in order. Refuses what agy would not send as
 *  it is given: a call whose results do not follow its response before
 *  anything else, a result of no call, another provider's reasoning. */
export function stepDrafts(items: SessionSnapshotItem[]): StepDraft[] {
  const drafts: StepDraft[] = [];
  const calls = new Map<string, { call: ToolCallItem; order: number; response: ResponseDraft }>();
  const answered = new Set<string>();
  let response: ResponseDraft | undefined;
  let lastWithCalls: ResponseDraft | undefined;
  let results: ToolResultItem[] = [];
  const openResponse = (): ResponseDraft => {
    const draft: ResponseDraft = { calls: [] };
    drafts.push({ kind: "response", response: draft });
    response = draft;
    return draft;
  };
  const writeResults = (): void => {
    const run = results.map((result) => {
      const known = calls.get(result.callId);
      if (!known) throw new Error("A tool result in the session answers no call before it.");
      if (answered.has(result.callId)) throw new Error("A tool call in the session has more than one result.");
      if (known.response !== lastWithCalls) throw new Error("Antigravity takes a tool result only right after the response that called it.");
      answered.add(result.callId);
      return { ...known, result };
    });
    run.sort((a, b) => a.order - b.order);
    for (const entry of run) drafts.push({ kind: "result", call: entry.call, result: entry.result });
    results = [];
  };
  const requireAnswered = (): void => {
    if (answered.size !== calls.size) throw new Error("A tool call in the session has no result right after it: Antigravity's model would get a call it cannot answer.");
  };
  for (const item of items) {
    if (item.type === "tool_result") {
      response = undefined;
      results.push(item);
      continue;
    }
    writeResults();
    if (item.type !== "tool_call") requireAnswered();
    switch (item.type) {
      case "message": {
        if (item.role === "user") {
          response = undefined;
          drafts.push({ kind: "user", parts: item.parts });
          break;
        }
        const draft = response && response.text === undefined && response.calls.length === 0 ? response : openResponse();
        draft.text = joinedText(item.parts, "an assistant message");
        break;
      }
      case "reasoning": {
        const native = ownReasoning(item);
        const draft = response && !response.reasoning && response.text === undefined && response.calls.length === 0 ? response : openResponse();
        draft.reasoning = native;
        break;
      }
      case "tool_call": {
        if (calls.has(item.id)) throw new Error("Two tool calls in the session have the same id.");
        const draft = response ?? openResponse();
        draft.calls.push(item);
        calls.set(item.id, { call: item, order: calls.size, response: draft });
        lastWithCalls = draft;
        break;
      }
    }
  }
  writeResults();
  requireAnswered();
  return drafts;
}

function ownReasoning(item: SessionSnapshotReasoning): AgyReasoningNative {
  if (item.provider !== "gemini-cli") throw new Error("Antigravity cannot take reasoning another provider wrote.");
  const native = item.native as AgyReasoningNative | null;
  if (typeof native !== "object" || native === null || native.agyReasoning !== 1) throw new Error("Antigravity's own reasoning is not in the form agy keeps it.");
  return native;
}

function joinedText(parts: SessionSnapshotPart[], what: string): string {
  return parts.map((part) => {
    if (part.type !== "text") throw new Error(`Antigravity keeps no picture in ${what}.`);
    return part.text;
  }).join("");
}

function encodeStep(draft: StepDraft, index: number, identity: ImportIdentity): NewConversationRows["steps"][number] {
  switch (draft.kind) {
    case "user": {
      const metadata = stepMetadata(identity, index, STEP_SOURCE.userExplicit).finish();
      const payload = new WireWriter().uint(STEP.type, STEP_TYPE.userInput).uint(STEP.status, STEP_STATUS.done).message(STEP.metadata, metadata)
        .message(STEP.userInput, userInput(draft.parts)).finish();
      return { type: STEP_TYPE.userInput, status: STEP_STATUS.done, metadata, payload };
    }
    case "response": {
      const metadata = stepMetadata(identity, index, STEP_SOURCE.model).finish();
      const payload = new WireWriter().uint(STEP.type, STEP_TYPE.plannerResponse).uint(STEP.status, STEP_STATUS.done).message(STEP.metadata, metadata)
        .message(STEP.plannerResponse, plannerResponse(draft.response)).finish();
      return { type: STEP_TYPE.plannerResponse, status: STEP_STATUS.done, metadata, payload };
    }
    case "result":
      return resultStep(draft.call, draft.result, index, identity);
  }
}

function stepMetadata(identity: ImportIdentity, index: number, source: number, call?: ToolCallItem): WireWriter {
  const metadata = new WireWriter()
    .message(STEP_METADATA.createdAt, timestamp(new Date(identity.createdAt.getTime() + index)))
    .uint(STEP_METADATA.source, source);
  if (call) metadata.message(STEP_METADATA.toolCall, toolCall(call));
  return metadata
    .string(STEP_METADATA.executionId, identity.executionId)
    .message(STEP_METADATA.sourceTrajectoryStepInfo, new WireWriter()
      .string(STEP_INFO.trajectoryId, identity.trajectoryId)
      .uint(STEP_INFO.stepIndex, index)
      .string(STEP_INFO.cascadeId, identity.conversationId))
    .string(STEP_METADATA.modelApiContentId, randomUUID().replace(/-/g, ""));
}

function userInput(parts: SessionSnapshotPart[]): WireWriter {
  const text = parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  const input = new WireWriter().string(USER_INPUT.userResponse, text);
  if (text) input.message(USER_INPUT.items, new WireWriter().string(TEXT_OR_SCOPE.text, text));
  let pictures = 0;
  for (const part of parts) {
    if (part.type === "image") input.message(USER_INPUT.media, picture(part, ++pictures));
  }
  return input;
}

function picture(part: Extract<SessionSnapshotPart, { type: "image" }>, number: number): WireWriter {
  const data = Buffer.from(part.dataBase64, "base64");
  const extension = part.mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin";
  return new WireWriter()
    .string(MEDIA.mimeType, part.mimeType)
    .bytes(MEDIA.inlineData, data)
    .string(MEDIA.displayName, `image-${number}.${extension}`)
    .message(MEDIA.intrinsicMetadata, new WireWriter()
      .string(MEDIA_METADATA.sha256, createHash("sha256").update(data).digest("hex"))
      .uint(MEDIA_METADATA.sizeBytes, data.length));
}

function plannerResponse(draft: ResponseDraft): WireWriter {
  const reasoning = draft.reasoning;
  const planner = new WireWriter()
    .string(PLANNER.response, draft.text)
    .string(PLANNER.modifiedResponse, draft.text)
    .string(PLANNER.thinking, reasoning?.thinking)
    .string(PLANNER.signature, reasoning?.signature)
    .bool(PLANNER.thinkingRedacted, reasoning?.thinkingRedacted)
    .bytes(PLANNER.thinkingSignature, base64(reasoning?.thinkingSignature));
  if (reasoning?.rawThinking !== undefined) planner.presentString(PLANNER.rawThinking, reasoning.rawThinking);
  for (const context of reasoning?.passbackContext ?? []) planner.message(PLANNER.passbackContext, Buffer.from(context, "base64"));
  const signatures = new Map((reasoning?.calls ?? []).map((call) => [call.id, call]));
  for (const call of draft.calls) {
    planner.message(PLANNER.toolCalls, toolCall(call, signatures.get(call.id)));
    signatures.delete(call.id);
  }
  if (signatures.size > 0) throw new Error("Antigravity's own reasoning signs a tool call its response no longer has.");
  return planner;
}

function toolCall(call: ToolCallItem, signature?: AgyCallSignature): WireWriter {
  return new WireWriter()
    .string(TOOL_CALL.id, call.id)
    .string(TOOL_CALL.name, call.name)
    .string(TOOL_CALL.argumentsJson, call.arguments)
    .string(TOOL_CALL.thoughtSignature, signature?.thoughtSignature)
    .bytes(TOOL_CALL.thinkingSignature, base64(signature?.thinkingSignature));
}

function base64(value: string | undefined): Buffer | undefined {
  return value ? Buffer.from(value, "base64") : undefined;
}

/** A call's arguments as agy keeps them beside its result: each value as a
 *  string, other JSON as its text (buildImportedConversation.py). */
function callArguments(call: ToolCallItem): Array<[string, string]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.arguments);
  } catch {
    throw new Error("Antigravity takes a tool call's arguments only as JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Antigravity takes a tool call's arguments only as a JSON object.");
  return Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]);
}

function resultStep(call: ToolCallItem, result: ToolResultItem, index: number, identity: ImportIdentity): NewConversationRows["steps"][number] {
  const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  const generic = new WireWriter();
  for (const [key, value] of callArguments(call)) generic.message(GENERIC.args, new WireWriter().string(MAP_ENTRY.key, key).string(MAP_ENTRY.value, value));
  const outcome = new WireWriter();
  if (!result.isError) outcome.string(GENERIC_RESULT.result, text);
  let pictures = 0;
  for (const part of result.content) {
    if (part.type === "image") outcome.message(GENERIC_RESULT.media, picture(part, ++pictures));
  }
  generic.message(GENERIC.result, outcome);
  const status = result.isError ? STEP_STATUS.error : STEP_STATUS.done;
  const metadata = stepMetadata(identity, index, STEP_SOURCE.model, call).finish();
  const error = result.isError ? new WireWriter().string(ERROR_DETAILS.shortError, text).string(ERROR_DETAILS.fullError, text).finish() : undefined;
  const payload = new WireWriter().uint(STEP.type, STEP_TYPE.generic).uint(STEP.status, status).message(STEP.metadata, metadata);
  if (error) payload.message(STEP.error, error);
  payload.message(STEP.generic, generic);
  return { type: STEP_TYPE.generic, status, metadata, ...(error ? { error } : {}), payload: payload.finish() };
}

/** The new trajectory's own metadata: when it was made and the member's
 *  folders as its workspace (agy's `file://` URIs). */
function trajectoryMetadata(identity: ImportIdentity, folders: string[]): Buffer {
  const metadata = new WireWriter();
  const [first] = folders;
  if (first) metadata.message(TRAJECTORY_METADATA.workspaces, new WireWriter().string(WORKSPACE.folderUri, pathToFileURL(first).href));
  metadata.message(TRAJECTORY_METADATA.createdAt, timestamp(identity.createdAt));
  for (const folder of folders) metadata.string(TRAJECTORY_METADATA.workspaceUris, pathToFileURL(folder).href);
  return metadata.finish();
}
