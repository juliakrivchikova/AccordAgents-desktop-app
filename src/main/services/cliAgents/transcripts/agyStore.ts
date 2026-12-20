import { createHash } from "node:crypto";
import { open, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runCommand } from "../../command";
import { geminiUserSettingsPath } from "../../geminiExec";
import { newestFiles } from "./ownRecords";

/**
 * agy's own store, as agy 1.6.0 keeps it (step0-antigravity.md section 3):
 * one SQLite file per conversation in `conversations/<id>.db` (steps,
 * generations, trajectory and executor metadata), a summaries database
 * beside it, and `brain/<id>/` for files agy writes while it runs. Read and
 * written through the `sqlite3` CLI, as the app reads agy's summaries
 * (cliImport/agyThreads.ts): no native binding.
 */

export const AGY_CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SQLITE_TIMEOUT_MS = 120_000;
/** A read of step payloads asks for at most about this many bytes at once (hex doubles them). */
const STEP_BATCH_BYTES = 16 * 1024 * 1024;
/** Generation records read at once, newest first: only the latest keeps the
 *  whole model input, the older ones keep its usage only (step 0). */
const GENERATION_BATCH_ROWS = 16;
/** Conversations tried, newest first, for one whose record format a new one is made in (the app's imports are not counted). */
const TEMPLATE_CANDIDATES = 10;
const IMPORTING_SUFFIX = ".importing";
/** The database header's application id an import sets ("AAG1"; agy leaves it 0): its record format is the app's copy, not agy's own. */
const IMPORT_APPLICATION_ID = 0x41414731;

export interface AgyStepRow {
  idx: number;
  stepType: number;
  status: number;
  stepFormat: number;
  payload: Buffer;
}

/** How agy 1.6.0 lays out a conversation's database, read from one agy itself wrote. */
export interface AgyStoreFormat {
  /** Its schema, as `sqlite_master` keeps it, in the order it was made. */
  statements: string[];
  userVersion: number;
  pageSize: number;
  autoVacuum: number;
  trajectoryType: number;
  trajectorySource: number;
}

export interface NewConversationRows {
  conversationId: string;
  trajectoryId: string;
  trajectoryMetadata: Buffer;
  steps: Array<{ type: number; status: number; metadata: Buffer; error?: Buffer; payload: Buffer }>;
}

/** agy's folder in the member's HOME (`~/.gemini/antigravity-cli`). */
export function agyFolder(env: NodeJS.ProcessEnv): string {
  return path.dirname(geminiUserSettingsPath(env.HOME?.trim() || homedir()));
}

export function conversationsFolder(env: NodeJS.ProcessEnv): string {
  return path.join(agyFolder(env), "conversations");
}

export function conversationDatabase(env: NodeJS.ProcessEnv, conversationId: string): string {
  return path.join(conversationsFolder(env), `${conversationId}.db`);
}

export async function isFile(file: string): Promise<boolean> {
  return (await stat(file).catch(() => undefined))?.isFile() === true;
}

async function sqliteRows<Row>(sqlite: string, source: string[], sql: string): Promise<Row[]> {
  const { stdout } = await runCommand(sqlite, ["-batch", "-bail", "-json", "-cmd", ".timeout 5000", ...source], {
    input: sql,
    timeoutMs: SQLITE_TIMEOUT_MS,
    primeLoginShellEnv: false
  });
  // No rows print nothing.
  return stdout.trim() ? JSON.parse(stdout) as Row[] : [];
}

/** A database agy may hold open, read only. agy keeps it in WAL mode and
 *  deletes the WAL when it closes; read only, SQLite cannot open a WAL
 *  database without one, and with none there is nothing outside the file. */
async function readOnlySource(database: string): Promise<string[]> {
  return await isFile(`${database}-wal`) ? ["-readonly", database] : [`${pathToFileURL(database).href}?mode=ro&immutable=1`];
}

/** Every step of a conversation, in agy's order, its payload read in batches. */
export async function readSteps(sqlite: string, database: string): Promise<AgyStepRow[]> {
  const source = await readOnlySource(database);
  const heads = await sqliteRows<{ idx: number; step_type: number; status: number; step_format: number; size: number }>(sqlite, source,
    "select idx, step_type, status, step_format, coalesce(length(step_payload), 0) as size from steps order by idx;");
  const payloads = new Map<number, Buffer>();
  let start = 0;
  while (start < heads.length) {
    let end = start;
    let bytes = 0;
    while (end < heads.length && (end === start || bytes + heads[end].size <= STEP_BATCH_BYTES)) bytes += heads[end++].size;
    const rows = await sqliteRows<{ idx: number; payload: string }>(sqlite, source,
      `select idx, hex(step_payload) as payload from steps where idx >= ${heads[start].idx} and idx <= ${heads[end - 1].idx} order by idx;`);
    for (const row of rows) payloads.set(row.idx, Buffer.from(row.payload ?? "", "hex"));
    start = end;
  }
  return heads.map((head) => {
    const payload = payloads.get(head.idx);
    if (!payload) throw new Error("A step of the conversation changed while it was read.");
    return { idx: head.idx, stepType: head.step_type, status: head.status, stepFormat: head.step_format, payload };
  });
}

/** The newest generation record `accept` takes, newest first (agy keeps the
 *  whole model input only in its latest one, step 0). */
export async function findLatestGeneration<T>(sqlite: string, database: string, accept: (data: Buffer) => T | undefined): Promise<T | undefined> {
  const source = await readOnlySource(database);
  const indices = (await sqliteRows<{ idx: number }>(sqlite, source, "select idx from gen_metadata order by idx desc;")).map((row) => row.idx);
  for (let start = 0; start < indices.length; start += GENERATION_BATCH_ROWS) {
    const batch = indices.slice(start, start + GENERATION_BATCH_ROWS);
    const rows = await sqliteRows<{ data: string | null }>(sqlite, source,
      `select hex(data) as data from gen_metadata where idx in (${batch.join(", ")}) order by idx desc;`);
    for (const row of rows) {
      const accepted = accept(Buffer.from(row.data ?? "", "hex"));
      if (accepted !== undefined) return accepted;
    }
  }
  return undefined;
}

/** The record format of the newest conversation agy wrote here that is its
 *  own (no parent: not a subagent's; not an import). A new conversation is made in exactly
 *  this format: agy 1.6.0 makes its `steps` table through its ORM, so the
 *  schema is taken from agy's own files, never written from memory. */
export async function readStoreFormat(sqlite: string, env: NodeJS.ProcessEnv): Promise<AgyStoreFormat> {
  for await (const { layout, source } of agyConversations(sqlite, env)) {
    const tables = new Set(layout.statements.map((sql) => /^CREATE TABLE (?:IF NOT EXISTS )?[`"]?(\w+)/i.exec(sql)?.[1]?.toLowerCase()));
    if (!["steps", "trajectory_meta", "trajectory_metadata_blob", "parent_references"].every((table) => tables.has(table))) continue;
    const [row] = await sqliteRows<{ trajectory_type: number | null; source: number | null; parents: number }>(sqlite, source, "select (select trajectory_type from trajectory_meta limit 1) as trajectory_type, " +
      "(select source from trajectory_meta limit 1) as source, (select count(*) from parent_references) as parents;").catch(() => []);
    if (row && row.trajectory_type !== null && row.parents === 0) return { ...layout, trajectoryType: row.trajectory_type, trajectorySource: row.source ?? 0 };
  }
  throw new Error("Antigravity has no conversation of its own on this computer to take its record format from.");
}

/** The layouts of agy's `count` newest conversations but imports (a subagent's and an empty one have it too), however they are laid out. */
export async function newestStoreLayouts(sqlite: string, env: NodeJS.ProcessEnv, count: number): Promise<AgyStoreLayout[]> {
  const layouts: AgyStoreLayout[] = [];
  for await (const { layout } of agyConversations(sqlite, env)) if (layouts.push(layout) === count) break;
  return layouts;
}

/** What says agy's database layout: its schema and its version (`user_version`). */
export function storeFormatFingerprint(format: AgyStoreLayout): string {
  return createHash("sha256").update(JSON.stringify([format.userVersion, format.statements])).digest("hex");
}

export type AgyStoreLayout = Pick<AgyStoreFormat, "statements" | "userVersion" | "pageSize" | "autoVacuum">;

/** agy's conversations, last made first (an old one it resumes keeps the layout it was made in), but the app's imports and
 *  any still being made: each with its layout. */
async function* agyConversations(sqlite: string, env: NodeJS.ProcessEnv): AsyncGenerator<{ layout: AgyStoreLayout; source: string[] }> {
  const accept = (name: string) => name.endsWith(".db") && AGY_CONVERSATION_ID.test(name.slice(0, -3));
  let tried = 0;
  for (const file of await newestFiles(conversationsFolder(env), 0, accept, "made")) {
    if (tried === TEMPLATE_CANDIDATES) return;
    if (await isImportDatabase(file)) continue;
    tried += 1;
    const source = await readOnlySource(file);
    const [row] = await sqliteRows<{ user_version: number; page_size: number; auto_vacuum: number; statements: string }>(sqlite, source, [
      "select (select user_version from pragma_user_version) as user_version,",
      "(select page_size from pragma_page_size) as page_size, (select auto_vacuum from pragma_auto_vacuum) as auto_vacuum,",
      "(select json_group_array(sql) from (select sql from sqlite_master where sql is not null and name not like 'sqlite\\_%' escape '\\' order by rowid)) as statements;"
    ].join(" ")).catch(() => []);
    if (row && row.statements !== "[]") yield { source, layout: { statements: JSON.parse(row.statements) as string[], userVersion: row.user_version, pageSize: row.page_size, autoVacuum: row.auto_vacuum } };
  }
}

/** An import's mark, read from the database header (SQLite keeps the application id at byte 68) without starting sqlite3. */
async function isImportDatabase(file: string): Promise<boolean> {
  const handle = await open(file, "r").catch(() => undefined);
  const header = Buffer.alloc(4);
  await handle?.read(header, 0, header.length, 68).finally(() => handle.close()).catch(() => undefined);
  return !handle || header.readUInt32BE(0) === IMPORT_APPLICATION_ID;
}

function sqlBlob(bytes: Buffer | undefined): string {
  return bytes ? `X'${bytes.toString("hex")}'` : "NULL";
}

/** The SQL that makes a new conversation's database: agy's schema, then its
 *  trajectory, its metadata and its steps (columns as agy 1.6.0 writes them,
 *  probes/antigravity/buildImportedConversation.py). */
function newConversationScript(format: AgyStoreFormat, rows: NewConversationRows): string {
  const lines = [
    `PRAGMA page_size = ${format.pageSize};`,
    `PRAGMA auto_vacuum = ${format.autoVacuum};`,
    ...format.statements.map((sql) => `${sql};`),
    `PRAGMA user_version = ${format.userVersion};`,
    `PRAGMA application_id = ${IMPORT_APPLICATION_ID};`,
    "BEGIN;",
    "INSERT INTO trajectory_meta (trajectory_id, cascade_id, trajectory_type, source) " +
      `VALUES ('${rows.trajectoryId}', '${rows.conversationId}', ${format.trajectoryType}, ${format.trajectorySource});`,
    `INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ${sqlBlob(rows.trajectoryMetadata)});`,
    ...rows.steps.map((step, index) =>
      "INSERT INTO steps (idx, step_type, status, has_subtrajectory, metadata, error_details, permissions, task_details, render_info, step_payload, step_format) " +
      `VALUES (${index}, ${step.type}, ${step.status}, 0, ${sqlBlob(step.metadata)}, ${sqlBlob(step.error)}, NULL, NULL, NULL, ${sqlBlob(step.payload)}, 0);`),
    "COMMIT;"
  ];
  return `${lines.join("\n")}\n`;
}

/** Writes the conversation beside agy's others under a name agy does not
 *  read, and gives it its own name only once it is whole. */
export async function writeNewConversation(sqlite: string, env: NodeJS.ProcessEnv, format: AgyStoreFormat, rows: NewConversationRows): Promise<void> {
  if (!AGY_CONVERSATION_ID.test(rows.conversationId)) throw new Error("A new Antigravity conversation needs an id agy makes.");
  const target = conversationDatabase(env, rows.conversationId);
  const importing = importingDatabase(env, rows.conversationId);
  if (await isFile(target)) throw new Error("Antigravity already has a conversation with the new id.");
  await removeDatabaseFiles(importing);
  try {
    await runCommand(sqlite, ["-batch", "-bail", importing], {
      input: newConversationScript(format, rows),
      timeoutMs: SQLITE_TIMEOUT_MS,
      primeLoginShellEnv: false
    });
    await rename(importing, target);
  } catch (error) {
    await removeDatabaseFiles(importing);
    throw error;
  }
}

function importingDatabase(env: NodeJS.ProcessEnv, conversationId: string): string {
  return path.join(conversationsFolder(env), `.${conversationId}.db${IMPORTING_SUFFIX}`);
}

async function removeDatabaseFiles(database: string): Promise<void> {
  await Promise.all(["", "-wal", "-shm", "-journal"].map((suffix) => rm(`${database}${suffix}`, { force: true })));
}

/** Removes a conversation an import made: its database, what agy wrote for
 *  it in `brain/`, and its rows in agy's summaries. Idempotent. */
export async function removeConversation(sqlite: string, env: NodeJS.ProcessEnv, conversationId: string): Promise<void> {
  if (!AGY_CONVERSATION_ID.test(conversationId)) throw new Error("Refusing to remove an Antigravity conversation whose id agy does not make.");
  await removeDatabaseFiles(conversationDatabase(env, conversationId));
  await removeDatabaseFiles(importingDatabase(env, conversationId));
  await rm(path.join(agyFolder(env), "brain", conversationId), { recursive: true, force: true });
  await removeSummaryRows(sqlite, path.join(agyFolder(env), "conversation_summaries.db"), conversationId);
}

/** agy's summaries keep a row, a parent link and search chunks per
 *  conversation (its schema in the agy 1.6.0 binary); a row left without its
 *  conversation is one agy tolerates (agyThreads.ts), so the search chunks,
 *  which need SQLite's FTS5, are removed where the sqlite3 CLI has it. */
async function removeSummaryRows(sqlite: string, database: string, conversationId: string): Promise<void> {
  if (!await isFile(database)) return;
  const tables = new Set((await sqliteRows<{ name: string }>(sqlite, [database], "select name from sqlite_master where type = 'table';")).map((row) => row.name));
  const id = `'${conversationId}'`;
  const statements = [
    ...(tables.has("conversation_summaries") ? [`delete from conversation_summaries where conversation_id = ${id};`] : []),
    ...(tables.has("conversation_parents") ? [`delete from conversation_parents where conversation_id = ${id};`] : [])
  ];
  if (statements.length > 0) await sqliteRows(sqlite, [database], statements.join("\n"));
  if (tables.has("conversations_fts")) {
    await sqliteRows(sqlite, [database], `delete from conversations_fts where conversation_id = ${id};`).catch(() => undefined);
  }
}
