import type {
  SessionInsertsMode, SessionInsertsSummary, SessionSnapshotItem, SessionSnapshotPart, SessionTransferBlock, SessionTransferBlockCode
} from "../../../../shared/types";
import { claudeInsertOf, claudeToolReferenceName } from "./claudeInserts";
import { SessionInsertTally } from "./inserts";

/**
 * What Claude Code's model holds now, read from the CLI's record of the
 * session (Claude Code 2.1.337; the rule step 0 proved against the model's
 * actual input, docs/design/provider-switch/step0-claude-code.md and
 * probes/claude-code/export.py):
 * - the active branch runs up the `parentUuid` links from the last record to
 *   the root or to the latest `system/compact_boundary`;
 * - after a compaction: its summary, the part it kept as it was
 *   (`compactMetadata.preservedSegment` head..tail, else `preservedMessages`)
 *   right after its anchor, then everything written after it;
 * - the records of one reply (one API message id) are one message: its
 *   parallel calls together, their results after them;
 * - a call's arguments are the input the API got (`wireToolInputs`), not the
 *   copy the CLI normalized for itself;
 * - Claude Code's own framing (its CLAUDE.md, environment, skills, tool
 *   lists), the lines the model never sees and subagents' records are left
 *   out. Anything else the model sees that the snapshot cannot carry whole
 *   stops the export (the switch is blocked, nothing is dropped);
 * - the CLI's own inserts (claudeInserts.ts) stop it too, unless the User
 *   chose to carry them as text or to leave them out (item 22). An insert
 *   goes as text only when the CLI's record of the requests it sent
 *   (`api-request-blob` lines) holds that text word for word, or, written
 *   after its last request (a compaction's re-reads before the next turn),
 *   as this CLI version sends it then.
 */

type ClaudeRow = Record<string, unknown>;

interface Draft {
  item: SessionSnapshotItem;
  /** The API message (reply) the item came from, for assistant items. */
  messageId?: string;
}

export type ClaudeSessionReading =
  | { ok: true; items: SessionSnapshotItem[]; model?: string; inserts?: SessionInsertsSummary }
  | { ok: false; block: SessionTransferBlock };

/** The session's records, and the texts of what the CLI sent its model (every
 *  part but the model's own replies), for checking an insert's words. */
interface ClaudeRecord {
  rows: ClaudeRow[];
  sentTexts: string[];
  /** Records written after the CLI's last request: not sent yet. Empty when it recorded no request. */
  unsent: Set<ClaudeRow>;
}

/** One walk of the session: the mode the User chose, what it met, and the texts it can check against. */
interface ReadState {
  mode?: SessionInsertsMode;
  tally: SessionInsertTally;
  sentTexts: string[];
  unsent: Set<ClaudeRow>;
  sent?: string;
}

const CHAIN_TYPES = new Set(["user", "assistant", "attachment", "system"]);

/** Claude Code's per-session framing: the CLI sends it, and the CLI a member
 *  moves to attaches its own instead, as with its system prompt and tools. */
const FRAMING_ATTACHMENTS = new Set([
  "agent_listing_delta",
  "auto_mode",
  "critical_system_reminder",
  "date",
  "deferred_tools_delta",
  "environment",
  "instructions",
  "mcp_instructions_delta",
  "model",
  "nested_memory",
  "plan_mode",
  "plan_mode_exit",
  "remote_session_change",
  "session_context",
  "silent_turn_reminder",
  "skill_listing",
  "task_reminder",
  "total_tokens_reminder"
]);

/** The CLI's own state, kept beside the conversation and never sent. */
const UNSENT_ATTACHMENTS = new Set([
  "command_permissions",
  "credential_org",
  "deferred_tools_record",
  "hook_cancelled",
  "hook_success",
  "hook_system_message",
  "prompt_snapshot",
  "thinking_drop"
]);

/** The API refused a thinking block and the CLI resent without thinking:
 *  from this record on it sends none of the thinking written before it. */
const THINKING_STRIPPED_ATTACHMENT = "thinking_stripped";

/** System records the CLI writes for the User and never sends (step 0). */
const UNSENT_SYSTEM_SUBTYPES = new Set(["api_error", "informational", "local_command", "model_refusal_fallback", "stop_hook_summary", "turn_duration"]);

const COMPACT_BOUNDARY_SUBTYPE = "compact_boundary";
const SYNTHETIC_MODEL = "<synthetic>";
const REQUEST_BLOB_TYPE = "api-request-blob";
const REQUEST_TYPE = "api-request";
const SENT_TEXTS_SEPARATOR = "\u0000";

class ClaudeExportStop extends Error {
  constructor(readonly block: SessionTransferBlock) {
    super(block.detail ?? block.code);
  }
}

function stop(code: SessionTransferBlockCode, detail: string): never {
  throw new ClaudeExportStop({ code, detail });
}

/** Reads a session record (the JSONL text) into the snapshot's items. */
export interface ClaudeReadOptions {
  /** Claude Code's own inserts (messages sent mid-turn, files read again,
   *  skills restated after a compaction, notes, a tool search's result): as
   *  the text its model got, or left out; without it they stop the export. */
  inserts?: SessionInsertsMode;
}

export function readClaudeSession(text: string, options: ClaudeReadOptions = {}): ClaudeSessionReading {
  try {
    const record = parseRows(text);
    const chain = activeChain(record.rows);
    const model = modelOf(chain);
    const state: ReadState = { ...(options.inserts ? { mode: options.inserts } : {}), tally: new SessionInsertTally(), sentTexts: record.sentTexts, unsent: record.unsent };
    const items = itemsOf(chain, state);
    const inserts = state.tally.summary();
    return { ok: true, items, ...(model ? { model } : {}), ...(inserts ? { inserts } : {}) };
  } catch (error) {
    if (error instanceof ClaudeExportStop) return { ok: false, block: error.block };
    throw error;
  }
}

function parseRows(text: string): ClaudeRecord {
  const rows: ClaudeRow[] = [];
  const sentTexts: string[] = [];
  let afterLastRequest: number | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      stop("unreadable", "A line of Claude Code's session record is not JSON.");
    }
    if (!isObject(value)) stop("unreadable", "A line of Claude Code's session record is not a record.");
    if (value.type === REQUEST_BLOB_TYPE) sentTexts.push(...sentTextsOf(value));
    else if (value.type === REQUEST_TYPE) afterLastRequest = rows.length;
    else rows.push(value);
  }
  return { rows, sentTexts, unsent: new Set(afterLastRequest === undefined ? [] : rows.slice(afterLastRequest)) };
}

/** The texts of one message the CLI sent (user and system parts; the model's replies are its own). */
function sentTextsOf(blob: ClaudeRow): string[] {
  const message = objectField(blob, "message");
  if (!message || message.role === "assistant") return [];
  const content = message.content;
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => (isObject(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : []));
}

/** The CLI's record of its requests holds every text of the candidate word for word. */
function wasSent(parts: SessionSnapshotPart[], state: ReadState): boolean {
  state.sent ??= [...new Set(state.sentTexts)].join(SENT_TEXTS_SEPARATOR);
  return parts.every((part) => part.type !== "text" || (part.text.length > 0 && state.sent!.includes(part.text)));
}

function activeChain(rows: ClaudeRow[]): ClaudeRow[] {
  const byUuid = new Map<string, ClaudeRow>();
  for (const row of rows) {
    const uuid = uuidOf(row);
    if (uuid) byUuid.set(uuid, row);
  }
  const main = rows.filter((row) => CHAIN_TYPES.has(String(row.type)) && uuidOf(row) && row.isSidechain !== true);
  const leaf = main.at(-1);
  if (!leaf) return [];
  const chain: ClaudeRow[] = [];
  const seen = new Set<string>();
  let current: ClaudeRow = leaf;
  for (;;) {
    const uuid = uuidOf(current) ?? stop("unreadable", "A record on the session's branch has no id.");
    if (seen.has(uuid)) stop("unreadable", "The session's branch runs in a circle.");
    seen.add(uuid);
    chain.push(current);
    if (isCompactBoundary(current)) break;
    const parent = current.parentUuid;
    if (parent === null || parent === undefined) break;
    current = (typeof parent === "string" ? byUuid.get(parent) : undefined) ?? stop("unreadable", "The session's branch has a gap.");
  }
  chain.reverse();
  return regroupReplies(isCompactBoundary(chain[0]) ? insertPreserved(chain, byUuid) : chain, main);
}

/** After a compaction the part it kept as it was goes right after its anchor
 *  (the summary), before everything written after the compaction. */
function insertPreserved(chain: ClaudeRow[], byUuid: Map<string, ClaudeRow>): ClaudeRow[] {
  const kept = preservedRows(objectField(chain[0], "compactMetadata") ?? {}, byUuid);
  if (!kept || kept.rows.length === 0) return chain;
  let at = 1;
  if (kept.anchorUuid !== undefined) {
    at = chain.findIndex((row) => uuidOf(row) === kept.anchorUuid);
    if (at < 0) stop("unreadable", "The place of what Claude Code's compaction kept is not on the session's branch.");
  }
  return [...chain.slice(0, at + 1), ...kept.rows, ...chain.slice(at + 1)];
}

function preservedRows(metadata: ClaudeRow, byUuid: Map<string, ClaudeRow>): { anchorUuid?: string; rows: ClaudeRow[] } | undefined {
  const segment = objectField(metadata, "preservedSegment");
  const tailUuid = segment ? stringField(segment, "tailUuid") : undefined;
  if (segment && tailUuid && byUuid.has(tailUuid)) {
    return { anchorUuid: stringField(segment, "anchorUuid"), rows: segmentRows(segment, tailUuid, byUuid) };
  }
  const messages = objectField(metadata, "preservedMessages");
  if (messages) {
    const allUuids = arrayField(messages, "allUuids");
    const ids = allUuids && allUuids.length > 0 ? allUuids : arrayField(messages, "uuids") ?? [];
    const rows = ids.map((id) => (typeof id === "string" ? byUuid.get(id) : undefined) ?? stop("unreadable", "A message Claude Code's compaction kept is not in the session."));
    return { anchorUuid: stringField(messages, "anchorUuid"), rows };
  }
  if (segment) stop("unreadable", "What Claude Code's compaction kept is not in the session.");
  return undefined;
}

function segmentRows(segment: ClaudeRow, tailUuid: string, byUuid: Map<string, ClaudeRow>): ClaudeRow[] {
  const headUuid = stringField(segment, "headUuid") ?? stop("unreadable", "What Claude Code's compaction kept has no start.");
  const rows: ClaudeRow[] = [];
  const seen = new Set<string>();
  let uuid = tailUuid;
  for (;;) {
    const row = byUuid.get(uuid) ?? stop("unreadable", "What Claude Code's compaction kept has a gap.");
    if (seen.has(uuid)) stop("unreadable", "What Claude Code's compaction kept runs in a circle.");
    seen.add(uuid);
    rows.push(row);
    if (uuid === headUuid) break;
    const parent = row.parentUuid;
    if (typeof parent !== "string") stop("unreadable", "What Claude Code's compaction kept does not reach its start.");
    uuid = parent;
  }
  return rows.reverse();
}

/**
 * One reply (one API message id) is written as one record per block, and its
 * parallel calls hang off each other, each result off its own call; the next
 * turn may continue from any of them, so the walk up `parentUuid` can miss
 * sibling calls and the results of calls it did pass. The CLI sends the whole
 * reply as one message and its results after it: at the first record of a
 * reply all its records go (stream order: `apiBlockIndex`, then file order),
 * followed by the results of all its calls in the order they were written
 * (the order the CLI's own request records hold, checked on the User's
 * sessions: 130 replies whose results were written out of call order, all
 * sent in written order).
 */
function regroupReplies(chain: ClaudeRow[], main: ClaudeRow[]): ClaudeRow[] {
  const recordsOf = new Map<string, Array<{ position: number; row: ClaudeRow }>>();
  const positionOf = new Map<ClaudeRow, number>();
  main.forEach((row, position) => {
    positionOf.set(row, position);
    const messageId = row.type === "assistant" ? messageIdOf(row) : undefined;
    if (!messageId) return;
    const records = recordsOf.get(messageId) ?? [];
    records.push({ position, row });
    recordsOf.set(messageId, records);
  });
  const resultRecord = new Map<string, ClaudeRow>();
  for (const row of main) {
    if (row.type !== "user") continue;
    for (const block of contentBlocks(row)) {
      const callId = block.type === "tool_result" ? stringField(block, "tool_use_id") : undefined;
      if (callId && !resultRecord.has(callId)) resultRecord.set(callId, row);
    }
  }
  const out: ClaudeRow[] = [];
  const placed = new Set<string | undefined>();
  const grouped = new Set<string>();
  for (const row of chain) {
    const messageId = row.type === "assistant" ? messageIdOf(row) : undefined;
    const records = messageId ? recordsOf.get(messageId) ?? [] : [];
    if (!messageId || records.length < 2) {
      if (!placed.has(uuidOf(row))) {
        out.push(row);
        placed.add(uuidOf(row));
      }
      continue;
    }
    if (grouped.has(messageId)) continue;
    grouped.add(messageId);
    const group: ClaudeRow[] = [];
    const seenContent = new Set<string>();
    for (const { row: record } of [...records].sort(streamOrder)) {
      const key = stableJson(objectField(record, "message")?.content);
      if (seenContent.has(key) || placed.has(uuidOf(record))) continue;
      seenContent.add(key);
      group.push(record);
    }
    const results: ClaudeRow[] = [];
    for (const record of group) {
      for (const block of contentBlocks(record)) {
        const callId = block.type === "tool_use" ? stringField(block, "id") : undefined;
        const found = callId ? resultRecord.get(callId) : undefined;
        if (found && !placed.has(uuidOf(found)) && !results.includes(found)) results.push(found);
      }
    }
    results.sort((left, right) => (positionOf.get(left) ?? 0) - (positionOf.get(right) ?? 0));
    for (const record of [...group, ...results]) {
      out.push(record);
      placed.add(uuidOf(record));
    }
  }
  return out;
}

function streamOrder(a: { position: number; row: ClaudeRow }, b: { position: number; row: ClaudeRow }): number {
  const left = numberField(a.row, "apiBlockIndex");
  const right = numberField(b.row, "apiBlockIndex");
  if ((left === undefined) !== (right === undefined)) return left === undefined ? 1 : -1;
  return (left ?? 0) - (right ?? 0) || a.position - b.position;
}

/**
 * The items in API order: the CLI writes each tool result right after its
 * call (A, result A, B, result B) but sends one assistant message with all
 * the calls and then one user message with all the results, so results are
 * held until the reply's message id changes.
 */
function itemsOf(chain: ClaudeRow[], state: ReadState): SessionSnapshotItem[] {
  let drafts: Draft[] = [];
  const held: Draft[] = [];
  let openId: string | undefined;
  for (const row of chain) {
    const kind = row.type;
    const messageId = kind === "assistant" ? messageIdOf(row) : undefined;
    const resultOnly = kind === "user" && isResultOnly(row);
    if (!(kind === "assistant" && messageId !== undefined && messageId === openId) && !resultOnly) drafts.push(...held.splice(0));
    openId = kind === "assistant" ? messageId : resultOnly ? openId : undefined;
    if (row.isSidechain === true) continue;
    if (kind === "system") {
      checkSystemRow(row);
    } else if (kind === "attachment") {
      const attachment = objectField(row, "attachment") ?? {};
      if (attachmentStripsThinking(attachment)) drafts = drafts.filter((draft) => draft.item.type !== "reasoning");
      else if (!isCliOwnAttachment(attachment)) insertItem(row, attachment, drafts, state);
    } else if (kind === "user") {
      userItems(row, resultOnly ? held : drafts, drafts, state);
    } else if (kind === "assistant") {
      assistantItems(row, messageId, drafts);
    } else {
      stop("unsupported-item", `Claude Code's session has a record of type ${label(kind)} on its branch.`);
    }
  }
  drafts.push(...held);
  return withoutReasoningOnlyReplies(drafts).map((draft) => draft.item);
}

/** One of the CLI's own inserts: stops the export, goes as its text, or is left out, as the User chose. */
function insertItem(row: ClaudeRow, attachment: ClaudeRow, drafts: Draft[], state: ReadState): void {
  const insert = claudeInsertOf(attachment) ?? stop("unsupported-item", `Claude Code's session holds a ${label(attachment.type)} attachment this app cannot carry over whole.`);
  const sent = state.unsent.has(row) ? insert.candidates[0] : insert.candidates.find((candidate) => wasSent(candidate, state));
  state.tally.add(insert.kind, uuidOf(row) ?? "unnamed", insert.names, sent !== undefined);
  if (state.mode === "drop") return;
  if (!state.mode) stop("unsupported-item", `Claude Code's session holds its own ${label(attachment.type)} insert.`);
  placeInsert(drafts, { item: { type: "message", role: "user", parts: sent ?? insert.fallback } }, attachment.type === "file");
}

/** Claude Code sends a file it read for the words that named it (@) before
 *  them; a file read again after a compaction comes after the summary. */
function placeInsert(drafts: Draft[], insert: Draft, beforePrompt: boolean): void {
  const last = drafts.at(-1)?.item;
  if (beforePrompt && last?.type === "message" && last.role === "user" && last.compactionSummary !== true) drafts.splice(drafts.length - 1, 0, insert);
  else drafts.push(insert);
}

function checkSystemRow(row: ClaudeRow): void {
  const subtype = row.subtype;
  if (subtype === COMPACT_BOUNDARY_SUBTYPE || (typeof subtype === "string" && UNSENT_SYSTEM_SUBTYPES.has(subtype))) return;
  stop("unsupported-item", `Claude Code's session has a system record ${label(subtype)} this app cannot carry over.`);
}

function attachmentStripsThinking(attachment: ClaudeRow): boolean {
  return attachment.type === THINKING_STRIPPED_ATTACHMENT;
}

/** The CLI's framing (its target attaches its own) and its own state, never sent. */
function isCliOwnAttachment(attachment: ClaudeRow): boolean {
  const type = attachment.type;
  return typeof type === "string" && (FRAMING_ATTACHMENTS.has(type) || UNSENT_ATTACHMENTS.has(type));
}

function userItems(row: ClaudeRow, results: Draft[], drafts: Draft[], state: ReadState): void {
  const blocks = contentBlocks(row);
  for (const block of blocks) {
    if (block.type === "tool_result") results.push({ item: toolResultItem(block, state) });
  }
  const rest = blocks.filter((block) => block.type !== "tool_result");
  if (rest.length === 0) return;
  drafts.push({
    item: {
      type: "message",
      role: "user",
      parts: rest.map((block) => snapshotPart(block, "a user message")),
      ...(row.isCompactSummary === true ? { compactionSummary: true as const } : {})
    }
  });
}

function assistantItems(row: ClaudeRow, messageId: string | undefined, drafts: Draft[]): void {
  if (row.isApiErrorMessage === true) return;
  const wireInputs = objectField(row, "wireToolInputs");
  let text: SessionSnapshotPart[] | undefined;
  const endText = (): void => {
    if (text) drafts.push({ item: { type: "message", role: "assistant", parts: text }, messageId });
    text = undefined;
  };
  for (const block of contentBlocks(row)) {
    if (block.type === "text") {
      (text ??= []).push(snapshotPart(block, "a reply"));
      continue;
    }
    endText();
    if (block.type === "thinking" || block.type === "redacted_thinking") {
      drafts.push({ item: { type: "reasoning", provider: "claude-code", native: block }, messageId });
    } else if (block.type === "tool_use") {
      drafts.push({ item: toolCallItem(block, wireInputs), messageId });
    } else {
      stop("unsupported-item", `Claude Code's session holds a ${label(block.type)} block in a reply that this app cannot carry over.`);
    }
  }
  endText();
}

function toolCallItem(block: ClaudeRow, wireInputs: ClaudeRow | undefined): SessionSnapshotItem {
  const id = stringField(block, "id");
  const name = stringField(block, "name");
  if (!id || !name) stop("unreadable", "A tool call in Claude Code's session has no id or name.");
  const wire = wireInputs && Object.hasOwn(wireInputs, id) ? wireInputs[id] : undefined;
  const input = wire !== undefined && wire !== null ? wire : block.input;
  if (input === undefined) stop("unreadable", "A tool call in Claude Code's session has no input.");
  return { type: "tool_call", id, name, arguments: JSON.stringify(input) };
}

function toolResultItem(block: ClaudeRow, state: ReadState): SessionSnapshotItem {
  const callId = stringField(block, "tool_use_id") ?? stop("unreadable", "A tool result in Claude Code's session names no call.");
  const content = block.content;
  let parts: SessionSnapshotPart[];
  if (typeof content === "string") parts = content ? [{ type: "text", text: content }] : [];
  else if (Array.isArray(content)) {
    parts = content.flatMap((value, index) => {
      const part = asBlock(value);
      return part.type === "tool_reference" ? loadedToolParts(part, `${callId}#${index}`, state) : [snapshotPart(part, "a tool result")];
    });
  }
  else if (content === undefined || content === null) parts = [];
  else stop("unreadable", "A tool result in Claude Code's session has content of an unknown shape.");
  return { type: "tool_result", callId, ...(block.is_error === true ? { isError: true as const } : {}), content: parts };
}

/** A tool a tool search loaded: the API gives the model its definition, which
 *  no other provider has; as its name, or left out (the result stays, maybe
 *  empty: its call needs it). */
function loadedToolParts(block: ClaudeRow, id: string, state: ReadState): SessionSnapshotPart[] {
  const name = claudeToolReferenceName(block) ?? stop("unreadable", "A tool a tool search loaded in Claude Code's session has no name.");
  state.tally.add("loaded-tool", id, [name], true);
  if (!state.mode) stop("unsupported-item", "Claude Code's session holds tools a tool search loaded.");
  return state.mode === "text" ? [{ type: "text", text: name }] : [];
}

function snapshotPart(block: ClaudeRow, where: string): SessionSnapshotPart {
  if (block.type === "text") {
    const text = block.text;
    if (typeof text !== "string") stop("unreadable", `A text in ${where} in Claude Code's session is not text.`);
    return { type: "text", text };
  }
  if (block.type === "image") {
    const source = objectField(block, "source");
    const mimeType = source ? stringField(source, "media_type") : undefined;
    const data = source ? stringField(source, "data") : undefined;
    if (source?.type === "base64" && mimeType && data !== undefined) return { type: "image", mimeType, dataBase64: data };
    stop("unsupported-item", `Claude Code's session holds an image in ${where} that is not inline data.`);
  }
  return stop("unsupported-item", `Claude Code's session holds a ${label(block.type)} block in ${where} that this app cannot carry over.`);
}

/** A reply that ended with reasoning only (no text, no call) is not sent
 *  again (step 0: 6 of 6 in the User's request records). */
function withoutReasoningOnlyReplies(drafts: Draft[]): Draft[] {
  const kinds = new Map<string, Set<string>>();
  for (const draft of drafts) {
    if (!draft.messageId) continue;
    const set = kinds.get(draft.messageId) ?? new Set<string>();
    set.add(draft.item.type);
    kinds.set(draft.messageId, set);
  }
  return drafts.filter((draft) => {
    if (draft.item.type !== "reasoning" || !draft.messageId) return true;
    const set = kinds.get(draft.messageId);
    return !(set && set.size === 1 && set.has("reasoning"));
  });
}

function modelOf(chain: ClaudeRow[]): string | undefined {
  for (let index = chain.length - 1; index >= 0; index--) {
    const row = chain[index];
    if (row.type !== "assistant" || row.isApiErrorMessage === true) continue;
    const model = objectField(row, "message")?.model;
    if (typeof model === "string" && model && model !== SYNTHETIC_MODEL) return model;
  }
  return undefined;
}

function isResultOnly(row: ClaudeRow): boolean {
  const content = objectField(row, "message")?.content;
  return Array.isArray(content) && content.length > 0 && content.every((block) => isObject(block) && block.type === "tool_result");
}

function isCompactBoundary(row: ClaudeRow | undefined): boolean {
  return row?.type === "system" && row.subtype === COMPACT_BOUNDARY_SUBTYPE;
}

function contentBlocks(row: ClaudeRow): ClaudeRow[] {
  const content = objectField(row, "message")?.content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  return content.map(asBlock);
}

function asBlock(value: unknown): ClaudeRow {
  return isObject(value) ? value : stop("unreadable", "A content block in Claude Code's session is not a block.");
}

function messageIdOf(row: ClaudeRow): string | undefined {
  const id = objectField(row, "message")?.id;
  return typeof id === "string" && id ? id : undefined;
}

function uuidOf(row: ClaudeRow): string | undefined {
  return typeof row.uuid === "string" && row.uuid ? row.uuid : undefined;
}

function isObject(value: unknown): value is ClaudeRow {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function objectField(row: ClaudeRow, key: string): ClaudeRow | undefined {
  const value = row[key];
  return isObject(value) ? value : undefined;
}

function stringField(row: ClaudeRow, key: string): string | undefined {
  const value = row[key];
  return typeof value === "string" ? value : undefined;
}

function numberField(row: ClaudeRow, key: string): number | undefined {
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function arrayField(row: ClaudeRow, key: string): unknown[] | undefined {
  const value = row[key];
  return Array.isArray(value) ? value : undefined;
}

/** A record's kind for a block's detail: its type name only, never content. */
function label(value: unknown): string {
  const name = typeof value === "string" ? value.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48) : "";
  return name ? `"${name}"` : "unnamed";
}

/** JSON with sorted keys: two blocks with the same content give the same text. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
