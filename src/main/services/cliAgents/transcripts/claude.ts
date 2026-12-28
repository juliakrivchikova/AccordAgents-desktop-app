import { randomUUID } from "node:crypto";
import { readFile, rm, stat } from "node:fs/promises";
import { snapshotForTarget } from "../../../../shared/sessionSnapshot";
import { SESSION_SNAPSHOT_FORMAT } from "../../../../shared/types";
import type { SessionExportResult } from "../../../../shared/types";
import { claudeProjectsDir, findClaudeTranscript, placeClaudeTranscript } from "../../memberSessionFiles";
import { fileLines, tailLines } from "../../cliImport/text";
import { parseJsonRecord } from "../runs/records";
import { readClaudeSession } from "./claudeExport";
import { claudeFieldMissing, claudeSessionRecords, isImportedClaudeRecord } from "./claudeImport";
import { newestFiles } from "./ownRecords";
import type { TranscriptAdapter, TranscriptExportInput, TranscriptImportInput, TranscriptImportResult, TranscriptLocation } from "./types";

/**
 * Claude Code's sessions (and those of the providers added over it, such as
 * Z.ai GLM: the same CLI, the same files): `<CLAUDE_CONFIG_DIR or
 * ~/.claude>/projects/<cwd folder>/<sessionId>.jsonl`. Export reads what the
 * model holds now (claudeExport.ts); import writes a new session file that
 * `claude --resume` continues (claudeImport.ts). Neither calls the model.
 */

/** The version written on the records when the CLI's own is not known: the one step 0 checked the format with. */
const CLAUDE_RECORD_VERSION = "2.1.337";
/** The CLI's own newest session files read for its format, how much of the end of each, and how far into one its first reply is looked for. */
const OWN_SESSION_FILES = 5;
const OWN_TAIL_BYTES = 256 * 1024;
const FIRST_REPLY_LINES = 200;

export const claudeTranscriptAdapter: TranscriptAdapter = {
  kind: "claude-code",

  async formatChanged(env: NodeJS.ProcessEnv, cliVersion?: string): Promise<string | undefined> {
    const own: Record<string, unknown>[][] = [];
    for (const file of await newestFiles(claudeProjectsDir(env), 1, (name) => name.endsWith(".jsonl"))) {
      if (own.length === OWN_SESSION_FILES) break;
      const records = await ownClaudeRecords(file).catch(() => []);
      if (records.length > 0) own.push(records);
    }
    return claudeFieldMissing(own, bareVersion(cliVersion));
  },

  async exportSession(input: TranscriptExportInput): Promise<SessionExportResult> {
    const file = await findClaudeTranscript(claudeProjectsDir(input.env), input.sessionId);
    const text = file ? await readFile(file, "utf8").catch(() => undefined) : undefined;
    if (text === undefined) return { ok: false, block: { code: "session-missing", detail: "Claude Code's record of the session is not on this device." } };
    const reading = readClaudeSession(text, { inserts: input.inserts });
    if (!reading.ok) return reading;
    return {
      ok: true,
      snapshot: {
        format: SESSION_SNAPSHOT_FORMAT,
        source: {
          kind: "claude-code",
          sessionId: input.sessionId,
          ...(reading.model ? { model: reading.model } : {}),
          ...(input.cliVersion ? { cliVersion: input.cliVersion } : {})
        },
        items: reading.items
      },
      ...(reading.inserts ? { inserts: reading.inserts } : {}),
      ...(reading.unknownKinds ? { unknownKinds: reading.unknownKinds } : {})
    };
  },

  async importSession(input: TranscriptImportInput): Promise<TranscriptImportResult> {
    const sessionId = randomUUID();
    const records = claudeSessionRecords(snapshotForTarget(input.snapshot, "claude-code").items, {
      sessionId,
      cwd: input.cwd,
      version: bareVersion(input.cliVersion) ?? CLAUDE_RECORD_VERSION,
      now: Date.now()
    });
    const transcript = Buffer.from(records.map((record) => `${JSON.stringify(record)}\n`).join(""), "utf8");
    await placeClaudeTranscript(claudeProjectsDir(input.env), [input.cwd, ...(input.extraCwds ?? [])], sessionId, transcript);
    return { sessionId };
  },

  /** Every copy of the session the import placed, in whichever folder (the
   *  hard links too): its id is new, so no other session has these files. */
  async discardSession(location: TranscriptLocation): Promise<void> {
    const projectsDir = claudeProjectsDir(location.env);
    const removed = new Set<string>();
    for (;;) {
      const file = await findClaudeTranscript(projectsDir, location.sessionId);
      if (!file) return;
      if (removed.has(file)) throw new Error("The imported Claude Code session could not be removed.");
      removed.add(file);
      await rm(file, { force: true });
    }
  }
};

function bareVersion(reported: string | undefined): string | undefined {
  return reported?.match(/\d+\.\d+\.\d+/)?.[0];
}

/** The CLI's own records at the end of a session file: none an import wrote, and none in a file an import began (its first reply is one). */
async function ownClaudeRecords(file: string): Promise<Record<string, unknown>[]> {
  let looked = 0;
  for await (const line of fileLines(file)) {
    if (++looked > FIRST_REPLY_LINES) break;
    const record = parseJsonRecord(line);
    if (record?.type !== "assistant") continue;
    const tail = isImportedClaudeRecord(record) ? [] : await tailLines(file, (await stat(file)).size, OWN_TAIL_BYTES);
    return tail.flatMap<Record<string, unknown>>((text) => parseJsonRecord(text) ?? []).filter((own) => !isImportedClaudeRecord(own));
  }
  return [];
}
