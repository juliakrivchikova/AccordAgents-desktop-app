import { SESSION_SNAPSHOT_FORMAT, type SessionExportResult, type SessionSnapshot } from "../../../../shared/types";
import { decodeSteps, generationWithInput, snapshotItems, type AgyGeneration, type AgyStep } from "./agyExport";
import { conversationRows, newImportIdentity } from "./agyImport";
import {
  AGY_CONVERSATION_ID, conversationDatabase, findLatestGeneration, isFile, newestStoreLayouts, readSteps, readStoreFormat, removeConversation, storeFormatFingerprint, writeNewConversation,
  type AgyStoreLayout
} from "./agyStore";
import {
  blocked, exportBlock, RecordBlock, type TranscriptAdapter, type TranscriptExportInput, type TranscriptImportInput, type TranscriptImportResult, type TranscriptLocation
} from "./types";
import { UncarriedParts } from "./uncarried";

/**
 * Antigravity (`agy`, both its ACP mode and its print mode on a Gemini API
 * key, which keep one conversation store): a member's conversation is read
 * from agy's own SQLite record of it and a new one is written there
 * (docs/design/provider-switch/step0-antigravity.md). agy has no import of
 * its own; a conversation written into its store is taken by `agy --print
 * --conversation <id>` and by ACP `session/load` (step 0), so it is written
 * only while agy's own conversations have the layout checked then.
 */

/** agy cuts a tool's output to this many characters (its start and end) when
 *  it runs the tool; the full text stays in `brain/<id>/.system_generated/
 *  steps/N/output.txt` and the conversation keeps, and the model gets, the cut
 *  text (step 0, 07-print-big-output.sh: 760 KB of output became 10,240).
 *  It is applied to live tool runs. A result an import writes is not run,
 *  and step 0 imported only short results, so whether agy also cuts a longer
 *  imported result when it builds a request was not checked: until it is, a
 *  result longer than this may reach agy's model cut, and agy is no target
 *  for it. Measured on ASCII output, where characters and UTF-8 bytes are
 *  the same: comparing a result's UTF-8 bytes with it stays on the safe side. */
export const AGY_TOOL_OUTPUT_LIMIT_CHARS = 10_240;

/** agy's database layout as step 0 checked it with agy 1.6.0 (the same in 1.6.1), as `storeFormatFingerprint` takes it. */
const AGY_STORE_FORMAT = "65930300de10d6ab89de64901f5c2ea76ddb7a2ed6bb0a86b613dd403df40ba8";

export interface AgyTranscriptOptions {
  /** The sqlite3 CLI to read and write agy's store with (the app's bundled one on Windows). */
  sqliteExecutable?: string;
}

async function exportAgySession(sqlite: string, input: TranscriptExportInput): Promise<SessionExportResult> {
  try {
    if (!AGY_CONVERSATION_ID.test(input.sessionId)) blocked("session-missing", "The member's Antigravity conversation id is not one agy makes.");
    const database = conversationDatabase(input.env, input.sessionId);
    if (!await isFile(database)) blocked("session-missing", "Antigravity keeps no record of this conversation on this computer.");
    const { steps, generation } = await readConversation(sqlite, database);
    const uncarried = new UncarriedParts("Antigravity", input.inserts, input.cliVersion);
    const snapshot: SessionSnapshot = {
      format: SESSION_SNAPSHOT_FORMAT,
      source: {
        kind: "gemini-cli",
        sessionId: input.sessionId,
        ...(generation?.model ? { model: generation.model } : {}),
        ...(input.cliVersion ? { cliVersion: input.cliVersion } : {})
      },
      items: await snapshotItems(steps, generation, uncarried)
    };
    return { ok: true, snapshot, ...uncarried.found() };
  } catch (error) {
    return exportBlock(error);
  }
}

async function readConversation(sqlite: string, database: string): Promise<{ steps: AgyStep[]; generation: AgyGeneration | undefined }> {
  try {
    const rows = await readSteps(sqlite, database);
    const generation = await findLatestGeneration(sqlite, database, generationWithInput);
    return { steps: decodeSteps(rows), generation };
  } catch (error) {
    if (error instanceof RecordBlock) throw error;
    return blocked("unreadable", "Antigravity's record of the conversation could not be read.");
  }
}

/**
 * A new agy conversation holding exactly the snapshot's items
 * (agyImport.ts), in the record format of a conversation agy itself wrote
 * here (agy makes its steps table through its ORM, so the schema is taken
 * from agy's own files). Only what a conversation needs before its first
 * turn is written: its trajectory, its metadata (when it was made, the
 * member's folders) and its steps; no generation, executor or summary rows,
 * which agy writes itself once it runs. The model the member runs on is not
 * kept with an agy conversation: agy takes it with each run.
 */
async function importAgySession(sqlite: string, input: TranscriptImportInput): Promise<TranscriptImportResult> {
  const identity = newImportIdentity();
  const rows = conversationRows(input.snapshot.items, identity, [input.cwd, ...(input.extraCwds ?? [])]);
  const format = await readStoreFormat(sqlite, input.env);
  await writeNewConversation(sqlite, input.env, format, rows);
  return { sessionId: identity.conversationId };
}

/** agy's newest conversations but the app's imports have the layout it writes now (both newest other than the one checked: one
 *  still being made is not), and an import copies the layout of its newest conversation of its own (agyStore.ts): either says it
 *  changed; with none, nothing does. */
async function agyFormatChanged(sqlite: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const other = (layout: AgyStoreLayout | undefined) => layout !== undefined && storeFormatFingerprint(layout) !== AGY_STORE_FORMAT;
  const recent = await newestStoreLayouts(sqlite, env, 2).catch(() => []);
  const format = [recent.every(other) ? recent[0] : undefined, await readStoreFormat(sqlite, env).catch(() => undefined)].find(other);
  if (!format) return undefined;
  return `Antigravity keeps its conversations in a database of another layout (version ${format.userVersion}).`;
}

async function discardAgySession(sqlite: string, location: TranscriptLocation): Promise<void> {
  await removeConversation(sqlite, location.env, location.sessionId);
}

export function createAgyTranscriptAdapter(options: AgyTranscriptOptions = {}): TranscriptAdapter {
  const sqlite = options.sqliteExecutable ?? "sqlite3";
  return {
    kind: "gemini-cli",
    formatChanged: (env) => agyFormatChanged(sqlite, env),
    exportSession: (input) => exportAgySession(sqlite, input),
    importSession: (input) => importAgySession(sqlite, input),
    discardSession: (location) => discardAgySession(sqlite, location)
  };
}

export const agyTranscriptAdapter: TranscriptAdapter = createAgyTranscriptAdapter();
