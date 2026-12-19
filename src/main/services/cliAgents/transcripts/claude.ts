import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { snapshotForTarget } from "../../../../shared/sessionSnapshot";
import { SESSION_SNAPSHOT_FORMAT } from "../../../../shared/types";
import type { SessionExportResult } from "../../../../shared/types";
import { claudeProjectsDir, findClaudeTranscript, placeClaudeTranscript } from "../../memberSessionFiles";
import { readClaudeSession } from "./claudeExport";
import { claudeSessionRecords } from "./claudeImport";
import type { TranscriptAdapter, TranscriptExportInput, TranscriptImportInput, TranscriptImportResult, TranscriptLocation } from "./types";

/**
 * Claude Code's sessions (and those of the providers added over it, such as
 * Z.ai GLM: the same CLI, the same files): `<CLAUDE_CONFIG_DIR or
 * ~/.claude>/projects/<cwd folder>/<sessionId>.jsonl`. Export reads what the
 * model holds now (claudeExport.ts); import writes a new session file that
 * `claude --resume` continues (claudeImport.ts). Neither calls the model.
 */

/** The version step 0 checked the session format against (`claude --version`: "2.1.337 (Claude Code)"). */
const CLAUDE_VERIFIED_CLI_VERSIONS = ["2.1.337"] as const;

export const claudeTranscriptAdapter: TranscriptAdapter = {
  kind: "claude-code",
  verifiedCliVersions: CLAUDE_VERIFIED_CLI_VERSIONS,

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
      ...(reading.inserts ? { inserts: reading.inserts } : {})
    };
  },

  async importSession(input: TranscriptImportInput): Promise<TranscriptImportResult> {
    const sessionId = randomUUID();
    const records = claudeSessionRecords(snapshotForTarget(input.snapshot, "claude-code").items, {
      sessionId,
      cwd: input.cwd,
      version: bareVersion(input.cliVersion) ?? CLAUDE_VERIFIED_CLI_VERSIONS[0],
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
