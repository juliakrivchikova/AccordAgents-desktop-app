import { mkdir } from "node:fs/promises";
import path from "node:path";
import { runCommand } from "../command";
import { DatabaseFileGuard } from "../databaseFileGuard";
import { migrateArtifactRevisions } from "../artifactRevisions";
import { SqliteSession } from "../sqliteSession";
import { oneStatementPerLine } from "../sqliteStatements";
import { SQLITE_BUSY_TIMEOUT_MS, SQLITE_COMMAND_TIMEOUT_MS } from "./sqlText";
import type { ArtifactStoreDependencies } from "./dependencies";

const initByPath = new Map<string, Promise<void>>();

/** The documents' tables and how they are read and written. */
export class ArtifactDatabase {
  private initialized = false;
  /** The sqlite3 shell makes an empty database where the file was: never once it existed. */
  private readonly fileGuard: DatabaseFileGuard;
  /** Opening a paper, or showing its new version, asks for a dozen small readings one after another: one process answers them all. */
  private readonly reading: SqliteSession;

  constructor(private readonly deps: Pick<ArtifactStoreDependencies, "dbPath" | "executor" | "sqliteExecutable">) {
    this.fileGuard = new DatabaseFileGuard(deps.dbPath);
    this.reading = new SqliteSession(deps.sqliteExecutable, deps.dbPath, SQLITE_BUSY_TIMEOUT_MS);
  }

  async init(): Promise<void> {
    if (this.initialized) {
      return;
    }
    const pending = initByPath.get(this.deps.dbPath);
    if (pending) {
      await pending;
      this.initialized = true;
      return;
    }
    const initialization = this.initialize();
    initByPath.set(this.deps.dbPath, initialization);
    try {
      await initialization;
      this.initialized = true;
    } finally {
      if (initByPath.get(this.deps.dbPath) === initialization) {
        initByPath.delete(this.deps.dbPath);
      }
    }
  }

  private async initialize(): Promise<void> {
    // Through the guard: the folder of a database that was there and went is
    // not made again (the store may first open after the profile was deleted).
    await this.fileGuard.run(() => mkdir(path.dirname(this.deps.dbPath), { recursive: true }));
    await this.runSql(`
      create table if not exists artifacts (
        id text primary key,
        conversation_id text not null,
        name text not null,
        name_key text not null,
        owner text not null,
        contributors_json text not null,
        required_signers_json text not null,
        labels_json text not null,
        head_version integer not null,
        created_at text not null,
        updated_at text not null,
        archived_at text
      );
      create unique index if not exists idx_artifacts_conversation_name_key on artifacts(conversation_id, name_key);
      create index if not exists idx_artifacts_conversation_updated on artifacts(conversation_id, updated_at);
      create table if not exists artifact_versions (
        artifact_id text not null,
        version integer not null,
        content text not null,
        author text not null,
        note text,
        created_at text not null,
        primary key (artifact_id, version)
      );
      create table if not exists artifact_signatures (
        artifact_id text not null,
        version integer not null,
        signer text not null,
        signed_at text not null,
        primary key (artifact_id, version, signer)
      );
    `);
    const additions = [
      ["lifecycle", "alter table artifacts add column lifecycle text not null default 'published';"],
      ["allowed_draft_authors_json", "alter table artifacts add column allowed_draft_authors_json text not null default '[]';"],
      ["required_draft_authors_json", "alter table artifacts add column required_draft_authors_json text not null default '[]';"],
      ["audience_policy_json", "alter table artifacts add column audience_policy_json text not null default '{}';"],
      ["draft_roster_revision", "alter table artifacts add column draft_roster_revision integer not null default 0;"],
      ["archived_at", "alter table artifacts add column archived_at text;"],
      ["origin_message_id", "alter table artifacts add column origin_message_id text;"],
      ["rationale", "alter table artifacts add column rationale text;"],
      ["subject", "alter table artifacts add column subject text;"],
      ["locks_json", "alter table artifacts add column locks_json text;"],
      ["decisions_json", "alter table artifacts add column decisions_json text;"],
      ["files_json", "alter table artifacts add column files_json text;"]
    ] as const;
    for (const [name, sql] of additions) {
      await this.ensureArtifactColumn(name, sql);
    }
    await this.runSql(`
      begin immediate;
      create table if not exists artifact_drafts (
        id text primary key,
        artifact_id text not null,
        author text not null,
        state text not null,
        content text not null,
        readers_json text not null,
        edit_revision integer not null,
        supersedes_draft_id text,
        created_at text not null,
        updated_at text not null,
        submitted_at text
      );
      create index if not exists idx_artifact_drafts_artifact on artifact_drafts(artifact_id, created_at);
      create unique index if not exists idx_artifact_drafts_one_editing
        on artifact_drafts(artifact_id, author) where state = 'editing';
      create table if not exists artifact_version_sources (
        artifact_id text not null,
        version integer not null,
        draft_id text not null,
        author text not null,
        submitted_at text not null,
        content_hash text not null,
        disposition text not null,
        exclusion_rationale text,
        primary key (artifact_id, version, draft_id)
      );
      create table if not exists artifact_operations (
        conversation_id text not null,
        artifact_id text,
        actor text not null,
        operation_kind text not null,
        operation_id text not null,
        request_hash text not null,
        result_json text not null,
        applied integer not null default 0,
        created_at text not null,
        primary key (conversation_id, actor, operation_kind, operation_id)
      );
      create table if not exists artifact_event_outbox (
        id text primary key,
        conversation_id text not null,
        artifact_id text not null,
        kind text not null,
        actor text not null,
        content text not null,
        created_at text not null,
        delivered_at text
      );
      create index if not exists idx_artifact_outbox_pending on artifact_event_outbox(delivered_at, created_at);
      create table if not exists artifact_conversation_tombstones (
        conversation_id text primary key,
        deleted_at text not null
      );
      commit;
    `);
    await migrateArtifactRevisions({ query: <T>(sql: string) => this.queryJson<T>(sql), execute: sql => this.runSql(sql) });
    // Documents are the server's (Д7): the fold of document events each device
    // kept before is gone with that scheme.
    await this.runSql("drop table if exists artifact_state_events;");
  }

  private async ensureArtifactColumn(name: string, sql: string): Promise<void> {
    const hasColumn = async (): Promise<boolean> => {
      const columns = await this.queryJson<{ name: string }>("pragma table_info(artifacts);");
      return columns.some((column) => column.name === name);
    };
    if (await hasColumn()) {
      return;
    }
    try {
      await this.runSql(sql);
    } catch (error) {
      // Another app process may have added the column after our PRAGMA read.
      // SQLite has no `add column if not exists`, so re-read before failing.
      if (!(await hasColumn())) {
        throw error;
      }
    }
  }

  /** Only reads: what is written goes by runSql or queryText. */
  async queryJson<T>(sql: string): Promise<T[]> {
    if (this.deps.executor) return this.deps.executor.queryJson<T>(sql);
    return this.reading.rows<T>(sql, SQLITE_COMMAND_TIMEOUT_MS);
  }

  async queryText(sql: string): Promise<string> {
    if (this.deps.executor) return (await this.deps.executor.queryText(sql)).trim();
    const result = await this.fileGuard.run(() => runCommand(this.deps.sqliteExecutable, this.sqliteArgs(["-batch", "-noheader", this.deps.dbPath]), {
      input: withSessionPragmas(sql),
      timeoutMs: SQLITE_COMMAND_TIMEOUT_MS,
      primeLoginShellEnv: false
    }));
    return result.stdout.trim();
  }

  async runSql(sql: string): Promise<void> {
    if (this.deps.executor) return this.deps.executor.runSql(sql);
    await this.fileGuard.run(() => runCommand(this.deps.sqliteExecutable, this.sqliteArgs([this.deps.dbPath]), {
      input: withSessionPragmas(sql),
      timeoutMs: SQLITE_COMMAND_TIMEOUT_MS,
      primeLoginShellEnv: false
    }));
  }

  private sqliteArgs(args: string[]): string[] {
    // sqlite3 otherwise continues executing later statements after an error.
    // In a multi-statement transaction that can reach COMMIT after an outbox
    // insert failed, making an apparently rejected mutation partially durable.
    // Bail closes the connection with the transaction still open, so SQLite
    // rolls the whole transaction back (see also oneStatementPerLine).
    return ["-bail", "-cmd", `.timeout ${SQLITE_BUSY_TIMEOUT_MS}`, ...args];
  }
}

/** The statements every session runs first, sent at the start of its input.
 *  Not as a `-cmd`: the sqlite3 3.54 that macOS ships runs nothing from
 *  standard input, and still exits 0, when `-bail` is combined with an SQL
 *  statement given as `-cmd`, so the documents' tables were never created and
 *  every read answered "not found" (a large input failed with EPIPE). A dot
 *  command such as `.timeout` given as `-cmd` is not affected. */
export function withSessionPragmas(sql: string): string {
  return `pragma synchronous = FULL;\n${oneStatementPerLine(sql)}`;
}
