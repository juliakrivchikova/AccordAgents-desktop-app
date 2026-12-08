import type { HubDevice } from "../shared/hubProtocol";
import { memoryTitleKey, type HubMemoryRequest, type MemoryNote, type MemoryResult } from "../shared/memory";
import { claudeFolderFromText, codexCwdFromBody } from "./hubCliMemory";
import { BUMP_SQL, SEQ_SQL, SUMMARY_COLUMNS, noteOf, parseTags, quote, summaryOf, type Row } from "./memoryRows";
import { NOTE_ID, noteIdMissing } from "./memoryNoteIds";
import { invalid } from "./memoryValidation";
import type { HubSemantic } from "./semantic/hubSemantic";

/** What the owner's scope change needs from HubMemory: its database and
 *  log, and the index by meaning to add or drop the note from. */
export interface OwnerScopeDeps {
  query<T>(sql: string): Promise<T[]>;
  run(sql: string): Promise<void>;
  now(): Date;
  log(event: string, payload: Record<string, unknown>): void;
  semantic(): HubSemantic | undefined;
}

/** Owner-only scope change from Settings → Memory (e.g. promoting an
 *  unmatched CLI import to global or assigning it to a project). Sets
 *  `updated_by = 'owner'` and bumps version so CLI sync respects it. */
export async function ownerSetScope(deps: OwnerScopeDeps, request: Extract<HubMemoryRequest, { action: "owner-set-scope" }>, device: HubDevice): Promise<MemoryResult<MemoryNote>> {
  if (typeof request.noteId !== "string" || !NOTE_ID.test(request.noteId)) return invalid(noteIdMissing("to move"));
  if (request.scope !== "global" && request.scope !== "project" && request.scope !== "unmatched") {
    return invalid("scope is global, project or unmatched.");
  }
  const rows = await deps.query<Row>(`select ${SUMMARY_COLUMNS}, body from member_memory_notes where id = ${quote(request.noteId)};`);
  const row = rows[0];
  if (!row) return { ok: false, error: { code: "not_found", message: "There is no such note." } };
  if (row.archivedAt || row.kind === "status") return invalid("An archived note cannot change scope.");
  let scopeKey = "";
  if (request.scope === "project") {
    const projectPath = typeof request.projectPath === "string" ? request.projectPath.trim() : "";
    if (!projectPath || projectPath.includes("\u0000") || projectPath.length > 4096) return invalid("Choose a project folder for a project note.");
    scopeKey = projectPath;
  } else if (request.scope === "unmatched") {
    scopeKey = row.scope === "unmatched"
      ? row.scopeKey
      : (claudeFolderFromText(row.source ?? "") ?? codexCwdFromBody(row.body ?? "") ?? "unmatched");
  }
  if (row.scope === request.scope && row.scopeKey === scopeKey) return { ok: true, value: noteOf(row) };
  const duplicate = (await deps.query<Row>(`select ${SUMMARY_COLUMNS} from member_memory_notes where archived_at is null
    and kind = ${quote(row.kind)} and scope = ${quote(request.scope)} and scope_key = ${quote(scopeKey)}
    and title_key = ${quote(memoryTitleKey(row.title))} and id <> ${quote(row.id)} limit 1;`))[0];
  if (duplicate) {
    return {
      ok: false,
      error: {
        code: "duplicate",
        message: `A ${duplicate.kind} titled "${duplicate.title}" already exists there.`,
        current: summaryOf(duplicate)
      }
    };
  }
  const now = deps.now().toISOString();
  const awaitingRepo = request.scope === "project" ? Number(row.awaitingRepository) : 0;
  // Keep create_request_key so replaying the original create never creates a
  // duplicate copy in the old scope (create() checks current visibility);
  // clear last_request so an update replay cannot bypass visibility.
  await deps.run(`${BUMP_SQL} update member_memory_notes set scope = ${quote(request.scope)}, scope_key = ${quote(scopeKey)},
    awaiting_repository = ${awaitingRepo}, updated_by = 'owner', version = version + 1, updated_at = ${quote(now)},
    last_request = null,
    change_seq = ${SEQ_SQL} where id = ${quote(row.id)} and version = ${row.version};`);
  const after = (await deps.query<Row>(`select ${SUMMARY_COLUMNS}, body from member_memory_notes where id = ${quote(row.id)};`))[0];
  if (!after) return { ok: false, error: { code: "not_found", message: "The note was deleted meanwhile." } };
  deps.log("hub.memory.scope-updated", { noteId: row.id, scope: request.scope, version: after.version, deviceId: device.deviceId });
  if (request.scope === "unmatched") deps.semantic()?.noteRemoved(row.id);
  else deps.semantic()?.noteChanged({ id: after.id, title: after.title, tags: parseTags(after.tagsJson), body: after.body ?? "" });
  return { ok: true, value: noteOf(after) };
}
