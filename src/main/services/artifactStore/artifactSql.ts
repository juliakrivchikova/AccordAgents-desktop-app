import { type ArtifactDraftRow, type ArtifactRow, listText, parseAudiencePolicy, parseDecisions, parseFiles, parseLocks, parseStringArray } from "./artifactRows";
import { sqlString } from "./sqlText";
import { revisionInsertSql, revisionProjectionInsertSql, type ArtifactRevision } from "../artifactRevisions";
import type { ArtifactDraftRecord, ArtifactEventRecord, ArtifactOperationRecord, ArtifactRecord, HeadMarks } from "./types";

export function operationCommittedSql(operation: ArtifactOperationRecord): string {
  return operationAppliedSql(operation);
}

/** The statements that delete a chat's documents and keep them deleted (a
 *  late write for the chat is refused by the tombstone), to commit with
 *  the chat's own deletion. */
export function deleteByConversationSql(conversationId: string, deletedAt: string): string {
  const artifacts = `(select id from artifacts where conversation_id = ${sqlString(conversationId)})`;
  return `
      insert or ignore into artifact_conversation_tombstones (conversation_id, deleted_at)
      values (${sqlString(conversationId)}, ${sqlString(deletedAt)});
      delete from artifact_version_sources where artifact_id in ${artifacts};
      delete from artifact_bound_sources where artifact_id in ${artifacts};
      delete from artifact_bound_signatures where artifact_id in ${artifacts};
      delete from artifact_version_projection where artifact_id in ${artifacts};
      delete from artifact_revisions where artifact_id in ${artifacts};
      delete from artifact_signatures where artifact_id in ${artifacts};
      delete from artifact_versions where artifact_id in ${artifacts};
      delete from artifact_drafts where artifact_id in ${artifacts};
      delete from artifact_event_outbox where conversation_id = ${sqlString(conversationId)};
      delete from artifact_operations where conversation_id = ${sqlString(conversationId)};
      delete from artifacts where conversation_id = ${sqlString(conversationId)};
    `;
}

/** What the User answered (and the locks, when a request about one is closed with it), written
 *  with the message that carries it: no version, and the document keeps its time. */
export const marksUpdateSql = (id: string, { decisions, locks }: Pick<HeadMarks, "decisions" | "locks">, condition = "1"): string =>
  `update artifacts set decisions_json = ${sqlString(listText(decisions))}${locks ? `, locks_json = ${sqlString(listText(locks))}` : ""} where id = ${sqlString(id)} and (${condition});`;

/** The next version, written while the one it is based on is the current one. Its last statement tells by `changes()` whether it was. */
export function nextVersionSql(revision: ArtifactRevision, marks: HeadMarks, condition = "1"): string {
  const [id, version] = [sqlString(revision.artifactId), Math.floor(revision.version)];
  const isProjected = (number: number, eventId: string | undefined): string =>
    `exists(select 1 from artifact_version_projection where artifact_id = ${id} and version = ${number} and version_event_id = ${sqlString(eventId)})`;
  return `
      ${revisionInsertSql(revision, `(${condition}) and (select head_version from artifacts where id = ${id}) = ${version - 1} and ${isProjected(version - 1, revision.baseVersionEventId)}`)}
      ${revisionProjectionInsertSql(revision)}
      update artifacts
      set head_version = ${version}, updated_at = ${sqlString(revision.createdAt)}, locks_json = ${sqlString(listText(marks.locks))},
        decisions_json = ${sqlString(listText(marks.decisions))}${marks.files ? `, files_json = ${sqlString(listText(marks.files))}` : ""}
      where id = ${id} and head_version = ${version - 1} and ${isProjected(version, revision.versionEventId)};`;
}

export function recordFromRow(row: ArtifactRow): ArtifactRecord {
  const [locks, decisions, files] = [parseLocks(row.locksJson), parseDecisions(row.decisionsJson), parseFiles(row.filesJson)];
  return {
    id: row.id,
    conversationId: row.conversationId,
    name: row.name,
    owner: row.owner,
    contributors: parseStringArray(row.contributorsJson),
    requiredSigners: parseStringArray(row.requiredSignersJson),
    labels: parseStringArray(row.labelsJson),
    lifecycle: row.lifecycle === "collecting_drafts" ? "collecting_drafts" : "published",
    allowedDraftAuthors: parseStringArray(row.allowedDraftAuthorsJson),
    requiredDraftAuthors: parseStringArray(row.requiredDraftAuthorsJson),
    audiencePolicyByAuthor: parseAudiencePolicy(row.audiencePolicyJson),
    draftRosterRevision: typeof row.draftRosterRevision === "number"
      ? row.draftRosterRevision
      : Number.parseInt(String(row.draftRosterRevision), 10) || 0,
    headVersion: typeof row.headVersion === "number" ? row.headVersion : Number.parseInt(String(row.headVersion), 10) || 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    archivedAt: row.archivedAt ?? undefined,
    ...(row.originMessageId ? { originMessageId: row.originMessageId } : {}),
    ...(row.rationale ? { rationale: row.rationale } : {}),
    ...(row.subject ? { subject: row.subject } : {}),
    ...(locks.length ? { locks } : {}),
    ...(decisions.length ? { decisions } : {}),
    ...(files.length ? { files } : {})
  };
}

export function draftFromRow(row: ArtifactDraftRow): ArtifactDraftRecord {
  return {
    id: row.id,
    artifactId: row.artifactId,
    author: row.author,
    state: row.state,
    content: row.content,
    readers: parseStringArray(row.readersJson),
    editRevision: typeof row.editRevision === "number" ? row.editRevision : Number.parseInt(String(row.editRevision), 10) || 0,
    supersedesDraftId: row.supersedesDraftId ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    submittedAt: row.submittedAt ?? undefined
  };
}

export function insertOperationSql(operation: ArtifactOperationRecord): string {
  return `
      insert or ignore into artifact_operations (
        conversation_id, artifact_id, actor, operation_kind, operation_id,
        request_hash, result_json, applied, created_at
      ) values (
        ${sqlString(operation.conversationId)}, ${sqlString(operation.artifactId)}, ${sqlString(operation.actor)},
        ${sqlString(operation.operationKind)}, ${sqlString(operation.operationId)},
        ${sqlString(operation.requestHash)}, ${sqlString(operation.resultJson)}, 0,
        ${sqlString(operation.createdAt)}
      );
    `;
}

export function operationIdentitySql(operation: ArtifactOperationRecord): string {
  return `conversation_id = ${sqlString(operation.conversationId)}
      and actor = ${sqlString(operation.actor)}
      and operation_kind = ${sqlString(operation.operationKind)}
      and operation_id = ${sqlString(operation.operationId)}`;
}

export function operationPendingSql(operation: ArtifactOperationRecord): string {
  return `exists (
      select 1 from artifact_operations
      where ${operationIdentitySql(operation)}
        and request_hash = ${sqlString(operation.requestHash)}
        and result_json = ${sqlString(operation.resultJson)}
        and applied = 0
    )`;
}

export function operationAppliedSql(operation: ArtifactOperationRecord): string {
  return `exists (
      select 1 from artifact_operations
      where ${operationIdentitySql(operation)}
        and request_hash = ${sqlString(operation.requestHash)}
        and result_json = ${sqlString(operation.resultJson)}
        and applied = 1
    )`;
}

export function deletePendingOperationSql(operation: ArtifactOperationRecord): string {
  return `delete from artifact_operations
      where ${operationIdentitySql(operation)}
        and request_hash = ${sqlString(operation.requestHash)}
        and result_json = ${sqlString(operation.resultJson)}
        and applied = 0;`;
}

export function insertEventSql(event: ArtifactEventRecord): string {
  return `
      insert or ignore into artifact_event_outbox (
        id, conversation_id, artifact_id, kind, actor, content, created_at, delivered_at
      ) values (
        ${sqlString(event.id)}, ${sqlString(event.conversationId)}, ${sqlString(event.artifactId)},
        ${sqlString(event.kind)}, ${sqlString(event.actor)}, ${sqlString(event.content)},
        ${sqlString(event.createdAt)}, ${sqlString(event.deliveredAt)}
      );
    `;
}
