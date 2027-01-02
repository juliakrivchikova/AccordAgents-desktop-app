import { isArtifactDecision, isArtifactLock } from "../../../shared/hubOps";
import { isArtifactFile } from "../../../shared/paperFiles";
import type { ArtifactDecision, ArtifactFile, ArtifactLock } from "../../../shared/types";
import { jsonColumn } from "../sqliteSession";
import type { ArtifactDraftRecord, ArtifactEventRecord, ArtifactRecord, ArtifactVersionSourceRecord, StoredPaper } from "./types";

export interface ArtifactRow {
  id: string;
  conversationId: string;
  name: string;
  owner: string;
  contributorsJson: string;
  requiredSignersJson: string;
  labelsJson: string;
  lifecycle: "collecting_drafts" | "published";
  allowedDraftAuthorsJson: string;
  requiredDraftAuthorsJson: string;
  audiencePolicyJson: string;
  draftRosterRevision: number;
  headVersion: number;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  originMessageId: string | null;
  rationale: string | null;
  subject: string | null;
  locksJson: string | null;
  decisionsJson: string | null;
  filesJson: string | null;
  paperJson: string | null;
}

export interface ArtifactDraftRow {
  id: string;
  artifactId: string;
  author: string;
  state: ArtifactDraftRecord["state"];
  content: string;
  readersJson: string;
  editRevision: number;
  supersedesDraftId: string | null;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  forVersion?: number | null;
}

export interface ArtifactVersionSourceRow extends Omit<ArtifactVersionSourceRecord, "exclusionRationale"> {
  exclusionRationale: string | null;
}

export interface ArtifactEventRow extends Omit<ArtifactEventRecord, "deliveredAt"> {
  deliveredAt: string | null;
}

export function parseStringArray(json: string): string[] {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

function parseRows<T>(json: string | null, isRow: (value: unknown) => value is T): T[] {
  try {
    const parsed: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isRow) : [];
  } catch {
    return [];
  }
}

export const parseLocks = (json: string | null): ArtifactLock[] => parseRows(json, isArtifactLock);
export const parseDecisions = (json: string | null): ArtifactDecision[] => parseRows(json, isArtifactDecision);
export const parseFiles = (json: string | null): ArtifactFile[] => parseRows(json, isArtifactFile);

/** Where a paper stands: written by this program alone, so a text that is none is no state at all. */
export function parsePaper(json: string | null | undefined): StoredPaper | undefined {
  try {
    const paper = JSON.parse(json ?? "null") as StoredPaper | null;
    return paper && (paper.head === "draft" || paper.head === "published") ? paper : undefined;
  } catch {
    return undefined;
  }
}

export const paperText = (paper: StoredPaper | undefined): string | undefined => paper && JSON.stringify(paper);

/** A column's value: nothing where the list is empty. */
export const listText = (rows: readonly (ArtifactLock | ArtifactDecision | ArtifactFile)[] | undefined): string | undefined => (rows?.length ? JSON.stringify(rows) : undefined);

export function parseAudiencePolicy(json: string): ArtifactRecord["audiencePolicyByAuthor"] {
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: ArtifactRecord["audiencePolicyByAuthor"] = {};
    for (const [author, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        continue;
      }
      const policy = value as Record<string, unknown>;
      result[author] = {
        allowedReaders: Array.isArray(policy.allowedReaders)
          ? policy.allowedReaders.filter((entry): entry is string => typeof entry === "string")
          : [],
        requiredReaders: Array.isArray(policy.requiredReaders)
          ? policy.requiredReaders.filter((entry): entry is string => typeof entry === "string")
          : []
      };
    }
    return result;
  } catch {
    return {};
  }
}

/** The number of the version in force of a paper `a`: the head, or the one before a Draft. */
export const IN_FORCE_SQL = "(a.head_version - coalesce(json_extract(a.paper_json, '$.head') = 'draft', 0))";

export const ARTIFACT_SELECT = `
  select
    id,
    conversation_id as conversationId,
    name,
    owner,
    contributors_json as contributorsJson,
    required_signers_json as requiredSignersJson,
    labels_json as labelsJson,
    lifecycle,
    allowed_draft_authors_json as allowedDraftAuthorsJson,
    required_draft_authors_json as requiredDraftAuthorsJson,
    audience_policy_json as audiencePolicyJson,
    draft_roster_revision as draftRosterRevision,
    head_version as headVersion,
    created_at as createdAt,
    updated_at as updatedAt,
    archived_at as archivedAt,
    origin_message_id as originMessageId,
    rationale,
    subject,
    ${jsonColumn("locks_json", "locksJson")},
    ${jsonColumn("decisions_json", "decisionsJson")},
    ${jsonColumn("files_json", "filesJson")},
    ${jsonColumn("paper_json", "paperJson")}
  from artifacts
`;

export const DRAFT_SELECT = `
  select
    id,
    artifact_id as artifactId,
    author,
    state,
    content,
    readers_json as readersJson,
    edit_revision as editRevision,
    supersedes_draft_id as supersedesDraftId,
    created_at as createdAt,
    updated_at as updatedAt,
    submitted_at as submittedAt,
    for_version as forVersion
  from artifact_drafts
`;
