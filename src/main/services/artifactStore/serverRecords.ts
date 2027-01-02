import type { HubArtifactDraftRow, HubArtifactRecord, HubArtifactRevisionMeta, HubArtifactState } from "../../../shared/hubOps";
import type { PaperPublished, PaperState } from "../../../shared/types";
import { sqlString } from "./sqlText";
import type { ArtifactDraftRecord, ArtifactRecord, StoredPaper } from "./types";

export const REVISION_META_COLUMNS = `artifact_id as artifactId, version_event_id as versionEventId, original_version as originalVersion,
  base_version_event_id as baseVersionEventId, content_hash as contentHash, author, note, created_at as createdAt,
  (select marks_hash from artifact_revision_marks m where m.version_event_id = artifact_revisions.version_event_id) as marksHash,
  (select json_extract(marks_json, '$.published') from artifact_revision_marks m where m.version_event_id = artifact_revisions.version_event_id) as published`;

export interface RevisionMetaRow {
  artifactId: string;
  versionEventId: string;
  originalVersion: number;
  baseVersionEventId: string | null;
  contentHash: string;
  author: string;
  note: string | null;
  createdAt: string;
  marksHash?: string | null;
  /** As JSON. */
  published?: string | null;
}

export function revisionMeta(row: RevisionMetaRow): HubArtifactRevisionMeta {
  return {
    artifactId: row.artifactId,
    versionEventId: row.versionEventId,
    originalVersion: Number(row.originalVersion),
    ...(row.baseVersionEventId ? { baseVersionEventId: row.baseVersionEventId } : {}),
    contentHash: row.contentHash,
    author: row.author,
    ...(row.note !== null && row.note !== undefined ? { note: row.note } : {}),
    createdAt: row.createdAt,
    ...(row.marksHash ? { marksHash: row.marksHash } : {}),
    ...(row.published ? { published: JSON.parse(row.published) as PaperPublished } : {})
  };
}

export function hubRecord(record: ArtifactRecord): HubArtifactRecord {
  const { archivedAt, originMessageId, rationale, subject, locks, decisions, files, paper, ...rest } = record;
  return {
    ...rest, ...(archivedAt ? { archivedAt } : {}), ...(originMessageId ? { originMessageId } : {}), ...(rationale ? { rationale } : {}),
    ...(subject ? { subject } : {}), ...(locks?.length ? { locks } : {}), ...(decisions?.length ? { decisions } : {}), ...(files?.length ? { files } : {}),
    ...(paper ? { paper: paperState(paper) } : {})
  };
}

/** Where a paper stands, without what the server keeps to itself. */
export function paperState({ asked: _asked, takenDown: _takenDown, edit: _edit, hers: _hers, refused: _refused, notNow: _notNow, ...state }: StoredPaper): PaperState {
  return state;
}

export function hubDraft(draft: ArtifactDraftRecord): HubArtifactDraftRow {
  const { supersedesDraftId, submittedAt, forVersion, ...rest } = draft;
  return { ...rest, ...(supersedesDraftId ? { supersedesDraftId } : {}), ...(submittedAt ? { submittedAt } : {}), ...(forVersion ? { forVersion } : {}) };
}

export function draftInsertSql(draft: HubArtifactDraftRow, artifactId: string, condition?: string): string {
  return `insert into artifact_drafts (id, artifact_id, author, state, content, readers_json, edit_revision, supersedes_draft_id, created_at, updated_at, submitted_at, for_version)
    select ${sqlString(draft.id)}, ${sqlString(artifactId)}, ${sqlString(draft.author)}, ${sqlString(draft.state)}, ${sqlString(draft.content)},
      ${sqlString(JSON.stringify(draft.readers))}, ${Math.floor(draft.editRevision)}, ${sqlString(draft.supersedesDraftId)}, ${sqlString(draft.createdAt)},
      ${sqlString(draft.updatedAt)}, ${sqlString(draft.submittedAt)}, ${draft.forVersion ? Math.floor(draft.forVersion) : "NULL"}
    ${condition ? `where ${condition}` : ""};`;
}

/** Why a document as the server sent it cannot be held as it is, or
 *  undefined when it can. */
export function serverStateProblem(state: HubArtifactState): string | undefined {
  const known = new Set(state.revisions.map((revision) => revision.versionEventId));
  if (state.projection.some((row) => !known.has(row.versionEventId)) || state.projection.length !== state.record.headVersion) {
    return `Document ${state.record.id} from the server numbers a revision it does not list.`;
  }
  return undefined;
}

/** Statements that drop documents from this copy (by an id list or a
 *  subquery of ids), without marking their chat deleted. */
export function forgetSql(ids: string): string {
  return `
    delete from artifact_bound_sources where artifact_id in ${ids};
    delete from artifact_bound_signatures where artifact_id in ${ids};
    delete from artifact_revision_marks where artifact_id in ${ids};
    delete from artifact_version_projection where artifact_id in ${ids};
    delete from artifact_drafts where artifact_id in ${ids};
    delete from artifact_revisions where artifact_id in ${ids};
    delete from artifacts where id in ${ids};
  `;
}
