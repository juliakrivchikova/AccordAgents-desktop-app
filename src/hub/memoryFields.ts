import { createHash } from "node:crypto";
import {
  MEMORY_BODY_MAX_BYTES,
  MEMORY_DESCRIPTION_MAX_CHARS,
  MEMORY_RUNBOOK_NEEDS_DESCRIPTION,
  MEMORY_NO_STATUS_NOTES,
  MEMORY_SOURCE_MAX_CHARS,
  MEMORY_TAG_MAX_CHARS,
  MEMORY_TAGS_MAX,
  MEMORY_TITLE_MAX_CHARS,
  isMemoryMemberScope,
  isMemoryNoteKind,
  isMemoryScope,
  isMemoryWrittenKind,
  memoryDescriptionText,
  normalizeMemoryTags,
  type MemoryError,
  type MemoryNote,
  type MemoryNoteKind,
  type MemoryScope
} from "../shared/memory";
import type { MemberContext } from "./hubMemory";
import { NOTE_ID } from "./memoryNoteIds";

/** A note's fields as a member or the owner's copy gives them, checked the
 *  same way on every path (hubMemory's writes and imports). */
export interface ValidFields {
  kind: MemoryNoteKind;
  scope: MemoryScope;
  scopeKey: string;
  title: string;
  body: string;
  tags: string[];
  source?: string;
  awaitingRepository: boolean;
  loadFullContent: boolean;
  /** Only a runbook's. */
  description?: string;
}

/** `skills`: the asking app gives runbooks with a description as skills, so
 *  a runbook it writes must have one; an older app's keeps none. */
export function validFields(
  input: { kind: unknown; scope: unknown; title: unknown; body: unknown; tags: unknown; source?: unknown; awaitingRepository: unknown; loadFullContent: unknown;
    description?: unknown; skills?: boolean; scopeKey?: string },
  member: MemberContext
): ValidFields | MemoryError {
  // Checked on every path (a change as well as a new note): a tool's schema
  // is not enforced before it reaches the server.
  if (!isMemoryWrittenKind(input.kind)) return { code: "invalid_request", message: input.kind === "status" ? MEMORY_NO_STATUS_NOTES : "kind is runbook or article." };
  if (!isMemoryMemberScope(input.scope)) return { code: "invalid_request", message: "scope is global, project, role or chat." };
  if (typeof input.title !== "string" || typeof input.body !== "string") return { code: "invalid_request", message: "title and body are text." };
  if (typeof input.awaitingRepository !== "boolean") return { code: "invalid_request", message: "awaitingRepository is true or false." };
  if (typeof input.loadFullContent !== "boolean") return { code: "invalid_request", message: "loadFullContent is true or false." };
  const title = input.title.replace(/\s+/g, " ").trim();
  if (!title) return { code: "invalid_request", message: "The note needs a title." };
  if ([...title].length > MEMORY_TITLE_MAX_CHARS) return { code: "invalid_request", message: `Keep the title under ${MEMORY_TITLE_MAX_CHARS} characters.` };
  const body = input.body.trim();
  if (!body) return { code: "invalid_request", message: "The note needs a body." };
  if (Buffer.byteLength(body) > MEMORY_BODY_MAX_BYTES) return { code: "invalid_request", message: `Keep the note under ${MEMORY_BODY_MAX_BYTES / 1024} KB; split it or put it in the repository.` };
  if (!Array.isArray(input.tags)) return { code: "invalid_request", message: "tags is a list of words." };
  const tags = normalizeMemoryTags(input.tags);
  if (tags.length > MEMORY_TAGS_MAX) return { code: "invalid_request", message: `Use at most ${MEMORY_TAGS_MAX} tags.` };
  if (tags.some((tag) => [...tag].length > MEMORY_TAG_MAX_CHARS)) return { code: "invalid_request", message: `Keep every tag under ${MEMORY_TAG_MAX_CHARS} characters.` };
  let source: string | undefined;
  if (input.source !== undefined && input.source !== null) {
    if (typeof input.source !== "string" || [...input.source].length > MEMORY_SOURCE_MAX_CHARS) return { code: "invalid_request", message: `Keep the source under ${MEMORY_SOURCE_MAX_CHARS} characters.` };
    source = input.source.trim() || undefined;
  }
  if (input.description !== undefined && input.description !== null && typeof input.description !== "string") {
    return { code: "invalid_request", message: "description is text." };
  }
  // An article has none: a description given with one is a mistake to say.
  const description = input.kind === "runbook" ? memoryDescriptionText(input.description) : undefined;
  if (input.kind !== "runbook" && memoryDescriptionText(input.description)) return { code: "invalid_request", message: "Only a runbook has a description." };
  if (description && [...description].length > MEMORY_DESCRIPTION_MAX_CHARS) {
    return { code: "invalid_request", message: `Keep the description under ${MEMORY_DESCRIPTION_MAX_CHARS} characters.` };
  }
  if (input.kind === "runbook" && !description && input.skills === true) return { code: "invalid_request", message: MEMORY_RUNBOOK_NEEDS_DESCRIPTION };
  if ([title, body, ...tags, source ?? "", description ?? ""].some((text) => text.includes("\u0000"))) return { code: "invalid_request", message: "The note has a NUL character." };
  if (input.awaitingRepository && input.scope !== "project") {
    return { code: "invalid_request", message: "Only a project note waits for the repository." };
  }
  let scopeKey = input.scopeKey;
  if (scopeKey === undefined) {
    if (input.scope === "global") scopeKey = "";
    else if (input.scope === "chat") scopeKey = member.conversationId;
    else if (input.scope === "role") {
      if (!member.roleId) return { code: "invalid_request", message: "This member has no role to keep a role note for." };
      scopeKey = member.roleId;
    } else {
      if (!member.projectPath) return { code: "invalid_request", message: "This chat has no project: name the project the note concerns with project (its folder name)." };
      scopeKey = member.projectPath;
    }
  }
  return { kind: input.kind, scope: input.scope, scopeKey, title, body, tags, ...(source ? { source } : {}), awaitingRepository: input.awaitingRepository,
    loadFullContent: input.loadFullContent, ...(description ? { description } : {}) };
}

/** A note from the owner's copy, checked as strictly as a member's write
 *  (it may be old, or from another build): undefined when it is not one. */
export function importableNote(item: Partial<MemoryNote> | undefined): (MemoryNote & { scopeKey: string }) | undefined {
  if (!item || typeof item !== "object") return undefined;
  if (typeof item.id !== "string" || !NOTE_ID.test(item.id) || !isMemoryNoteKind(item.kind) || !isMemoryScope(item.scope)) return undefined;
  if (typeof item.title !== "string" || typeof item.body !== "string" || !item.title.trim() || [...item.title].length > MEMORY_TITLE_MAX_CHARS) return undefined;
  if (!item.body.trim() || Buffer.byteLength(item.body) > MEMORY_BODY_MAX_BYTES) return undefined;
  if (item.kind === "status" && item.scope === "global") return undefined;
  if (typeof item.author !== "string" || typeof item.updatedBy !== "string" || !item.author || item.author.length > 64 || item.updatedBy.length > 64) return undefined;
  if (!Number.isSafeInteger(item.version) || Number(item.version) < 1) return undefined;
  if (!isTime(item.createdAt) || !isTime(item.updatedAt) || (item.verifiedAt !== undefined && !isTime(item.verifiedAt)) ||
      (item.lastReadAt !== undefined && !isTime(item.lastReadAt)) ||
      (item.archivedAt !== undefined && !isTime(item.archivedAt))) return undefined;
  const tags = normalizeMemoryTags(Array.isArray(item.tags) ? item.tags : []);
  if (tags.length > MEMORY_TAGS_MAX || tags.some((tag) => [...tag].length > MEMORY_TAG_MAX_CHARS)) return undefined;
  if (item.source !== undefined && (typeof item.source !== "string" || [...item.source].length > MEMORY_SOURCE_MAX_CHARS)) return undefined;
  const description = item.kind === "runbook" ? memoryDescriptionText(item.description) : undefined;
  if (description && [...description].length > MEMORY_DESCRIPTION_MAX_CHARS) return undefined;
  const scopeKey = item.scope === "project" ? item.projectPath
    : item.scope === "role" ? item.roleId
    : item.scope === "chat" ? item.conversationId
    : item.scope === "unmatched" ? item.unmatchedFolder
    : "";
  if (typeof scopeKey !== "string" || (item.scope !== "global" && !scopeKey)) return undefined;
  const texts = [
    item.id, item.title, item.body, item.author, item.updatedBy, item.createdAt, item.updatedAt, scopeKey,
    item.source ?? "", item.verifiedAt ?? "", item.lastReadAt ?? "", item.archivedAt ?? "", description ?? "", ...tags
  ];
  if (texts.some((text) => typeof text !== "string" || text.includes("\u0000"))) return undefined;
  return {
    id: item.id, kind: item.kind, scope: item.scope, scopeKey, title: item.title.replace(/\s+/g, " ").trim(), body: item.body, tags,
    author: item.author, updatedBy: item.updatedBy, version: Number(item.version), createdAt: item.createdAt, updatedAt: item.updatedAt,
    awaitingRepository: item.awaitingRepository === true && item.scope === "project",
    ...(item.loadFullContent === true ? { loadFullContent: true } : {}),
    ...(description ? { description } : {}),
    ...(typeof item.source === "string" && item.source ? { source: item.source } : {}),
    ...(typeof item.verifiedAt === "string" ? { verifiedAt: item.verifiedAt } : {}),
    ...(typeof item.lastReadAt === "string" ? { lastReadAt: item.lastReadAt } : {}),
    ...(typeof item.archivedAt === "string" ? { archivedAt: item.archivedAt } : {})
  };
}

/** A time as the server writes it (ISO 8601): the stale-status sweep compares them as text. */
export function isTime(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value) && !Number.isNaN(Date.parse(value));
}

/** A retry key that is the member's own: the same requestId from another
 *  member, chat or device is another key. */
export function requestKey(member: MemberContext, requestId: string): string {
  return createHash("sha256").update(`${member.deviceId}\n${member.conversationId}\n${member.participantId}\n${requestId}`).digest("hex").slice(0, 32);
}

/** What a request asked, to tell a retry from a reuse of its requestId. */
export function requestHash(request: object): string {
  const fields = request as Record<string, unknown>;
  const asked = ["noteId", "baseVersion", "kind", "title", "body", "tags", "scope", "source", "awaitingRepository", "verified"]
    .map((field) => [field, fields[field] ?? null]);
  // Only when named: a request without it keeps the hash it had before.
  if (fields.project !== undefined) asked.push(["project", fields.project]);
  if (fields.loadFullContent !== undefined) asked.push(["loadFullContent", fields.loadFullContent]);
  if (fields.description !== undefined) asked.push(["description", fields.description]);
  return createHash("sha256").update(JSON.stringify(asked)).digest("hex").slice(0, 32);
}
