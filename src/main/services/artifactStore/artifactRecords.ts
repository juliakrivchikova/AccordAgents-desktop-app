import { artifactRevision, revisionInsertSql, revisionProjectionInsertSql } from "../artifactRevisions";
import { openDecisionCount } from "../../../shared/decisionCards";
import type { AccordRecord, ArtifactDecision, ArtifactFile, ArtifactLock, OpenDecisions } from "../../../shared/types";
import { ARTIFACT_SELECT, type ArtifactRow, listText, parseDecisions, parseFiles, parseStringArray } from "./artifactRows";
import {
  deletePendingOperationSql, insertEventSql, insertOperationSql, operationAppliedSql, operationIdentitySql, operationPendingSql,
  recordFromRow
} from "./artifactSql";
import { sqlString } from "./sqlText";
import type { ArtifactEventRecord, ArtifactOperationRecord, ArtifactRecord, ArtifactVersionRecord } from "./types";
import type { ArtifactStoreModules } from "./modules";

/** A record of one of the chat's Accords as the database gives it: its lists as JSON. */
type AccordRow = Pick<AccordRecord, "launchMessageId" | "artifactId" | "name" | "owner" | "createdAt">
  & Record<"draftAuthors" | "submitted" | "requiredSigners" | "signed", string>
  & { version: number | null; author: string | null; note: string | null; archivedAt: string | null };

/** Documents themselves. */
export class ArtifactRecords {
  constructor(private readonly store: Pick<ArtifactStoreModules, "artifactDatabase" | "artifactOperations">) {}

  async insertArtifact(
    record: ArtifactRecord,
    nameKey: string,
    firstVersion: ArtifactVersionRecord,
    event?: ArtifactEventRecord,
    alsoCommitSql?: string
  ): Promise<boolean> {
    await this.store.artifactDatabase.init();
    const revision = artifactRevision(firstVersion, event?.id);
    const output = await this.store.artifactDatabase.queryText(`
      begin immediate;
      insert into artifacts (
        id, conversation_id, name, name_key, owner,
        contributors_json, required_signers_json, labels_json,
        lifecycle, allowed_draft_authors_json, required_draft_authors_json,
        audience_policy_json, draft_roster_revision,
        head_version, created_at, updated_at, subject, decisions_json
      ) select
        ${sqlString(record.id)},
        ${sqlString(record.conversationId)},
        ${sqlString(record.name)},
        ${sqlString(nameKey)},
        ${sqlString(record.owner)},
        ${sqlString(JSON.stringify(record.contributors))},
        ${sqlString(JSON.stringify(record.requiredSigners))},
        ${sqlString(JSON.stringify(record.labels))},
        ${sqlString(record.lifecycle)},
        ${sqlString(JSON.stringify(record.allowedDraftAuthors))},
        ${sqlString(JSON.stringify(record.requiredDraftAuthors))},
        ${sqlString(JSON.stringify(record.audiencePolicyByAuthor))},
        ${Math.floor(record.draftRosterRevision)},
        ${Math.floor(record.headVersion)},
        ${sqlString(record.createdAt)},
        ${sqlString(record.updatedAt)},
        ${sqlString(record.subject)},
        ${sqlString(listText(record.decisions))}
      where not exists (
        select 1 from artifact_conversation_tombstones
        where conversation_id = ${sqlString(record.conversationId)}
      );
      ${revisionInsertSql(revision, `exists (select 1 from artifacts where id = ${sqlString(record.id)})`)}
      ${revisionProjectionInsertSql(revision)}
      ${event ? `
        insert into artifact_event_outbox (
          id, conversation_id, artifact_id, kind, actor, content, created_at, delivered_at
        )
        select
          ${sqlString(event.id)}, ${sqlString(event.conversationId)}, ${sqlString(event.artifactId)},
          ${sqlString(event.kind)}, ${sqlString(event.actor)}, ${sqlString(event.content)},
          ${sqlString(event.createdAt)}, ${sqlString(event.deliveredAt)}
        where exists (select 1 from artifacts where id = ${sqlString(record.id)});
      ` : ""}
      select count(*) from artifacts where id = ${sqlString(record.id)};
      ${alsoCommitSql ?? ""}
      commit;
    `);
    return Number.parseInt(output.trim(), 10) === 1;
  }

  async insertCollectingArtifact(
    record: ArtifactRecord,
    nameKey: string,
    operation: ArtifactOperationRecord,
    event: ArtifactEventRecord,
    alsoCommitSql?: string
  ): Promise<boolean> {
    await this.store.artifactDatabase.init();
    await this.store.artifactDatabase.runSql(`
      begin immediate;
      ${insertOperationSql(operation)}
      insert or ignore into artifacts (
        id, conversation_id, name, name_key, owner,
        contributors_json, required_signers_json, labels_json,
        lifecycle, allowed_draft_authors_json, required_draft_authors_json,
        audience_policy_json, draft_roster_revision,
        head_version, created_at, updated_at, origin_message_id, subject
      )
      select
        ${sqlString(record.id)},
        ${sqlString(record.conversationId)},
        ${sqlString(record.name)},
        ${sqlString(nameKey)},
        ${sqlString(record.owner)},
        ${sqlString(JSON.stringify(record.contributors))},
        ${sqlString(JSON.stringify(record.requiredSigners))},
        ${sqlString(JSON.stringify(record.labels))},
        ${sqlString(record.lifecycle)},
        ${sqlString(JSON.stringify(record.allowedDraftAuthors))},
        ${sqlString(JSON.stringify(record.requiredDraftAuthors))},
        ${sqlString(JSON.stringify(record.audiencePolicyByAuthor))},
        ${Math.floor(record.draftRosterRevision)},
        0,
        ${sqlString(record.createdAt)},
        ${sqlString(record.updatedAt)},
        ${sqlString(record.originMessageId)},
        ${sqlString(record.subject)}
      where ${operationPendingSql(operation)}
        and not exists (
          select 1 from artifact_conversation_tombstones
          where conversation_id = ${sqlString(record.conversationId)}
        );
      update artifact_operations set applied = 1
      where ${operationIdentitySql(operation)}
        and request_hash = ${sqlString(operation.requestHash)}
        and applied = 0
        and exists (select 1 from artifacts where id = ${sqlString(record.id)});
      insert into artifact_event_outbox (
        id, conversation_id, artifact_id, kind, actor, content, created_at, delivered_at
      )
      select
        ${sqlString(event.id)}, ${sqlString(event.conversationId)}, ${sqlString(event.artifactId)},
        ${sqlString(event.kind)}, ${sqlString(event.actor)}, ${sqlString(event.content)},
        ${sqlString(event.createdAt)}, NULL
      where ${operationAppliedSql(operation)};
      ${deletePendingOperationSql(operation)}
      ${alsoCommitSql ?? ""}
      commit;
    `);
    return (await this.store.artifactOperations.getOperation(
      operation.conversationId,
      operation.actor,
      operation.operationKind,
      operation.operationId
    ))?.applied === true;
  }

  async getById(id: string): Promise<ArtifactRecord | undefined> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<ArtifactRow>(`${ARTIFACT_SELECT} where id = ${sqlString(id)} limit 1;`);
    return rows[0] ? recordFromRow(rows[0]) : undefined;
  }

  async getByName(conversationId: string, nameKey: string): Promise<ArtifactRecord | undefined> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<ArtifactRow>(
      `${ARTIFACT_SELECT} where conversation_id = ${sqlString(conversationId)} and name_key = ${sqlString(nameKey)} limit 1;`
    );
    return rows[0] ? recordFromRow(rows[0]) : undefined;
  }

  async listByConversation(conversationId: string): Promise<ArtifactRecord[]> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<ArtifactRow>(
      `${ARTIFACT_SELECT} where conversation_id = ${sqlString(conversationId)} order by updated_at desc, name asc;`
    );
    return rows.map((row) => recordFromRow(row));
  }

  /** The documents of a chat with questions the User has not answered, and how many. */
  async openDecisions(conversationId: string): Promise<OpenDecisions[]> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<Pick<ArtifactRow, "id" | "headVersion" | "decisionsJson">>(
      `select id, head_version as headVersion, decisions_json as decisionsJson from artifacts
        where conversation_id = ${sqlString(conversationId)} and lifecycle = 'published' and archived_at is null and decisions_json is not null;`
    );
    return rows.map(({ id, headVersion, decisionsJson }) => ({ artifactId: id, version: Number(headVersion), open: openDecisionCount(parseDecisions(decisionsJson)) }))
      .filter(({ open }) => open > 0);
  }

  /** The chat's Accords by their documents, the oldest first. No body is read. */
  async accordRecords(conversationId: string): Promise<AccordRecord[]> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<AccordRow>(`
      select a.origin_message_id as launchMessageId, a.id as artifactId, a.name, a.owner, a.created_at as createdAt,
        a.required_draft_authors_json as draftAuthors, a.required_signers_json as requiredSigners, a.archived_at as archivedAt,
        p.version, r.author, r.note,
        (select json_group_array(distinct d.author) from artifact_drafts d where d.artifact_id = a.id and d.state = 'submitted') as submitted,
        (select json_group_array(s.signer) from artifact_bound_signatures s
          where s.artifact_id = a.id and s.version_event_id = r.version_event_id and s.content_hash = r.content_hash) as signed
      from artifacts a
      left join artifact_version_projection p on p.artifact_id = a.id and p.version = a.head_version
      left join artifact_revisions r on r.version_event_id = p.version_event_id
      where a.conversation_id = ${sqlString(conversationId)} and a.origin_message_id is not null
      order by a.created_at, a.id;
    `);
    return rows.map(({ version, author, note, archivedAt, draftAuthors, submitted, requiredSigners, signed, ...record }) => ({
      ...record,
      draftAuthors: parseStringArray(draftAuthors),
      submitted: parseStringArray(submitted),
      ...(version !== null && author !== null ? { version: { number: Number(version), author, ...(note ? { note } : {}) } } : {}),
      requiredSigners: parseStringArray(requiredSigners),
      signed: parseStringArray(signed),
      ...(archivedAt ? { archived: true as const } : {})
    }));
  }

  async updateName(
    id: string,
    name: string,
    nameKey: string,
    updatedAt: string,
    event?: ArtifactEventRecord,
    alsoCommitSql?: string
  ): Promise<void> {
    await this.store.artifactDatabase.init();
    await this.store.artifactDatabase.runSql(`
      begin immediate;
      update artifacts
      set name = ${sqlString(name)}, name_key = ${sqlString(nameKey)}, updated_at = ${sqlString(updatedAt)}
      where id = ${sqlString(id)};
      ${event ? insertEventSql(event) : ""}
      ${alsoCommitSql ?? ""}
      commit;
    `);
  }

  async updateAccess(
    id: string,
    access: { owner: string; contributors: string[]; requiredSigners: string[]; labels: string[] },
    updatedAt: string,
    alsoCommitSql?: string
  ): Promise<void> {
    await this.store.artifactDatabase.init();
    await this.store.artifactDatabase.runSql(`
      begin immediate;
      update artifacts
      set
        owner = ${sqlString(access.owner)},
        contributors_json = ${sqlString(JSON.stringify(access.contributors))},
        required_signers_json = ${sqlString(JSON.stringify(access.requiredSigners))},
        labels_json = ${sqlString(JSON.stringify(access.labels))},
        updated_at = ${sqlString(updatedAt)}
      where id = ${sqlString(id)};
      ${alsoCommitSql ?? ""}
      commit;
    `);
  }

  async updateRationale(id: string, rationale: string | undefined, updatedAt: string, alsoCommitSql?: string): Promise<void> {
    await this.store.artifactDatabase.init();
    await this.store.artifactDatabase.runSql(`
      begin immediate;
      update artifacts set rationale = ${sqlString(rationale)}, updated_at = ${sqlString(updatedAt)} where id = ${sqlString(id)};
      ${alsoCommitSql ?? ""}
      commit;
    `);
  }

  /** The locked text is the document's own field too, measured on its head version; with it, what is asked about it. */
  async updateLocks(id: string, locks: readonly ArtifactLock[], decisions: readonly ArtifactDecision[], alsoCommitSql?: string): Promise<void> {
    await this.store.artifactDatabase.init();
    await this.store.artifactDatabase.runSql(`
      begin immediate;
      update artifacts set locks_json = ${sqlString(listText(locks))}, decisions_json = ${sqlString(listText(decisions))} where id = ${sqlString(id)};
      ${alsoCommitSql ?? ""}
      commit;
    `);
  }

  /** A file came or went: no version of the document. */
  async updateFiles(id: string, files: readonly ArtifactFile[], updatedAt: string, alsoCommitSql?: string): Promise<void> {
    await this.store.artifactDatabase.init();
    await this.store.artifactDatabase.runSql(`
      begin immediate;
      update artifacts set files_json = ${sqlString(listText(files))}, updated_at = ${sqlString(updatedAt)} where id = ${sqlString(id)};
      ${alsoCommitSql ?? ""}
      commit;
    `);
  }

  /** The files of every document, or of one chat's. */
  async files(conversationId?: string): Promise<ArtifactFile[]> {
    await this.store.artifactDatabase.init();
    const rows = await this.store.artifactDatabase.queryJson<Pick<ArtifactRow, "filesJson">>(
      `select files_json as filesJson from artifacts where files_json is not null${conversationId === undefined ? "" : ` and conversation_id = ${sqlString(conversationId)}`};`
    );
    return rows.flatMap(({ filesJson }) => parseFiles(filesJson));
  }

  async touch(id: string, updatedAt: string): Promise<void> {
    await this.store.artifactDatabase.init();
    await this.store.artifactDatabase.runSql(`update artifacts set updated_at = ${sqlString(updatedAt)} where id = ${sqlString(id)};`);
  }

  async updateArchived(
    id: string,
    archivedAt: string | undefined,
    updatedAt: string,
    event?: ArtifactEventRecord,
    alsoCommitSql?: string
  ): Promise<void> {
    await this.store.artifactDatabase.init();
    await this.store.artifactDatabase.runSql(`
      begin immediate;
      update artifacts
      set archived_at = ${sqlString(archivedAt)}, updated_at = ${sqlString(updatedAt)}
      where id = ${sqlString(id)};
      ${event ? insertEventSql(event) : ""}
      ${alsoCommitSql ?? ""}
      commit;
    `);
  }
}
