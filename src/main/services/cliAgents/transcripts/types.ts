import type { ChatProviderKind, SessionExportResult, SessionInsertsMode, SessionSnapshot, SessionTransferBlock, SessionTransferBlockCode } from "../../../../shared/types";

/**
 * Reads a member's CLI session into the neutral snapshot, and writes a
 * snapshot into a fresh session of the same CLI, one adapter per CLI
 * (docs/design/provider-switch). An adapter never calls the model and never
 * runs a tool: export reads the CLI's own record, import only makes the
 * record (or, for Codex, asks its app-server to take the items).
 */
export interface TranscriptLocation {
  /** The member's session id as its CLI knows it (Claude session, Codex thread, agy conversation, Grok session). */
  sessionId: string;
  /** The folder the CLI runs the member in (its cwd). Claude and Grok keep sessions per cwd. */
  cwd: string;
  /** Other folders the same session is resumed from (Claude keeps one copy per cwd, hard-linked). */
  extraCwds?: string[];
  /** The environment the member's CLI runs with: CLAUDE_CONFIG_DIR, CODEX_HOME, GROK_HOME, HOME. */
  env: NodeJS.ProcessEnv;
}

export interface TranscriptExportInput extends TranscriptLocation {
  /** The CLI's version (`--version`), when known; recorded in the snapshot. */
  cliVersion?: string;
  /** The CLI's own inserts (SessionInsertKind): as the text its model got,
   *  or left out, as the User chose (decisions-for-review.md item 22);
   *  without it they stop the export. The result counts what it met. */
  inserts?: SessionInsertsMode;
}

export interface TranscriptImportInput {
  snapshot: SessionSnapshot;
  cwd: string;
  extraCwds?: string[];
  env: NodeJS.ProcessEnv;
  /** The model the member will run on the target: recorded where the CLI keeps it with the session. */
  model?: string;
  /** The CLI to start for an import that needs one (Codex app-server). */
  executable?: string;
  /** The CLI's version (`--version`). */
  cliVersion?: string;
}

export interface TranscriptImportResult {
  /** The new session's id: the member's next turn resumes it. */
  sessionId: string;
}

export interface TranscriptAdapter {
  kind: ChatProviderKind;
  /** What in the CLI's own newest records differs from the format this
   *  adapter writes, if anything (ownRecords.ts): import into it is then
   *  refused, as a changed format could lose part of a session without any
   *  error (`cliVersion`: the one it reports now). None for a CLI that takes history through a call of its own. */
  formatChanged?(env: NodeJS.ProcessEnv, cliVersion?: string): Promise<string | undefined>;
  exportSession(input: TranscriptExportInput): Promise<SessionExportResult>;
  importSession(input: TranscriptImportInput): Promise<TranscriptImportResult>;
  /** Removes a session import made that never became the member's (the switch
   *  failed or was cancelled before it took effect). Idempotent. */
  discardSession(location: TranscriptLocation): Promise<void>;
}

/** Why a CLI's record cannot be read or carried over whole: thrown where a reader meets it, its export's answer. */
export class RecordBlock extends Error {
  constructor(readonly block: SessionTransferBlock) {
    super(block.detail ?? block.code);
  }
}

export function blocked(code: SessionTransferBlockCode, detail: string): never {
  throw new RecordBlock({ code, detail });
}

/** An export's answer for what stopped it: the block, or the error again when it is none. */
export function exportBlock(error: unknown): { ok: false; block: SessionTransferBlock } {
  if (error instanceof RecordBlock) return { ok: false, block: error.block };
  throw error;
}
