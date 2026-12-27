import { randomUUID } from "node:crypto";
import { asRecord, isRecord } from "../../../../shared/stableJson";
import type { SessionSnapshotItem, SessionSnapshotPart } from "../../../../shared/types";

/**
 * A snapshot written as Claude Code 2.1.337 keeps a session, so that
 * `claude --resume <id>` sends exactly its items (step 0, import variant (a):
 * probes/claude-code/import_fixture.py, its `--per-block` layout):
 * - records linked by `parentUuid`, with the fields the CLI writes on each
 *   (cwd, sessionId, version, ...);
 * - the assistant side between two user-side items is one API message, one
 *   record; where two of its messages meet, the second starts another record
 *   of the same message id (as the CLI writes its own replies, one record per
 *   block), so reading it back gives two messages, not one;
 * - the results that follow are one user record, in the snapshot's order;
 * - replies are `<synthetic>`: no model wrote them in this session.
 * Call ids Claude does not take are replaced, consistently for their results.
 */

type ClaudeRecord = Record<string, unknown>;
type ClaudeBlock = Record<string, unknown>;

export interface ClaudeRecordContext {
  sessionId: string;
  /** The folder the CLI will run the session in. */
  cwd: string;
  /** The CLI version written on each record. */
  version: string;
  /** Now, in ms: the records are dated in the second before it, one per record. */
  now: number;
}

/** Tool ids the Claude API takes. */
const CLAUDE_TOOL_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SYNTHETIC_MODEL = "<synthetic>";
const COMPACT_BOUNDARY_CONTENT = "Conversation compacted";
/** The start of the id of each reply an import writes, and of each of its records' uuid (still a v4 uuid): what tells its records from the CLI's own. */
const IMPORTED_REPLY_ID = "msg_import_";
const IMPORTED_UUID_START = "a11cc0de";

export function claudeSessionRecords(items: readonly SessionSnapshotItem[], context: ClaudeRecordContext): ClaudeRecord[] {
  const writer = new ClaudeRecordWriter(context);
  for (const item of items) writer.write(item);
  return writer.finish();
}

class ClaudeRecordWriter {
  private readonly records: ClaudeRecord[] = [];
  private parent: string | null = null;
  /** The pending reply: the content of each of its records. */
  private reply: ClaudeBlock[][] | undefined;
  private replyEndsWithMessage = false;
  private results: ClaudeBlock[] = [];
  private readonly toolIds = new ClaudeToolIds();

  constructor(private readonly context: ClaudeRecordContext) {}

  write(item: SessionSnapshotItem): void {
    switch (item.type) {
      case "reasoning":
        if (item.provider !== "claude-code") return;
        this.replyBlocks([thinkingBlock(item.native)], false);
        return;
      case "tool_call":
        this.replyBlocks([{ type: "tool_use", id: this.toolIds.call(item.id), name: item.name, input: toolInput(item.arguments) }], false);
        return;
      case "tool_result":
        this.endReply();
        this.results.push({
          type: "tool_result",
          tool_use_id: this.toolIds.result(item.callId),
          content: item.content.map(contentBlock),
          ...(item.isError ? { is_error: true } : {})
        });
        return;
      case "message":
        if (item.role === "assistant") this.replyBlocks(assistantText(item.parts), true);
        else this.userMessage(item.parts, item.compactionSummary === true);
        return;
    }
  }

  finish(): ClaudeRecord[] {
    this.endReply();
    this.endResults();
    if (this.records.length === 0) throw new Error("The session has nothing to carry over.");
    const start = this.context.now - this.records.length * 1000;
    this.records.forEach((record, index) => {
      record.timestamp = new Date(start + index * 1000).toISOString();
    });
    return this.records;
  }

  private replyBlocks(blocks: ClaudeBlock[], message: boolean): void {
    this.endResults();
    const reply = (this.reply ??= []);
    if (reply.length === 0 || (message && this.replyEndsWithMessage)) reply.push([]);
    reply[reply.length - 1].push(...blocks);
    this.replyEndsWithMessage = message;
  }

  private userMessage(parts: SessionSnapshotPart[], compactionSummary: boolean): void {
    this.endReply();
    this.endResults();
    if (parts.length === 0) throw new Error("A message in the session has no content.");
    const content = parts.map(contentBlock);
    if (!compactionSummary) {
      this.add("user", { message: { role: "user", content } });
      return;
    }
    const summary = parts.length === 1 && parts[0].type === "text" ? parts[0].text : content;
    if (this.records.length > 0) {
      this.add("user", { message: { role: "user", content: summary }, isCompactSummary: true });
      return;
    }
    this.add("system", {
      subtype: "compact_boundary",
      content: COMPACT_BOUNDARY_CONTENT,
      isMeta: false,
      level: "info",
      compactMetadata: { trigger: "manual", preTokens: 0 }
    });
    this.add("user", { message: { role: "user", content: summary }, isCompactSummary: true, isVisibleInTranscriptOnly: true });
  }

  private endReply(): void {
    const reply = this.reply;
    this.reply = undefined;
    this.replyEndsWithMessage = false;
    if (!reply) return;
    const id = `${IMPORTED_REPLY_ID}${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const stopReason = reply.some((blocks) => blocks.some((block) => block.type === "tool_use")) ? "tool_use" : "end_turn";
    for (const content of reply) {
      this.add("assistant", {
        message: {
          id,
          type: "message",
          role: "assistant",
          model: SYNTHETIC_MODEL,
          content,
          stop_reason: stopReason,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 }
        }
      });
    }
  }

  private endResults(): void {
    if (this.results.length === 0) return;
    const content = this.results;
    this.results = [];
    this.add("user", { message: { role: "user", content } });
  }

  private add(type: string, fields: ClaudeRecord): void {
    const uuid = `${IMPORTED_UUID_START}${randomUUID().slice(IMPORTED_UUID_START.length)}`;
    this.records.push({
      parentUuid: this.parent,
      isSidechain: false,
      userType: "external",
      cwd: this.context.cwd,
      sessionId: this.context.sessionId,
      version: this.context.version,
      gitBranch: "",
      type,
      uuid,
      timestamp: "",
      ...fields
    });
    this.parent = uuid;
  }
}

/** A call keeps its id when Claude takes it and it is not taken yet; its
 *  results follow it to whatever id it got. */
class ClaudeToolIds {
  private readonly current = new Map<string, string>();
  private readonly used = new Set<string>();

  call(sourceId: string): string {
    const id = CLAUDE_TOOL_ID.test(sourceId) && !this.used.has(sourceId) ? sourceId : `toolu_import_${randomUUID().replace(/-/g, "")}`;
    this.used.add(id);
    this.current.set(sourceId, id);
    return id;
  }

  result(sourceId: string): string {
    const id = this.current.get(sourceId);
    if (!id) throw new Error("A tool result in the session has no call before it.");
    return id;
  }
}

function toolInput(argumentsText: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(argumentsText);
  } catch {
    value = undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("A tool call's arguments in the session are not a JSON object, the only kind Claude Code takes.");
  }
  return value as Record<string, unknown>;
}

function thinkingBlock(native: unknown): ClaudeBlock {
  if (typeof native === "object" && native !== null && !Array.isArray(native)) {
    const block = native as ClaudeBlock;
    if (block.type === "thinking" && typeof block.thinking === "string") return block;
    if (block.type === "redacted_thinking" && typeof block.data === "string") return block;
  }
  throw new Error("Claude Code's reasoning in the session is not a thinking block.");
}

function assistantText(parts: SessionSnapshotPart[]): ClaudeBlock[] {
  if (parts.length === 0) throw new Error("A message in the session has no content.");
  return parts.map((part) => {
    if (part.type !== "text") throw new Error("A reply in the session has an image, which Claude takes only from the user's side.");
    return { type: "text", text: part.text };
  });
}

function contentBlock(part: SessionSnapshotPart): ClaudeBlock {
  if (part.type === "text") return { type: "text", text: part.text };
  return { type: "image", source: { type: "base64", media_type: part.mimeType, data: part.dataBase64 } };
}

/** One of each kind of record an import writes: a compaction that opens the session, plain messages, a compaction after them. */
const SAMPLE_TEXT: SessionSnapshotPart[] = [{ type: "text", text: "-" }];
const SAMPLE_ITEMS: SessionSnapshotItem[] = [{ type: "message", role: "user", compactionSummary: true, parts: SAMPLE_TEXT }, { type: "message", role: "user", parts: SAMPLE_TEXT },
  { type: "message", role: "assistant", parts: SAMPLE_TEXT }, { type: "message", role: "user", compactionSummary: true, parts: SAMPLE_TEXT }];

/**
 * Claude Code names no format version: its own records (of the newest version not above the one it runs now)
 * show the format written here while each field written here is still on its records of that kind, with the same kind of
 * value on at least one, and its newest file (`files` come newest first) has a version on each. A kind it wrote none of says
 * nothing; its own new fields change nothing (it adds some in most versions).
 */
export function claudeFieldMissing(files: readonly ClaudeRecord[][], cliVersion?: string): string | undefined {
  const own = files.flat();
  const order = (a: string, b: string) => b.localeCompare(a, undefined, { numeric: true });
  const version = own.map((record) => record.version).filter((value): value is string => typeof value === "string" && (!cliVersion || order(value, cliVersion) >= 0)).sort(order)[0];
  const samples = claudeSessionRecords(SAMPLE_ITEMS, { sessionId: "-", cwd: "-", version: "-", now: 0 });
  const unversioned = files[0]?.find((record) => typeof record.version !== "string" && samples.some((sample) => recordKind(sample) === recordKind(record)));
  if (unversioned) return `Claude Code writes its ${recordKind(unversioned)} records without version as the app writes it.`;
  for (const sample of samples) {
    const theirs = own.filter((record) => record.version === version && recordKind(record) === recordKind(sample));
    const missing = theirs.length > 0 ? fieldPaths(sample).find((field) => !theirs.some((record) => sameKind(valueAt(record, field), valueAt(sample, field), field))) : undefined;
    if (missing) return `Claude Code ${version} writes its ${recordKind(sample)} records without ${missing.join(".")} as the app writes it.`;
  }
  return undefined;
}

/** A compaction's records differ by what started it (only a manual one is marked isMeta). */
const recordKind = (record: ClaudeRecord): string =>
  [record.type, record.subtype, asRecord(record.compactMetadata)?.trigger, record.isCompactSummary === true ? "compact summary" : undefined].filter((part) => typeof part === "string").join(" ");

export function isImportedClaudeRecord(record: ClaudeRecord): boolean {
  return String(asRecord(record.message)?.id).startsWith(IMPORTED_REPLY_ID) || String(record.uuid).startsWith(IMPORTED_UUID_START);
}

function fieldPaths(record: ClaudeRecord, prefix: string[] = []): string[][] {
  return Object.entries(record).flatMap(([key, value]) => (isRecord(value) ? fieldPaths(value, [...prefix, key]) : [[...prefix, key]]));
}

function valueAt(record: ClaudeRecord, field: string[]): unknown {
  return field.reduce<unknown>((value, key) => asRecord(value)?.[key], record);
}

/** Null takes any kind; a message's content is its text or its blocks alike (Claude's API takes both). */
function sameKind(theirs: unknown, ours: unknown, field: string[]): boolean {
  const kind = (value: unknown) => (Array.isArray(value) || (typeof value === "string" && field[field.length - 1] === "content") ? "list" : typeof value);
  return theirs !== undefined && (theirs === null || ours === null || kind(theirs) === kind(ours));
}
