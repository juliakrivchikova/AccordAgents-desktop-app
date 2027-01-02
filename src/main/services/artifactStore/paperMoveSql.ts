import { createHash } from "node:crypto";
import { ARTIFACT_USER_MEMBER, type VersionMarks } from "../../../shared/types";
import { revisionInsertSql } from "../artifactRevisions";
import { listText } from "./artifactRows";
import { sqlString } from "./sqlText";
import type { ArtifactEventRecord, FrozenMarks, PaperMove } from "./types";

const marksText = (marks: VersionMarks): string => JSON.stringify(marks);
export const marksHashOf = (marks: VersionMarks): string => createHash("sha256").update(marksText(marks)).digest("hex").slice(0, 32);

export const marksInsertSql = (artifactId: string, { versionEventId, marks }: FrozenMarks, condition = "1"): string =>
  `insert or replace into artifact_revision_marks(version_event_id, artifact_id, marks_json, marks_hash)
    select ${sqlString(versionEventId)}, ${sqlString(artifactId)}, ${sqlString(marksText(marks))}, ${sqlString(marksHashOf(marks))} where ${condition};`;

const standsAt = (id: string, edit: string | undefined): string =>
  `exists(select 1 from artifacts where id = ${sqlString(id)} and json_extract(paper_json, '$.edit') is ${sqlString(edit)})`;

/** True once the move is done, inside its own commit. */
export const paperMovedSql = ({ record }: Pick<PaperMove, "record">): string => standsAt(record.id, record.paper.edit);

/**
 * One change of a paper: its next Draft, an answer in it, a version out of it.
 * Everything of it is written while the paper stands exactly as it was decided
 * on, and all of it or nothing: the row of the paper goes last of what is
 * guarded, and what follows runs only when that row was written by this move.
 */
export function paperMoveSql(move: PaperMove, condition = "1"): string {
  const { from, record, head, revisions, frozen, signature } = move;
  const id = sqlString(record.id);
  const version = Math.floor(record.headVersion);
  const isProjected = (number: number, eventId: string): string =>
    `exists(select 1 from artifact_version_projection where artifact_id = ${id} and version = ${Math.floor(number)} and version_event_id = ${sqlString(eventId)})`;
  const stands = `(${condition}) and ${standsAt(record.id, from.record.paper?.edit)}
    and (select head_version from artifacts where id = ${id}) = ${Math.floor(from.record.headVersion)}${from.head ? ` and ${isProjected(from.record.headVersion, from.head)}` : ""}`;
  const moved = paperMovedSql(move);
  const isOut = record.paper.head === "published" && (version > from.record.headVersion || (version === from.record.headVersion && from.record.paper?.head === "draft"));
  // The User's computer follows a change of locked text from the text it was made in.
  const needed = (record.locks ?? []).flatMap(({ made = [] }) => made.flatMap(({ base }) => (base ? [sqlString(base)] : [])));
  return [
    ...revisions.map((revision) => revisionInsertSql(revision, stands)),
    ...frozen.map((marks) => marksInsertSql(record.id, marks, stands)),
    `update artifacts set head_version = ${version}, lifecycle = ${sqlString(record.lifecycle)}, updated_at = ${sqlString(record.updatedAt)},
      required_signers_json = ${sqlString(JSON.stringify(record.requiredSigners))}, locks_json = ${sqlString(listText(record.locks))},
      decisions_json = ${sqlString(listText(record.decisions))}, files_json = ${sqlString(listText(record.files))}, paper_json = ${sqlString(JSON.stringify(record.paper))}
      where id = ${id} and ${stands};`,
    ...(head === from.head ? [] : [
      `delete from artifact_version_projection where artifact_id = ${id} and version >= ${version} and ${moved};`,
      `insert into artifact_version_projection(artifact_id, version, version_event_id) select ${id}, ${version}, ${sqlString(head)} where ${moved};`,
      // What stands with the head version is the paper's own; of the edits of one Draft, the last has its sources.
      `delete from artifact_revision_marks where version_event_id = ${sqlString(head)} and ${moved};`,
      ...(from.head && version === from.record.headVersion
        ? [`update artifact_bound_sources set version_event_id = ${sqlString(head)} where artifact_id = ${id} and version_event_id = ${sqlString(from.head)} and ${moved};`] : [])
    ]),
    ...(isOut ? [
      // A paper of before Drafts may have been signed with its questions open: that was no signature of this version.
      `delete from artifact_bound_signatures where artifact_id = ${id} and version_event_id = ${sqlString(head)} and ${moved};`,
      `delete from artifact_revisions where artifact_id = ${id} and draft = 1 and original_version < ${version} and ${moved}
        and not exists(select 1 from artifact_version_projection p where p.version_event_id = artifact_revisions.version_event_id)
        ${needed.length ? `and version_event_id not in (${needed.join(", ")})` : ""};`
    ] : []),
    ...(signature ? [`insert or ignore into artifact_bound_signatures(artifact_id, version_event_id, content_hash, signer, signed_at)
      select artifact_id, version_event_id, content_hash, ${sqlString(signature.signer)}, ${sqlString(signature.signedAt)} from artifact_revisions
      where artifact_id = ${id} and version_event_id = ${sqlString(signature.versionEventId)} and content_hash = ${sqlString(signature.contentHash)} and ${moved};`] : [])
  ].join("\n");
}

/** The note of a change in the chat's outbox, when the change was made. */
export const eventIfSql = (event: ArtifactEventRecord, condition: string): string => `
  insert or ignore into artifact_event_outbox (id, conversation_id, artifact_id, kind, actor, content, created_at, delivered_at)
  select ${sqlString(event.id)}, ${sqlString(event.conversationId)}, ${sqlString(event.artifactId)}, ${sqlString(event.kind)}, ${sqlString(event.actor)},
    ${sqlString(event.content)}, ${sqlString(event.createdAt)}, NULL where ${condition};`;

/** Who signed the head of a paper of before statuses, as the rows of a question inside one over `artifacts`. */
const HEAD_SIGNERS_SQL = `select s.signer from artifact_bound_signatures s join artifact_version_projection p on p.version_event_id = s.version_event_id
  where p.artifact_id = artifacts.id and p.version = artifacts.head_version`;
const ASKS_SQL = "exists(select 1 from json_each(coalesce(decisions_json, '[]')) asked where json_extract(asked.value, '$.answer') is null)";

/** Where the papers of before statuses stand (the User, 2026-12-31): one that asks something is a Draft, any other is
 *  published, and it is there to be signed when somebody was asked to sign it. Signed by her, unasked too, it is signed:
 *  a member who had not signed it yet is asked no more. */
export const ADOPT_STATUSES_SQL = `update artifacts set required_signers_json = case when json_array_length(required_signers_json) = 0 then '["${ARTIFACT_USER_MEMBER}"]' else (
    select json_group_array(signer) from (
      select value as signer from json_each(artifacts.required_signers_json) where value in (${HEAD_SIGNERS_SQL}) union select '${ARTIFACT_USER_MEMBER}')) end
  where paper_json is null and lifecycle = 'published' and '${ARTIFACT_USER_MEMBER}' in (${HEAD_SIGNERS_SQL}) and (json_array_length(required_signers_json) = 0 or not ${ASKS_SQL});
update artifacts set paper_json = json_object(
  'head', case when lifecycle = 'collecting_drafts' or ${ASKS_SQL} then 'draft' else 'published' end,
  'signable', json(case when lifecycle = 'collecting_drafts' or json_array_length(required_signers_json) > 0 then 'true' else 'false' end)
) where paper_json is null;`;
