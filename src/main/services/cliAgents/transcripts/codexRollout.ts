import { readFile } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import type { SessionTransferBlock, SessionTransferBlockCode } from "../../../../shared/types";
import { codexHome } from "../../cliImport/codexAppProjects";
import { asRecord, findFileByNameMatch, stringField } from "../runs/records";

/**
 * What Codex's model holds of a thread, read from its rollout the way Codex
 * 0.177.4 replays it (docs/design/provider-switch/step0-codex.md, "Экспорт";
 * probes/codex/export-rollout.mjs): the `replacement_history` of the newest
 * `compacted` record, then every `response_item` after it in file order. Step 0
 * proved this byte for byte against the `input` Codex sent next. A rollback
 * and an older compaction without its history make Codex's replay differ from
 * that rule and leave no telling what the model holds: they block. A message
 * from another agent, a voice conversation's input and a record type Codex did
 * not have then stand among the entries as records of their own, for
 * codexItems.ts to carry as such.
 */
export type JsonRecord = Record<string, unknown>;

export interface CodexHistoryEntry {
  /** The Responses item as Codex stored it. */
  item: JsonRecord;
  /** The harness metadata stored with it (a result's own history limit). */
  metadata?: JsonRecord;
  /** Not a Responses item but a rollout record of this type: `item` is its payload. */
  record?: string;
}

export type CodexHistory =
  | { ok: true; entries: CodexHistoryEntry[]; model?: string; cliVersion?: string }
  | { ok: false; block: SessionTransferBlock };

/** A message from another agent, as a record of its own beside the items. */
export const CODEX_AGENT_MESSAGE_RECORD = "inter_agent_communication";
/** What was said in a voice conversation, kept as it ended. */
export const CODEX_VOICE_RECORD = "realtime_item";

/** Rollout record types of Codex 0.177.4 (codex-rs/history `RolloutItem`). */
const KNOWN_LINE_TYPES = new Set([
  "session_meta",
  "response_item",
  "event_msg",
  "turn_context",
  "world_state",
  "token_usage_record",
  "compacted",
  CODEX_AGENT_MESSAGE_RECORD,
  "inter_agent_communication_metadata",
  CODEX_VOICE_RECORD,
  "retained_context",
  "security_risk_score",
  "dynamic_tools_updated"
]);

const ROLLOUT_SEARCH_DEPTH = 6;
const THREAD_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z-]{7,}$/;

type Zstd = (buffer: Buffer, callback: (error: Error | null, result: Buffer) => void) => void;

export function codexBlock(code: SessionTransferBlockCode, detail?: string): { ok: false; block: SessionTransferBlock } {
  return { ok: false, block: detail ? { code, detail } : { code } };
}

/** `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<threadId>.jsonl`; a cold
 *  one is compressed to `.jsonl.zst` by Codex's background job. */
export async function findCodexRollout(env: NodeJS.ProcessEnv, threadId: string): Promise<string | undefined> {
  if (!THREAD_ID_PATTERN.test(threadId)) {
    return undefined;
  }
  const root = path.join(codexHome(env), "sessions");
  const named = (suffix: string) => (fileName: string): boolean =>
    fileName.startsWith("rollout-") && fileName.includes(threadId) && fileName.endsWith(suffix);
  return await findFileByNameMatch(root, named(".jsonl"), ROLLOUT_SEARCH_DEPTH)
    ?? await findFileByNameMatch(root, named(".jsonl.zst"), ROLLOUT_SEARCH_DEPTH);
}

/** The rollout's records; undefined when the file or any record cannot be read. */
export async function readCodexRolloutLines(file: string): Promise<JsonRecord[] | undefined> {
  let text: string;
  try {
    const raw = await readFile(file);
    text = (file.endsWith(".zst") ? await decompressZstd(raw) : raw).toString("utf8");
  } catch {
    return undefined;
  }
  const lines: JsonRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      const record = asRecord(JSON.parse(line) as unknown);
      if (!record) {
        return undefined;
      }
      lines.push(record);
    } catch {
      return undefined;
    }
  }
  return lines;
}

async function decompressZstd(raw: Buffer): Promise<Buffer> {
  const zstdDecompress = (zlib as unknown as { zstdDecompress?: Zstd }).zstdDecompress;
  if (!zstdDecompress) {
    throw new Error("This Node.js cannot read zstd");
  }
  return await new Promise<Buffer>((resolve, reject) => {
    zstdDecompress(raw, (error, result) => (error ? reject(error) : resolve(result)));
  });
}

export function codexModelHistory(lines: JsonRecord[]): CodexHistory {
  let baseIndex = -1;
  let base: CodexHistoryEntry[] = [];
  let model: string | undefined;
  let cliVersion: string | undefined;
  for (const [index, line] of lines.entries()) {
    if (line.type === "turn_context") {
      model = stringField(asRecord(line.payload) ?? {}, "model") ?? model;
    }
    if (line.type === "session_meta") {
      cliVersion = stringField(asRecord(line.payload) ?? {}, "cli_version") ?? cliVersion;
    }
    if (line.type !== "compacted") {
      continue;
    }
    const replacement = asRecord(line.payload)?.replacement_history;
    if (!Array.isArray(replacement)) {
      return codexBlock("unsupported-item", "The Codex session has an older kind of compaction.");
    }
    const entries = replacement.map(historyEntry);
    if (entries.some((entry) => !entry)) {
      return codexBlock("unreadable", "A Codex compaction record could not be read.");
    }
    baseIndex = index;
    base = entries as CodexHistoryEntry[];
  }
  const entries = [...base];
  for (const line of lines.slice(baseIndex + 1)) {
    const payload = asRecord(line.payload);
    switch (line.type) {
      case "response_item":
        if (!payload || typeof payload.type !== "string") {
          return codexBlock("unreadable", "A Codex session record could not be read.");
        }
        entries.push({ item: payload, metadata: asRecord(line.metadata) });
        break;
      case "event_msg":
        if (payload?.type === "thread_rolled_back") {
          return codexBlock("unsupported-item", "The Codex session was rolled back.");
        }
        break;
      case CODEX_AGENT_MESSAGE_RECORD:
        entries.push({ item: payload ?? {}, record: CODEX_AGENT_MESSAGE_RECORD });
        break;
      case CODEX_VOICE_RECORD:
        if (payload?.type === "session_input_saved" && payload.reason === "session_end") {
          entries.push({ item: payload, record: CODEX_VOICE_RECORD });
        }
        break;
      default:
        if (typeof line.type !== "string" || !KNOWN_LINE_TYPES.has(line.type)) {
          entries.push({ item: payload ?? line, record: typeof line.type === "string" ? line.type : "" });
        }
        break;
    }
  }
  return { ok: true, entries, model, cliVersion };
}

/** A `replacement_history` entry is an item or an `{ item, metadata }` envelope. */
function historyEntry(value: unknown): CodexHistoryEntry | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  if (typeof record.type === "string") {
    return { item: record };
  }
  const item = asRecord(record.item);
  return item && typeof item.type === "string" ? { item, metadata: asRecord(record.metadata) } : undefined;
}
