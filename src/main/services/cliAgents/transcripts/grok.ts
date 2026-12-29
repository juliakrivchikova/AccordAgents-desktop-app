import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { measureSnapshot } from "../../../../shared/sessionSnapshot";
import {
  SESSION_SNAPSHOT_FORMAT,
  type SessionExportResult,
  type SessionSnapshot,
  type SessionSnapshotItem,
  type SessionSnapshotPart,
  type SessionSnapshotReasoning
} from "../../../../shared/types";
import { asRecord, parseJsonRecord } from "../runs/records";
import { newestFiles } from "./ownRecords";
import { blocked, exportBlock, type TranscriptAdapter, type TranscriptExportInput, type TranscriptImportInput, type TranscriptImportResult, type TranscriptLocation } from "./types";
import { recordWords, UncarriedParts } from "./uncarried";

/**
 * Grok Build keeps a session in `<GROK_HOME>/sessions/<cwd, percent-encoded>/<id>/`
 * (docs/design/provider-switch/step0-grok.md). Its `chat_history.jsonl` is
 * what Grok sends the model, one entry per line, compared item by item with
 * the requests Grok 1.0.112 sent: `system`, `user` (text and inline data-URL
 * pictures; Grok's own entries carry a `synthetic_reason`), `reasoning`
 * (encrypted, before the answer it belongs to), `assistant` (its text, sent
 * only when not empty, then its tool calls) and `tool_result` (one string,
 * then the result's pictures in `images`, which the model gets after it; no
 * error flag, Grok writes failures as text). A compaction rewrites the file to
 * what the model keeps, so the file is read as it is now; `updates.jsonl` is
 * only what ACP replays to a client.
 *
 * Grok has no import: a session is written as these files and taken with ACP
 * `session/resume` (step 0, variant A, with the same rules as
 * `probes/grok/grok_session.py import`).
 */

/** Grok's cap on one request body, in bytes (`max_request_bytes`, 50 MiB for
 *  its responses backend). Over it Grok silently swaps older pictures for a
 *  placeholder text while its record keeps them (step 0, stage 4): a session
 *  that needs more does not move to or from Grok whole. */
export const GROK_MAX_REQUEST_BYTES = 50 * 1024 * 1024;

/** Bytes of that cap kept for what Grok sends besides the history: its system
 *  prompt, tools and skills, tens of thousands of tokens in step 0. */
export const GROK_REQUEST_RESERVE_BYTES = 1024 * 1024;

/** The pictures Grok sends its model as they are (step 0). It drops a GIF from
 *  its record: a user's message then says "[image removed — invalid data]", a
 *  tool's result says nothing. (Reading one itself, Grok keeps it as a PNG.) */
export const GROK_PICTURE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/jpg", "image/webp"];

const CHAT_FORMAT_VERSION = 1;
/** Grok's last written sessions of its own whose summaries are read for its format. */
const OWN_SUMMARIES = 20;
const HISTORY_FILE = "chat_history.jsonl";
const UPDATES_FILE = "updates.jsonl";
const SUMMARY_FILE = "summary.json";
const IMPORTED_MODEL_ID = "imported";
const IMPORT_FALLBACK_MODEL = "grok-4.7";
const IMPORT_TITLE = "Session moved into Grok by AccordAgents";
const COMPACTION_REASON = "compaction_meta";
const USER_INFO_TAG = "<user_info>";
/** Grok's own user entries, all sent to the model as user messages (step 0). */
const KNOWN_SYNTHETIC_REASONS = new Set(["system_reminder", "interjection", COMPACTION_REASON]);
/** Said before the message that followed a turn stopped midway (`prior_turn_interrupt`). */
const STOPPED_TURN = "The turn before this message was stopped before it finished";
const DATA_URL = /^data:([^;,]+);base64,(.*)$/s;

type GrokImagePart = { type: "image"; url: string };
type GrokUserPart = { type: "text"; text: string } | GrokImagePart;
type ImagePart = Extract<SessionSnapshotPart, { type: "image" }>;

interface GrokToolCall {
  id: string;
  name: string;
  arguments: string;
}

interface GrokAssistantEntry {
  type: "assistant";
  content: string;
  tool_calls?: GrokToolCall[];
  model_id: string;
}

type GrokEntry =
  | { type: "user"; content: GrokUserPart[]; prompt_index: number }
  | { type: "user"; content: GrokUserPart[]; synthetic_reason: typeof COMPACTION_REASON }
  | GrokAssistantEntry
  | { type: "tool_result"; tool_call_id: string; content: string; images?: GrokImagePart[] }
  | { type: "reasoning"; [field: string]: unknown };

/** The folder Grok names after a cwd: every byte but A-Z a-z 0-9 - . _ ~
 *  percent-encoded (Python's `quote(cwd, safe="")`, as step 0 found it). */
export function grokCwdFolder(cwd: string): string {
  return encodeURIComponent(cwd).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Grok's home as the member's Grok finds it: `GROK_HOME`, else `.grok` in
 *  the member's HOME (grokModels' grokHome reads the app's own home instead). */
function grokHome(env: NodeJS.ProcessEnv): string {
  return env.GROK_HOME?.trim() || path.join(env.HOME?.trim() || homedir(), ".grok");
}

function grokSessionFolder(env: NodeJS.ProcessEnv, cwd: string, sessionId: string): string {
  return path.join(grokHome(env), "sessions", grokCwdFolder(cwd), sessionId);
}

/** Grok's session ids are UUIDs: anything that is not one folder name is refused. */
function isSessionFolderName(sessionId: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(sessionId);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** Whether Grok would drop pictures from a request whose history takes `historyBytes`. */
function overRequestCap(historyBytes: number): boolean {
  return historyBytes + GROK_REQUEST_RESERVE_BYTES > GROK_MAX_REQUEST_BYTES;
}

/** Whether Grok, given this snapshot, would send it without some of its
 *  pictures (GROK_MAX_REQUEST_BYTES, GROK_PICTURE_TYPES): the switch does not
 *  offer Grok then. */
export function grokDropsPictures(snapshot: SessionSnapshot): boolean {
  const { images, imageTypes } = measureSnapshot(snapshot);
  if (imageTypes.some((type) => !GROK_PICTURE_TYPES.includes(type))) return true;
  return images > 0 && overRequestCap(Buffer.byteLength(JSON.stringify(snapshot.items)));
}

async function exportGrokSession(input: TranscriptExportInput): Promise<SessionExportResult> {
  try {
    const { folder, history } = await readSessionHistory(input);
    const summary = await readSessionSummary(folder);
    const uncarried = new UncarriedParts("Grok", input.inserts, input.cliVersion);
    const items = uncarried.settled(historyItems(history, uncarried));
    if (overRequestCap(Buffer.byteLength(history)) && items.some(hasPicture)) {
      blocked("truncated-result", "Grok sends this session without some of its pictures: it is over Grok's 50 MiB request cap.");
    }
    const model = typeof summary?.current_model_id === "string" ? summary.current_model_id : undefined;
    const snapshot: SessionSnapshot = {
      format: SESSION_SNAPSHOT_FORMAT,
      source: {
        kind: "grok-cli",
        sessionId: input.sessionId,
        ...(model ? { model } : {}),
        ...(input.cliVersion ? { cliVersion: input.cliVersion } : {})
      },
      items
    };
    return { ok: true, snapshot, ...uncarried.found() };
  } catch (error) {
    return exportBlock(error);
  }
}

async function readSessionHistory(location: TranscriptLocation): Promise<{ folder: string; history: string }> {
  if (!isSessionFolderName(location.sessionId)) blocked("session-missing", "The member's Grok session id is not one Grok makes.");
  for (const cwd of [location.cwd, ...(location.extraCwds ?? [])]) {
    const folder = grokSessionFolder(location.env, cwd, location.sessionId);
    try {
      return { folder, history: await readFile(path.join(folder, HISTORY_FILE), "utf8") };
    } catch (error) {
      if (errorCode(error) !== "ENOENT") blocked("unreadable", "Grok's record of the session could not be read.");
    }
  }
  blocked("session-missing", "Grok keeps no record of this session for the member's folder.");
}

async function readSessionSummary(folder: string): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await readFile(path.join(folder, SUMMARY_FILE), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    blocked("unreadable", "Grok's summary of the session could not be read.");
  }
  const summary = parseJsonRecord(text);
  if (!summary) blocked("unreadable", "Grok's summary of the session is not in the form Grok writes.");
  const version = summary.chat_format_version;
  if (version !== undefined && version !== CHAT_FORMAT_VERSION) {
    blocked("unreadable", `Grok keeps this session in record format ${typeof version === "number" ? version : "unknown"}, not ${CHAT_FORMAT_VERSION}.`);
  }
  return summary;
}

/** Every entry the model is sent, in order. Grok's `system` entry is left
 *  out: on `session/resume` Grok writes its own again (step 0, variant A),
 *  without the member's rules. Its `<user_info>` and reminders stay: they are
 *  user messages the model holds, and a resume does not make `<user_info>`
 *  again (Grok adds it only on a fresh session's first turn). What is of a
 *  kind not known here goes as `uncarried` says (uncarried.ts). */
function historyItems(history: string, uncarried: UncarriedParts): SessionSnapshotItem[] {
  const items: SessionSnapshotItem[] = [];
  for (const [index, line] of history.split("\n").entries()) {
    if (!line.trim()) continue;
    const entry = parseJsonRecord(line);
    if (!entry) blocked("unreadable", "A line of Grok's session record is not a record.");
    items.push(...entryItems(entry, `entry:${index}`, uncarried));
  }
  return items;
}

function entryItems(entry: Record<string, unknown>, id: string, uncarried: UncarriedParts): SessionSnapshotItem[] {
  switch (entry.type) {
    case "system":
      return [];
    case "user":
      return userMessages(entry, id, uncarried);
    case "reasoning":
      return [{ type: "reasoning", provider: "grok-cli", native: entry }];
    case "assistant":
      return assistantItems(entry, id, uncarried);
    case "tool_result":
      return [toolResult(entry, id, uncarried)];
    default:
      return uncarried.unknownItem("entry", entry.type, id, entry);
  }
}

function userMessages(entry: Record<string, unknown>, id: string, uncarried: UncarriedParts): SessionSnapshotItem[] {
  if (!Array.isArray(entry.content)) blocked("unreadable", "A user entry of Grok's session record has no parts.");
  const reason = entry.synthetic_reason ?? undefined;
  if (reason !== undefined && !(typeof reason === "string" && KNOWN_SYNTHETIC_REASONS.has(reason))) {
    return uncarried.unknownItem("reason", reason, id, entry.content);
  }
  const parts = entry.content.flatMap((value, index) => contentParts(value, `${id}#${index}`, uncarried));
  // What Grok says to its model of a turn stopped midway is not in its record.
  const stopped = entry.prior_turn_interrupt ? uncarried.message(uncarried.part("note", `${id}:stopped`, STOPPED_TURN)) : [];
  if (parts.length === 0) return stopped;
  if (reason === COMPACTION_REASON && !isUserInfo(parts)) return [...stopped, { type: "message", role: "user", parts, compactionSummary: true }];
  return [...stopped, { type: "message", role: "user", parts }];
}

function contentParts(value: unknown, id: string, uncarried: UncarriedParts): SessionSnapshotPart[] {
  const part = asRecord(value);
  if (part?.type === "text" && typeof part.text === "string") return [{ type: "text", text: part.text }];
  if (part?.type !== "image") return uncarried.unknownPart("part", part?.type, id, value);
  const picture = typeof part.url === "string" ? DATA_URL.exec(part.url) : null;
  return picture ? [{ type: "image", mimeType: picture[1], dataBase64: picture[2] }] : uncarried.attachment(id, "An attachment (image)", recordWords(part));
}

/** Grok's environment message (its folder, system, date, the user's rules
 *  files): marked as a compaction's when a compaction wrote it again, though
 *  it is not the compaction's summary. */
function isUserInfo(parts: SessionSnapshotPart[]): boolean {
  const first = parts[0];
  return first?.type === "text" && first.text.trimStart().startsWith(USER_INFO_TAG);
}

function assistantItems(entry: Record<string, unknown>, id: string, uncarried: UncarriedParts): SessionSnapshotItem[] {
  const items: SessionSnapshotItem[] = [];
  const content = entry.content ?? "";
  if (typeof content !== "string") items.push(...uncarried.unknownItem("reply", typeof content, id, content));
  else if (content !== "") items.push({ type: "message", role: "assistant", parts: [{ type: "text", text: content }] });
  const calls = entry.tool_calls ?? [];
  if (!Array.isArray(calls)) blocked("unreadable", "An assistant entry of Grok's session record has unreadable tool calls.");
  for (const value of calls) {
    const call = parseToolCall(value);
    items.push({ type: "tool_call", id: call.id, name: call.name, arguments: call.arguments });
  }
  return items;
}

function parseToolCall(value: unknown): GrokToolCall {
  const call = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const { id, name, arguments: text } = call;
  if (typeof id !== "string" || typeof name !== "string" || typeof text !== "string") {
    blocked("unreadable", "A tool call in Grok's session record could not be read.");
  }
  return { id, name, arguments: text };
}

function toolResult(entry: Record<string, unknown>, id: string, uncarried: UncarriedParts): SessionSnapshotItem {
  const { tool_call_id: callId, content } = entry;
  if (typeof callId !== "string") blocked("unreadable", "A tool result in Grok's session record names no call.");
  const pictures = resultPictures(entry.images ?? [], `${id}:images`, uncarried);
  const words: SessionSnapshotPart[] = typeof content === "string" ? [{ type: "text", text: content }] : uncarried.unknownPart("result", typeof content, id, content);
  // Empty words stand for a result of pictures alone; a result with neither reads as it always did (the fingerprint of a move made before must still match).
  return { type: "tool_result", callId, content: content === "" && pictures.length > 0 ? pictures : [...words, ...pictures] };
}

function resultPictures(images: unknown, id: string, uncarried: UncarriedParts): SessionSnapshotPart[] {
  if (!Array.isArray(images)) return uncarried.unknownPart("images", typeof images, id, images);
  return images.flatMap((value, index) => contentParts(value, `${id}#${index}`, uncarried));
}

function isPicture(part: SessionSnapshotPart): part is ImagePart {
  return part.type === "image";
}

function hasPicture(item: SessionSnapshotItem): boolean {
  return (item.type === "message" && item.parts.some(isPicture)) || (item.type === "tool_result" && item.content.some(isPicture));
}

/**
 * A new Grok session holding exactly the snapshot's items. Roles and links
 * map one to one: a user message is a prompt (a compaction's summary is
 * written as Grok writes its own, `compaction_meta`), an assistant message
 * opens an assistant entry and the tool calls right after it join that
 * entry, each result names its call's own id. Grok keeps no error flag on a
 * result (the text says it, as Grok's own do), one string per assistant
 * message, and one string per result with its pictures after it. Only Grok's
 * own reasoning is taken, as it was.
 */
async function importGrokSession(input: TranscriptImportInput): Promise<TranscriptImportResult> {
  if (grokDropsPictures(input.snapshot)) throw new Error("Grok would send this session without some of its pictures: they are over its 50 MiB request cap, or of a type it drops.");
  const entries = historyEntries(input.snapshot.items);
  const sessionId = randomUUID();
  const home = grokHome(input.env);
  const folder = grokSessionFolder(input.env, input.cwd, sessionId);
  await mkdir(path.dirname(folder), { recursive: true });
  await mkdir(folder);
  try {
    await writeFile(path.join(folder, HISTORY_FILE), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
    await writeFile(path.join(folder, UPDATES_FILE), "");
    await writeFile(path.join(folder, SUMMARY_FILE), JSON.stringify(sessionSummary(sessionId, input, home, entries.length), null, 2));
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
  return { sessionId };
}

function historyEntries(items: SessionSnapshotItem[]): GrokEntry[] {
  const entries: GrokEntry[] = [];
  let promptIndex = 0;
  for (const item of items) {
    switch (item.type) {
      case "message": {
        if (item.role === "assistant") {
          entries.push({ type: "assistant", content: replyText(item.parts), model_id: IMPORTED_MODEL_ID });
          break;
        }
        const content = item.parts.map(grokUserPart);
        entries.push(item.compactionSummary ? { type: "user", content, synthetic_reason: COMPACTION_REASON } : { type: "user", content, prompt_index: promptIndex++ });
        break;
      }
      case "reasoning":
        entries.push(ownReasoning(item));
        break;
      case "tool_call":
        addToolCall(entries, { id: item.id, name: item.name, arguments: item.arguments });
        break;
      case "tool_result":
        entries.push(resultEntry(item));
        break;
    }
  }
  return entries;
}

function grokUserPart(part: SessionSnapshotPart): GrokUserPart {
  return part.type === "text" ? { type: "text", text: part.text } : grokPicture(part);
}

function grokPicture(part: ImagePart): GrokImagePart {
  return { type: "image", url: `data:${part.mimeType};base64,${part.dataBase64}` };
}

function resultEntry({ callId, content }: Extract<SessionSnapshotItem, { type: "tool_result" }>): GrokEntry {
  const images = content.filter(isPicture).map(grokPicture);
  const text = content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  return { type: "tool_result", tool_call_id: callId, content: text, ...(images.length > 0 ? { images } : {}) };
}

function replyText(parts: SessionSnapshotPart[]): string {
  return parts
    .map((part) => {
      if (part.type !== "text") throw new Error("Grok keeps no picture in an assistant message.");
      return part.text;
    })
    .join("");
}

function ownReasoning(item: SessionSnapshotReasoning): GrokEntry {
  if (item.provider !== "grok-cli") throw new Error("Grok cannot take reasoning another provider wrote.");
  const native = item.native;
  if (typeof native !== "object" || native === null || (native as { type?: unknown }).type !== "reasoning") {
    throw new Error("Grok's own reasoning is not in the form Grok keeps it.");
  }
  return native as GrokEntry;
}

function addToolCall(entries: GrokEntry[], call: GrokToolCall): void {
  const last = entries[entries.length - 1];
  if (last?.type === "assistant") {
    last.tool_calls = [...(last.tool_calls ?? []), call];
    return;
  }
  entries.push({ type: "assistant", content: "", tool_calls: [call], model_id: IMPORTED_MODEL_ID });
}

function sessionSummary(sessionId: string, input: TranscriptImportInput, home: string, entries: number): Record<string, unknown> {
  const stamp = new Date().toISOString();
  return {
    info: { id: sessionId, cwd: input.cwd },
    session_summary: IMPORT_TITLE,
    created_at: stamp,
    updated_at: stamp,
    num_messages: 0,
    num_chat_messages: entries,
    current_model_id: input.model ?? IMPORT_FALLBACK_MODEL,
    chat_format_version: CHAT_FORMAT_VERSION,
    grok_home: home,
    last_active_at: stamp,
    generated_title: IMPORT_TITLE
  };
}

/** Grok numbers its record format in each session's summary: of its last written sessions, the one made last says it (one it
 *  resumes keeps its own), the app's imports left out. */
async function grokFormatChanged(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const own: Record<string, unknown>[] = [];
  for (const file of await newestFiles(path.join(grokHome(env), "sessions"), 2, (name) => name === SUMMARY_FILE)) {
    const summary = own.length < OWN_SUMMARIES ? parseJsonRecord(await readFile(file, "utf8").catch(() => "")) : undefined;
    if (summary && summary.generated_title !== IMPORT_TITLE) own.push(summary);
  }
  const made = (summary: Record<string, unknown>) => Date.parse(String(summary.created_at)) || 0;
  const [newest] = own.sort((a, b) => made(b) - made(a));
  const version = newest?.chat_format_version;
  return !newest || version === CHAT_FORMAT_VERSION ? undefined : `Grok keeps its sessions in record format ${JSON.stringify(version ?? null)}, not ${CHAT_FORMAT_VERSION}.`;
}

async function discardGrokSession(location: TranscriptLocation): Promise<void> {
  if (!isSessionFolderName(location.sessionId)) throw new Error("Refusing to remove a Grok session folder whose name Grok does not make.");
  await rm(grokSessionFolder(location.env, location.cwd, location.sessionId), { recursive: true, force: true });
}

export const grokTranscriptAdapter: TranscriptAdapter = {
  kind: "grok-cli",
  formatChanged: grokFormatChanged,
  exportSession: exportGrokSession,
  importSession: importGrokSession,
  discardSession: discardGrokSession
};
