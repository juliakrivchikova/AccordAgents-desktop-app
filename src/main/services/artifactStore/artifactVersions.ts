import { artifactRevision, revisionInsertSql, revisionProjectionInsertSql, type ArtifactRevision } from "../artifactRevisions";
import type { HubArtifactRestore } from "../../../shared/hubOps";
import type { PaperStanding, SignatureOfVersion } from "../../../shared/paperSummary";
import type { PaperPublished, VersionMarks } from "../../../shared/types";
import { jsonColumn } from "../sqliteSession";
import { type ArtifactVersionSourceRow, IN_FORCE_SQL, listText, paperText } from "./artifactRows";
import { sqlString } from "./sqlText";
import type {
  ArtifactRecord, ArtifactSignatureRecord, ArtifactVersionMetaRecord, ArtifactVersionSourceRecord
} from "./types";
import type { ArtifactStoreModules } from "./modules";

/** A document's versions and who signed them. */
export class ArtifactVersions {
  constructor(private readonly store: Pick<ArtifactStoreModules, "artifactDatabase">) {}

  async getVersion(artifactId: string, version: number): Promise<ArtifactRevision | undefined> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<ArtifactRevision & { note: string | null }>(
      `
        select r.artifact_id as artifactId, p.version, r.version_event_id as versionEventId, r.content_hash as contentHash, r.base_version_event_id as baseVersionEventId,
          r.content, r.author, r.note, r.created_at as createdAt
        from artifact_revisions r join artifact_version_projection p on p.version_event_id = r.version_event_id
        where r.artifact_id = ${sqlString(artifactId)} and p.version = ${Math.floor(version)}
        limit 1;
      `
    );
    const row = rows[0];
    return row ? artifactRevision({ ...row, note: row.note ?? undefined }) : undefined;
  }

  async listVersionMetas(artifactId: string): Promise<ArtifactVersionMetaRecord[]> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<Omit<ArtifactVersionMetaRecord, "published"> & { note: string | null; published: string | null }>(
      `
        select r.artifact_id as artifactId, p.version, r.version_event_id as versionEventId, r.content_hash as contentHash,
          r.author, r.note, r.created_at as createdAt, json_extract(m.marks_json, '$.published') as published
        from artifact_revisions r join artifact_version_projection p on p.version_event_id = r.version_event_id
          left join artifact_revision_marks m on m.version_event_id = r.version_event_id
        where r.artifact_id = ${sqlString(artifactId)} order by p.version asc;
      `
    );
    return rows.map(({ published, ...row }) => ({ ...row, note: row.note ?? undefined, ...(published ? { published: JSON.parse(published) as PaperPublished } : {}) }));
  }

  /** The versions and edits of the paper in which this member wrote exactly this text, those that are kept, by their ids. */
  async writtenAs(artifactId: string, author: string, contentHash: string): Promise<string[]> {
    await this.store.artifactDatabase.init();
    return (await this.store.artifactDatabase.queryJson<{ id: string }>(`
      select version_event_id as id from artifact_revisions where artifact_id = ${sqlString(artifactId)} and author = ${sqlString(author)} and content_hash = ${sqlString(contentHash)};`)).map(({ id }) => id);
  }

  /** An immutable revision remains readable even when it loses its displayed
   * number during projection. Its signatures continue to name this identity. */
  async getRevision(artifactId: string, versionEventId: string): Promise<(ArtifactRevision & { superseded: boolean }) | undefined> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<ArtifactRevision & { superseded: number; note: string | null }>(`
      select r.artifact_id as artifactId, coalesce(p.version, r.original_version) as version,
        r.version_event_id as versionEventId, r.content_hash as contentHash, r.base_version_event_id as baseVersionEventId, r.content, r.author, r.note,
        r.created_at as createdAt, p.version is null as superseded
      from artifact_revisions r left join artifact_version_projection p on p.version_event_id = r.version_event_id
      where r.artifact_id = ${sqlString(artifactId)} and r.version_event_id = ${sqlString(versionEventId)};`);
    const row = rows[0];
    return row ? { ...artifactRevision({ ...row, note: row.note ?? undefined }), superseded: Boolean(row.superseded) } : undefined;
  }

  async listSignatures(artifactId: string): Promise<ArtifactSignatureRecord[]> {
    await this.store.artifactDatabase.init();
    return this.store.artifactDatabase.queryJson<ArtifactSignatureRecord>(
      `
        select s.artifact_id as artifactId, p.version, s.version_event_id as versionEventId, s.content_hash as contentHash,
          s.signer, s.signed_at as signedAt
        from artifact_bound_signatures s join artifact_revisions r on r.version_event_id = s.version_event_id and r.content_hash = s.content_hash
        left join artifact_version_projection p on p.artifact_id = s.artifact_id and p.version_event_id = s.version_event_id
        where s.artifact_id = ${sqlString(artifactId)} order by p.version asc, s.signed_at asc;
      `
    );
  }

  /** Whether any chat has a document for two or more signers (or draft
   *  authors), and whether one has its newest version signed by every one of
   *  them; and whether a document for fewer signers exists (`plain`). With
   *  `since`, only a document made since then counts as started or plain,
   *  and only one whose last signature came since then as signed (a copy of
   *  an older document from the server does not). Over the documents' own
   *  small tables; no body is read. */
  async multiSignerDocumentStatus(since?: string, plainSince: string | undefined = since): Promise<{ started: boolean; signed: boolean; plain: boolean }> {
    await this.store.artifactDatabase.init();
    const afterMoment = (column: string, moment: string | undefined) => (moment ? `and julianday(${column}) >= julianday(${sqlString(moment)})` : "");
    const after = (column: string) => afterMoment(column, since);
    const headSignature = `
      select 1 from artifact_bound_signatures s
      join artifact_version_projection p on p.artifact_id = s.artifact_id and p.version_event_id = s.version_event_id
      join artifact_revisions r on r.version_event_id = s.version_event_id and r.content_hash = s.content_hash
      where s.artifact_id = a.id and p.version = ${IN_FORCE_SQL}`;
    const rows = await this.store.artifactDatabase.queryJson<{ started: number; signed: number; plain: number }>(
      `
        select
          exists(
            select 1 from artifacts a
            where (json_array_length(a.required_signers_json) >= 2 or json_array_length(a.required_draft_authors_json) >= 2)
              ${after("a.created_at")}
          ) as started,
          exists(
            select 1 from artifacts a
            where a.lifecycle = 'published' and json_array_length(a.required_signers_json) >= 2
              and not exists (
                select 1 from json_each(a.required_signers_json) required
                where not exists (${headSignature} and s.signer = required.value)
              )
              ${since ? `and exists (${headSignature} and s.signer in (select value from json_each(a.required_signers_json)) ${after("s.signed_at")})` : ""}
          ) as signed,
          exists(
            select 1 from artifacts a
            where json_array_length(a.required_signers_json) < 2 and json_array_length(a.required_draft_authors_json) < 2
              ${afterMoment("a.created_at", plainSince)}
          ) as plain;
      `
    );
    return { started: Number(rows[0]?.started) === 1, signed: Number(rows[0]?.signed) === 1, plain: Number(rows[0]?.plain) === 1 };
  }

  /** Who signed what of a chat's papers (or of one paper), and the version of each that is in force. No body is read. */
  async standings(of: { conversationId: string } | { artifactId: string }): Promise<Map<string, PaperStanding>> {
    await this.store.artifactDatabase.init();
    const where = "artifactId" in of ? `a.id = ${sqlString(of.artifactId)}` : `a.conversation_id = ${sqlString(of.conversationId)}`;
    const rows = await this.store.artifactDatabase.queryJson<{ artifactId: string; version: number; versionEventId: string }>(`
      select a.id as artifactId, p.version, p.version_event_id as versionEventId
      from artifacts a join artifact_version_projection p on p.artifact_id = a.id and p.version = ${IN_FORCE_SQL} where ${where};`);
    const standings = new Map<string, PaperStanding & { signatures: SignatureOfVersion[] }>(rows.map(({ artifactId, ...inForce }) => [artifactId, { inForce, signatures: [] }]));
    const signatures = await this.store.artifactDatabase.queryJson<ArtifactSignatureRecord>(`
      select s.artifact_id as artifactId, p.version, s.version_event_id as versionEventId, s.content_hash as contentHash, s.signer, s.signed_at as signedAt
      from artifact_bound_signatures s join artifacts a on a.id = s.artifact_id
      join artifact_version_projection p on p.artifact_id = s.artifact_id and p.version_event_id = s.version_event_id
      join artifact_revisions r on r.version_event_id = s.version_event_id and r.content_hash = s.content_hash
      where ${where} order by s.signed_at asc;`);
    for (const row of signatures) standings.get(row.artifactId)?.signatures.push(row);
    return standings;
  }

  /** What stood with an earlier version; nothing of one published before that was kept, nor of the head, whose marks are the paper's own. */
  async marksOf(versionEventId: string): Promise<VersionMarks | undefined> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<{ marks: string }>(`select ${jsonColumn("marks_json", "marks")} from artifact_revision_marks where version_event_id = ${sqlString(versionEventId)};`);
    return rows[0] && JSON.parse(rows[0].marks) as VersionMarks;
  }

  /** What a Draft's edits said of themselves, the first edit first: back from `last`, as far as the version it was started from. */
  async notesOfDraft(artifactId: string, last: string, from: string | undefined): Promise<string[]> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<{ note: string }>(`
      with recursive edits(id, base, note, back) as (
        select version_event_id, base_version_event_id, note, 0 from artifact_revisions
          where artifact_id = ${sqlString(artifactId)} and version_event_id = ${sqlString(last)} and version_event_id is not ${sqlString(from)}
        union all
        select r.version_event_id, r.base_version_event_id, r.note, back + 1 from edits join artifact_revisions r on r.version_event_id = edits.base
          where r.version_event_id is not ${sqlString(from)}
      ) select note from edits where note is not null order by back desc;`);
    return rows.map(({ note }) => note);
  }

  /**
   * Makes a version the current one again, exactly as it was, with its locked
   * text: whatever took its place (another body under its id, a later version
   * that nobody's action made) loses its number.
   */
  async restoreVersion(
    { artifactId, version: shown, revision: held, locks, decisions, paper }: HubArtifactRestore & Pick<ArtifactRecord, "decisions" | "paper">, updatedAt: string, alsoCommitSql?: string
  ): Promise<void> {
    await this.store.artifactDatabase.init();
    const revision = artifactRevision({ ...held, artifactId, version: held.originalVersion });
    const [id, eventId, version] = [sqlString(artifactId), sqlString(revision.versionEventId), Math.floor(shown)];
    await this.store.artifactDatabase.runSql(`
      begin immediate;
      delete from artifact_version_projection where artifact_id = ${id} and (version >= ${version} or version_event_id = ${eventId});
      delete from artifact_revisions where version_event_id = ${eventId};
      delete from artifact_revision_marks where version_event_id = ${eventId};
      ${revisionInsertSql(revision)}
      ${revisionProjectionInsertSql({ ...revision, version })}
      update artifacts set head_version = ${version}, updated_at = ${sqlString(updatedAt)}, locks_json = ${sqlString(listText(locks))}
        ${decisions ? `, decisions_json = ${sqlString(listText(decisions))}` : ""}, paper_json = ${sqlString(paperText(paper))} where id = ${id};
      ${alsoCommitSql ?? ""}
      commit;
    `);
  }

  async listVersionSources(artifactId: string, version: number): Promise<ArtifactVersionSourceRecord[]> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<ArtifactVersionSourceRow>(`
      select
        s.artifact_id as artifactId, p.version,
        s.draft_id as draftId, s.author, s.submitted_at as submittedAt,
        s.content_hash as contentHash, s.disposition, s.exclusion_rationale as exclusionRationale
      from artifact_bound_sources s join artifact_version_projection p
        on p.artifact_id = s.artifact_id and p.version_event_id = s.version_event_id
      where s.artifact_id = ${sqlString(artifactId)} and p.version = ${Math.floor(version)}
      order by s.submitted_at asc, s.draft_id asc;
    `);
    return rows.map((row) => ({ ...row, exclusionRationale: row.exclusionRationale ?? undefined }));
  }
}
