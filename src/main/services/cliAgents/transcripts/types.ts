import type { ChatProviderKind, SessionExportResult, SessionInsertsMode, SessionSnapshot } from "../../../../shared/types";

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
  /** The CLI versions whose session records this adapter was checked
   *  against, as `--version` reports them. Import into any other version is
   *  refused (the User's rule, decisions-for-review.md item 6): a changed
   *  record format could lose part of a session without any error. */
  verifiedCliVersions: readonly string[];
  exportSession(input: TranscriptExportInput): Promise<SessionExportResult>;
  importSession(input: TranscriptImportInput): Promise<TranscriptImportResult>;
  /** Removes a session import made that never became the member's (the switch
   *  failed or was cancelled before it took effect). Idempotent. */
  discardSession(location: TranscriptLocation): Promise<void>;
}
