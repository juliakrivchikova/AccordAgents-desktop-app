import type {
  SessionInsertsMode,
  SessionInsertsSummary,
  SessionSnapshotItem,
  SessionSnapshotPart,
  SessionSnapshotReasoning,
  SessionTransferBlock,
  SessionUnknownKind
} from "../../../../shared/types";
import { asRecord } from "../runs/records";
import { CODEX_AGENT_MESSAGE_RECORD, CODEX_VOICE_RECORD, type CodexHistoryEntry, type JsonRecord } from "./codexRollout";
import { codexHoldsResultCut, type CodexTruncationPolicy } from "./codexTruncation";
import { codexInsertOf, isCodexInsert } from "./codexInserts";
import { blocked, exportBlock } from "./types";
import { recordWords, UncarriedParts } from "./uncarried";

/**
 * Codex's Responses items and the neutral snapshot, both ways
 * (docs/design/provider-switch/step0-codex.md; probes/codex/export-rollout.mjs
 * and fixture-items.mjs). Codex's own context is not conversation: it re-creates
 * its preamble (instructions, permissions, tool list, AGENTS.md and the
 * environment) in every new thread, and no other CLI reads it.
 */
type MessageItem = Extract<SessionSnapshotItem, { type: "message" }>;
type ImagePart = Extract<SessionSnapshotPart, { type: "image" }>;

interface InjectedCall {
  id: string;
  custom: boolean;
  answered: boolean;
}

const PREAMBLE_USER_TEXT = /^\s*(?:# AGENTS\.md instructions|<user_instructions>|<environment_context>)/;
const HARNESS_ITEM_TYPES = new Set(["additional_tools", "configuration_update", "compaction_trigger"]);
const COMPACTION_ITEM_TYPES = new Set(["compaction", "compaction_summary", "context_compaction"]);
/** Parts that hold a file, not words. */
const FILE_PARTS = new Set(["input_audio", "input_file", "input_image"]);
const LOCAL_SHELL_TOOL_NAME = "local_shell";
const DATA_URL_PREFIX = "data:";
const BASE64_MARKER = ";base64,";
/** How each kind of picture the image tool makes begins in base64: the item does not name its type. */
const GENERATED_PICTURE_TYPES = [["iVBORw0KGgo", "image/png"], ["/9j/", "image/jpeg"], ["UklGR", "image/webp"]] as const;

export type CodexItemsReading =
  | { ok: true; items: SessionSnapshotItem[]; inserts?: SessionInsertsSummary; unknownKinds?: SessionUnknownKind[] }
  | { ok: false; block: SessionTransferBlock };

/** What the model holds, as snapshot items. Codex's own inserts
 *  (codexInserts.ts) and what has no form of its own here (uncarried.ts) go as
 *  text or are left out, as the User chose; without a choice they stop it. */
export function codexSnapshotItems(entries: CodexHistoryEntry[], policy: CodexTruncationPolicy, mode?: SessionInsertsMode, cliVersion?: string): CodexItemsReading {
  try {
    const uncarried = new UncarriedParts("Codex", mode, cliVersion);
    const items = uncarried.settled(entries.flatMap((entry, index) => entryItems(entry, index, policy, uncarried)));
    return { ok: true, items, ...uncarried.found() };
  } catch (error) {
    return exportBlock(error);
  }
}

function entryItems(entry: CodexHistoryEntry, index: number, policy: CodexTruncationPolicy, uncarried: UncarriedParts): SessionSnapshotItem[] {
  const { item, record } = entry;
  const type = String(item.type);
  const id = `${index}:${record ?? type}`;
  if (record === CODEX_AGENT_MESSAGE_RECORD) return uncarried.note(id, "A message from another Codex agent", recordWords(item));
  if (record === CODEX_VOICE_RECORD) return uncarried.note(id, "What was said in a voice conversation", recordWords({ ...item, reason: undefined }));
  if (record !== undefined) return uncarried.unknownItem("record", record, id, item);
  if (isCodexInsert(type)) return insertItems(item, index, uncarried);
  if (HARNESS_ITEM_TYPES.has(type)) return [];
  if (COMPACTION_ITEM_TYPES.has(type)) {
    if (nonEmptyString(item.encrypted_content)) blocked("compaction-encrypted", "Codex keeps what it compacted encrypted.");
    blocked("unsupported-item", "The Codex session holds a compaction of a kind this switch does not know.");
  }
  switch (type) {
    case "message":
      return messageItems(item, id, uncarried);
    case "reasoning":
      return [{ type: "reasoning", provider: "codex-cli", native: item }];
    case "function_call":
    case "custom_tool_call":
    case "local_shell_call":
      return toolCallItems(item, id, uncarried);
    case "function_call_output":
    case "custom_tool_call_output":
      return toolResultItems(entry, id, policy, uncarried);
    case "image_generation_call":
      return generatedPicture(item, id, uncarried);
    default:
      return uncarried.unknownItem("item", type, id, item);
  }
}

function insertItems(item: JsonRecord, index: number, uncarried: UncarriedParts): SessionSnapshotItem[] {
  const type = String(item.type);
  const insert = codexInsertOf(item, index);
  if (!insert) return uncarried.unknownItem("item", type, `${index}:${type}`, item);
  if (insert.counted) uncarried.tally.add(insert.kind, `${index}:${type}`, insert.names, insert.exact);
  if (uncarried.mode === "drop") return [];
  if (!uncarried.mode) blocked("unsupported-item", `The Codex session holds a Codex ${type.replace(/_/g, " ")}.`);
  return uncarried.place(insert.items);
}

/** An empty text is no part, and a message of none is no message: it holds no
 *  words, and Grok would not send it to its model, so a copy there would not
 *  read back as written. Newer versions write an encrypted copy of a message
 *  or a call beside its words (0.179): the words are what moves. */
function messageItems(item: JsonRecord, id: string, uncarried: UncarriedParts): SessionSnapshotItem[] {
  const role = item.role;
  if (role === "developer" || role === "system") {
    return [];
  }
  if (role !== "user" && role !== "assistant") {
    return uncarried.unknownItem("role", role, id, item.content);
  }
  if (!Array.isArray(item.content)) {
    return uncarried.unknownItem("message", typeof item.content, id, item);
  }
  const parts = item.content.flatMap((value, position) => contentParts(value, `${id}#${position}`, uncarried));
  if (parts.length === 0) {
    return nonEmptyString(item.encrypted_content) && item.content.length === 0 ? uncarried.note(id, `${role === "user" ? "A message" : "A reply"} Codex keeps encrypted`) : [];
  }
  if (role === "user" && parts.every((part) => part.type === "text" && PREAMBLE_USER_TEXT.test(part.text))) {
    return [];
  }
  if (role === "user") return [{ type: "message", role, parts }];
  const words = parts.filter((part) => part.type === "text");
  const pictures = parts.flatMap((part, position) => (part.type === "image" ? uncarried.strayPicture(`${id}:stray:${position}`, part) : []));
  const reply: SessionSnapshotItem[] = words.length > 0 ? [{ type: "message", role: "assistant", parts: words }] : [];
  return [...reply, ...uncarried.message(pictures)];
}

/** A picture Codex's own tool made: the item keeps its bytes, as its model gets them. */
function generatedPicture(item: JsonRecord, id: string, uncarried: UncarriedParts): SessionSnapshotItem[] {
  const what = "A picture Codex made";
  const words = recordWords({ prompt: item.revised_prompt });
  const bytes = nonEmptyString(item.result) ? item.result : "";
  const mimeType = GENERATED_PICTURE_TYPES.find(([start]) => bytes.startsWith(start))?.[1];
  return mimeType
    ? uncarried.message(uncarried.part("note", id, what, words), [{ type: "image", mimeType, dataBase64: bytes }])
    : uncarried.message(uncarried.attachment(id, what, words));
}

/** A part of a message or a result. Empty text is no part: Codex drops empty
 *  parts from its history, and an empty text result carries nothing. */
function contentParts(value: unknown, id: string, uncarried: UncarriedParts): SessionSnapshotPart[] {
  const part = asRecord(value);
  if ((part?.type === "input_text" || part?.type === "output_text") && typeof part.text === "string") {
    return part.text ? [{ type: "text", text: part.text }] : [];
  }
  const image = part?.type === "input_image" ? imagePart(part.image_url) : undefined;
  if (image) return [image];
  if (typeof part?.type === "string" && FILE_PARTS.has(part.type)) {
    return uncarried.attachment(id, `An attachment (${part.type})`, recordWords(isDataUrl(part.image_url ?? part.audio_url ?? part.file_data) ? { filename: part.filename } : part));
  }
  return uncarried.unknownPart("part", part?.type, id, value);
}

function isDataUrl(url: unknown): boolean {
  return typeof url === "string" && url.startsWith(DATA_URL_PREFIX);
}

/** Codex holds a picture as a data URL; a file id or a remote URL is not the picture. */
function imagePart(url: unknown): ImagePart | undefined {
  if (typeof url !== "string" || !url.startsWith(DATA_URL_PREFIX)) {
    return undefined;
  }
  const marker = url.indexOf(BASE64_MARKER);
  const mimeType = marker > 0 ? url.slice(DATA_URL_PREFIX.length, marker) : "";
  if (!mimeType || /[,;\s]/.test(mimeType)) {
    return undefined;
  }
  return { type: "image", mimeType, dataBase64: url.slice(marker + BASE64_MARKER.length) };
}

/** A function call's arguments are the JSON text the model wrote, a freeform
 *  call's its input text; a namespaced tool is named `namespace.name` (step 0). */
function toolCallItems(item: JsonRecord, id: string, uncarried: UncarriedParts): SessionSnapshotItem[] {
  const callId = item.call_id;
  const shell = item.type === "local_shell_call" ? asRecord(item.action) : undefined;
  const name = shell ? LOCAL_SHELL_TOOL_NAME : item.name;
  const written = shell ? JSON.stringify(shell) : item.type === "function_call" ? item.arguments : item.input;
  if (!nonEmptyString(callId) || typeof name !== "string" || typeof written !== "string") {
    return uncarried.unknownItem("call", item.type, id, item);
  }
  const namespace = nonEmptyString(item.namespace) ? item.namespace : undefined;
  return [
    { type: "tool_call", id: callId, name: namespace ? `${namespace}.${name}` : name, arguments: written },
    ...(Array.isArray(item.encrypted_function_args) ? uncarried.note(id, `Some of what Codex passed to its tool ${name} is encrypted and not here`) : [])
  ];
}

/** Codex keeps no error flag on a result: a failure is only its text. */
function toolResultItems(entry: CodexHistoryEntry, id: string, policy: CodexTruncationPolicy, uncarried: UncarriedParts): SessionSnapshotItem[] {
  const { call_id: callId, output } = entry.item;
  if (!nonEmptyString(callId)) {
    return uncarried.note(id, "A tool result that names no call", recordWords({ name: entry.item.name, output }));
  }
  if (codexHoldsResultCut(entry, policy)) {
    blocked("truncated-result", "Codex holds a long tool result cut short.");
  }
  const content = typeof output === "string" ? (output ? [{ type: "text" as const, text: output }] : [])
    : Array.isArray(output) ? output.flatMap((value, position) => contentParts(value, `${id}#${position}`, uncarried))
      : uncarried.unknownPart("result", typeof output, id, output);
  return [{ type: "tool_result", callId, content }];
}

/**
 * The snapshot as Responses items for `thread/inject_items`. A call whose
 * arguments are a JSON object becomes a function call, any other a freeform
 * (custom) call, and its result the output of the same kind. A call id used
 * twice gets a suffix, its results follow it. Throws on what Codex would not
 * hold as given.
 */
export function codexInjectItems(items: SessionSnapshotItem[]): JsonRecord[] {
  const calls: InjectedCall[] = [];
  const latestCall = new Map<string, InjectedCall>();
  const usedIds = new Set<string>();
  const injected: JsonRecord[] = [];
  for (const item of items) {
    switch (item.type) {
      case "message":
        injected.push(codexMessage(item));
        break;
      case "tool_call": {
        const call: InjectedCall = { id: uniqueCallId(item.id, usedIds), custom: !isJsonObjectText(item.arguments), answered: false };
        calls.push(call);
        latestCall.set(item.id, call);
        injected.push(call.custom
          ? { type: "custom_tool_call", call_id: call.id, name: item.name, input: item.arguments }
          : { type: "function_call", call_id: call.id, name: item.name, arguments: item.arguments });
        break;
      }
      case "tool_result": {
        const call = latestCall.get(item.callId);
        if (!call || call.answered) {
          throw new Error("A tool result has no call before it: Codex would drop it.");
        }
        call.answered = true;
        injected.push({ type: call.custom ? "custom_tool_call_output" : "function_call_output", call_id: call.id, output: codexOutput(item.content) });
        break;
      }
      case "reasoning":
        injected.push(codexReasoning(item));
        break;
    }
  }
  if (calls.some((call) => !call.answered)) {
    throw new Error("A tool call has no result: Codex would answer it with \"aborted\".");
  }
  return injected;
}

function codexMessage(item: MessageItem): JsonRecord {
  const content = item.parts.map((part): JsonRecord => {
    if (part.type === "text") {
      return { type: item.role === "assistant" ? "output_text" : "input_text", text: part.text };
    }
    if (item.role === "assistant") {
      throw new Error("Codex takes no picture in an assistant message.");
    }
    return { type: "input_image", image_url: dataUrl(part) };
  });
  return { type: "message", role: item.role, content };
}

function codexOutput(content: SessionSnapshotPart[]): string | JsonRecord[] {
  if (content.length === 0) {
    return "";
  }
  if (content.length === 1 && content[0].type === "text") {
    return content[0].text;
  }
  return content.map((part): JsonRecord =>
    part.type === "text" ? { type: "input_text", text: part.text } : { type: "input_image", image_url: dataUrl(part) }
  );
}

/** Codex's own reasoning goes back as Codex wrote it. One without its
 *  encrypted content is refused: the API rejects such an item on every later
 *  turn, and nothing removes it from the thread (step 0, section 5). */
function codexReasoning(item: SessionSnapshotReasoning): JsonRecord {
  const native = asRecord(item.native);
  if (item.provider !== "codex-cli" || native?.type !== "reasoning") {
    throw new Error("Codex takes back only its own reasoning.");
  }
  if (!nonEmptyString(native.encrypted_content)) {
    throw new Error("A Codex reasoning item without its encrypted content would break the thread.");
  }
  return native;
}

function dataUrl(part: ImagePart): string {
  return `${DATA_URL_PREFIX}${part.mimeType}${BASE64_MARKER}${part.dataBase64}`;
}

function uniqueCallId(sourceId: string, usedIds: Set<string>): string {
  let id = sourceId;
  for (let copy = 2; usedIds.has(id); copy += 1) {
    id = `${sourceId}-${copy}`;
  }
  usedIds.add(id);
  return id;
}

function isJsonObjectText(text: string): boolean {
  try {
    return asRecord(JSON.parse(text) as unknown) !== undefined;
  } catch {
    return false;
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
