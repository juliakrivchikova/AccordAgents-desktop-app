import type {
  SessionInsertsMode,
  SessionInsertsSummary,
  SessionSnapshotItem,
  SessionSnapshotPart,
  SessionSnapshotReasoning,
  SessionTransferBlock
} from "../../../../shared/types";
import { asRecord } from "../runs/records";
import { codexBlock, type CodexHistoryEntry, type JsonRecord } from "./codexRollout";
import { codexHoldsResultCut, type CodexTruncationPolicy } from "./codexTruncation";
import { codexInsertOf, isCodexInsert } from "./codexInserts";
import { SessionInsertTally } from "./inserts";

/**
 * Codex's Responses items and the neutral snapshot, both ways
 * (docs/design/provider-switch/step0-codex.md; probes/codex/export-rollout.mjs
 * and fixture-items.mjs). Codex's own context is not conversation: it re-creates
 * its preamble (instructions, permissions, tool list, AGENTS.md and the
 * environment) in every new thread, and no other CLI reads it.
 */
type Mapped<T> = { ok: true; value: T } | { ok: false; block: SessionTransferBlock };

type MessageItem = Extract<SessionSnapshotItem, { type: "message" }>;
type ImagePart = Extract<SessionSnapshotPart, { type: "image" }>;

interface InjectedCall {
  id: string;
  custom: boolean;
  answered: boolean;
}

const SKIPPED: Mapped<undefined> = { ok: true, value: undefined };
const PREAMBLE_USER_TEXT = /^\s*(?:# AGENTS\.md instructions|<user_instructions>|<environment_context>)/;
const HARNESS_ITEM_TYPES = new Set(["additional_tools", "configuration_update", "compaction_trigger"]);
const COMPACTION_ITEM_TYPES = new Set(["compaction", "compaction_summary", "context_compaction"]);
const UNCARRIED_ITEMS = new Map([
  ["image_generation_call", "The Codex session holds a Codex image generation."]
]);
const LOCAL_SHELL_TOOL_NAME = "local_shell";
const DATA_URL_PREFIX = "data:";
const BASE64_MARKER = ";base64,";

/** What the model holds, as snapshot items; blocks on what cannot move whole.
 *  Codex's own inserts (codexInserts.ts) stop it unless the User chose to
 *  carry them as text or leave them out. */
export function codexSnapshotItems(
  entries: CodexHistoryEntry[],
  policy: CodexTruncationPolicy,
  mode?: SessionInsertsMode
): { ok: true; items: SessionSnapshotItem[]; inserts?: SessionInsertsSummary } | { ok: false; block: SessionTransferBlock } {
  const items: SessionSnapshotItem[] = [];
  const tally = new SessionInsertTally();
  for (const [index, entry] of entries.entries()) {
    const type = String(entry.item.type);
    if (isCodexInsert(type)) {
      const insert = codexInsertOf(entry.item, index);
      if (!insert) return codexBlock("unreadable", `A Codex ${type.replace(/_/g, " ")} could not be read.`);
      if (insert.counted) tally.add(insert.kind, `${index}:${type}`, insert.names, insert.exact);
      if (mode === "drop") continue;
      if (mode !== "text") return codexBlock("unsupported-item", `The Codex session holds a Codex ${type.replace(/_/g, " ")}.`);
      items.push(...insert.items);
      continue;
    }
    const mapped = snapshotItem(entry, policy);
    if (!mapped.ok) {
      return mapped;
    }
    if (mapped.value) {
      items.push(mapped.value);
    }
  }
  const unpaired = unpairedCallReason(items);
  if (unpaired) return codexBlock("unsupported-item", unpaired);
  const inserts = tally.summary();
  return { ok: true, items, ...(inserts ? { inserts } : {}) };
}

function snapshotItem(entry: CodexHistoryEntry, policy: CodexTruncationPolicy): Mapped<SessionSnapshotItem | undefined> {
  const { item } = entry;
  const type = String(item.type);
  if (HARNESS_ITEM_TYPES.has(type)) {
    return SKIPPED;
  }
  if (COMPACTION_ITEM_TYPES.has(type)) {
    return nonEmptyString(item.encrypted_content)
      ? codexBlock("compaction-encrypted", "Codex keeps what it compacted encrypted.")
      : codexBlock("unsupported-item", "The Codex session holds a compaction of a kind this switch does not know.");
  }
  const uncarried = UNCARRIED_ITEMS.get(type);
  if (uncarried) {
    return codexBlock("unsupported-item", uncarried);
  }
  if (type !== "reasoning" && (nonEmptyString(item.encrypted_content) || Array.isArray(item.encrypted_function_args))) {
    return codexBlock("unsupported-item", "The Codex session holds an encrypted item.");
  }
  switch (type) {
    case "message":
      return messageItem(item);
    case "reasoning":
      return { ok: true, value: { type: "reasoning", provider: "codex-cli", native: item } };
    case "function_call":
    case "custom_tool_call":
    case "local_shell_call":
      return toolCallItem(item);
    case "function_call_output":
    case "custom_tool_call_output":
      return toolResultItem(entry, policy);
    default:
      return codexBlock("unsupported-item", "The Codex session holds an item of a kind this switch does not know.");
  }
}

/** An empty text is no part, and a message of none is no message: it holds no
 *  words, and Grok would not send it to its model, so a copy there would not
 *  read back as written. */
function messageItem(item: JsonRecord): Mapped<SessionSnapshotItem | undefined> {
  const role = item.role;
  if (role === "developer" || role === "system") {
    return SKIPPED;
  }
  if (role !== "user" && role !== "assistant") {
    return codexBlock("unsupported-item", "The Codex session holds a message of a role this switch does not know.");
  }
  if (!Array.isArray(item.content)) {
    return codexBlock("unreadable", "A Codex message could not be read.");
  }
  const parts: SessionSnapshotPart[] = [];
  for (const value of item.content) {
    const part = messagePart(value);
    if (!part) {
      return codexBlock("unsupported-item", "The Codex session holds a message part this switch cannot carry.");
    }
    if (part.type !== "text" || part.text !== "") parts.push(part);
  }
  if (parts.length === 0) {
    return SKIPPED;
  }
  if (role === "user" && parts.every((part) => part.type === "text" && PREAMBLE_USER_TEXT.test(part.text))) {
    return SKIPPED;
  }
  return { ok: true, value: { type: "message", role, parts } };
}

function messagePart(value: unknown): SessionSnapshotPart | undefined {
  const part = asRecord(value);
  if ((part?.type === "input_text" || part?.type === "output_text") && typeof part.text === "string") {
    return { type: "text", text: part.text };
  }
  return part?.type === "input_image" ? imagePart(part.image_url) : undefined;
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
function toolCallItem(item: JsonRecord): Mapped<SessionSnapshotItem> {
  const id = item.call_id;
  if (!nonEmptyString(id)) {
    return codexBlock("unreadable", "A Codex tool call has no id.");
  }
  if (item.type === "local_shell_call") {
    const action = asRecord(item.action);
    return action
      ? { ok: true, value: { type: "tool_call", id, name: LOCAL_SHELL_TOOL_NAME, arguments: JSON.stringify(action) } }
      : codexBlock("unreadable", "A Codex tool call could not be read.");
  }
  const name = item.name;
  const written = item.type === "function_call" ? item.arguments : item.input;
  if (typeof name !== "string" || typeof written !== "string") {
    return codexBlock("unreadable", "A Codex tool call could not be read.");
  }
  const namespace = nonEmptyString(item.namespace) ? item.namespace : undefined;
  return { ok: true, value: { type: "tool_call", id, name: namespace ? `${namespace}.${name}` : name, arguments: written } };
}

/** Codex keeps no error flag on a result: a failure is only its text. */
function toolResultItem(entry: CodexHistoryEntry, policy: CodexTruncationPolicy): Mapped<SessionSnapshotItem> {
  const callId = entry.item.call_id;
  if (!nonEmptyString(callId)) {
    return codexBlock("unreadable", "A Codex tool result has no call id.");
  }
  if (codexHoldsResultCut(entry, policy)) {
    return codexBlock("truncated-result", "Codex holds a long tool result cut short.");
  }
  const content = resultContent(entry.item.output);
  return content
    ? { ok: true, value: { type: "tool_result", callId, content } }
    : codexBlock("unsupported-item", "The Codex session holds a tool result part this switch cannot carry.");
}

/** Empty text is no part: Codex drops empty parts from its history, and an
 *  empty text result carries nothing. */
function resultContent(output: unknown): SessionSnapshotPart[] | undefined {
  if (typeof output === "string") {
    return output ? [{ type: "text", text: output }] : [];
  }
  if (!Array.isArray(output)) {
    return undefined;
  }
  const parts: SessionSnapshotPart[] = [];
  for (const value of output) {
    const part = asRecord(value);
    if (part?.type === "input_text" && typeof part.text === "string") {
      if (part.text) {
        parts.push({ type: "text", text: part.text });
      }
      continue;
    }
    const image = part?.type === "input_image" ? imagePart(part.image_url) : undefined;
    if (!image) {
      return undefined;
    }
    parts.push(image);
  }
  return parts;
}

/** Codex answers a call left without a result with "aborted" and drops a
 *  result without its call when it sends the history: neither is what the
 *  record says, so neither moves. */
function unpairedCallReason(items: SessionSnapshotItem[]): string | undefined {
  const open = new Set<string>();
  for (const item of items) {
    if (item.type === "tool_call") {
      open.add(item.id);
    } else if (item.type === "tool_result" && !open.delete(item.callId)) {
      return "The Codex session holds a tool result without its call.";
    }
  }
  return open.size > 0 ? "The Codex session holds a tool call without its result." : undefined;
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
