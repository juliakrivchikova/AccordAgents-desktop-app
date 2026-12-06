import { randomUUID } from "node:crypto";
import type { ChatSearchService } from "../main/services/chatSearch";
import type { StorageService } from "../main/services/storage";
import type { HubDevice } from "../shared/hubProtocol";
import type { ChatParticipant, Conversation } from "../shared/types";
import {
  MEMORY_EXPORT_PAGE,
  MEMORY_FULL_NOTES_MAX_BYTES,
  MEMORY_INDEX_MAX_BYTES,
  MEMORY_INDEX_MAX_TAGS,
  MEMORY_LIST_MAX,
  MEMORY_LIVE_NOTES_MAX,
  MEMORY_PICK_MAX,
  MEMORY_PROJECT_MAX_CHARS,
  MEMORY_NO_STATUS_NOTES,
  MEMORY_SWEEP_INTERVAL_MS,
  MEMORY_TAGS_MAX_LISTED,
  MEMORY_TAG_MAX_CHARS,
  MEMORY_TAGS_MAX,
  isMemoryMemberScope,
  isMemoryScope,
  isMemoryWrittenKind,
  memoryFullNoteText,
  memoryIndexLine,
  memoryOwnCliPlaces,
  memoryProjectName,
  memoryProjectsNamed,
  memoryShortIds,
  memoryTitleKey,
  normalizeMemoryTags,
  type HubMemoryRequest,
  type MemoryError,
  type MemoryExportValue,
  type MemoryFullNote,
  type MemoryFullNotesValue,
  type MemoryImportValue,
  type MemoryIndexValue,
  type MemoryMemberRef,
  type MemoryNote,
  type MemoryNoteSummary,
  type MemoryOwnerListValue,
  type MemoryPickValue,
  type MemoryResult,
  type MemorySearchHit,
  type MemorySearchValue,
  type MemoryTagCount,
  type MemoryTagsValue
} from "../shared/memory";
import { homeDeviceId } from "./hubOps";
import { HubCliMemory, claudeFolderFromText, codexCwdFromBody, legacyUnmatchedFolder } from "./hubCliMemory";
import { nearFirst, pickedNearFirst, placedScore } from "./memoryRanking";
import { BUMP_SQL, SEQ_SQL, SUMMARY_COLUMNS, noteOf, parseTags, quote, searchText, summaryOf, type Row } from "./memoryRows";
import { NOTE_ID, noteIdMissing, noteNamed } from "./memoryNoteIds";
import {
  QUERY_RULE,
  clampLimit,
  denied,
  invalid,
  normalizeHandle,
  searchWords,
  validQuery,
  type MemberContext
} from "./memoryValidation";
import { importableNote, isTime, requestHash, requestKey, validFields, type ValidFields } from "./memoryFields";
import { candidateAnchors, rankCounted, searchWords as wordsAsked, snippetOf, wordCounts, type SearchWord } from "./memoryWordSearch";
import type { HubSemantic, PrintableNote } from "./semantic/hubSemantic";
import { searchProjectChats } from "./semantic/projectChatSearch";
import { NOTE_PASSAGE_CHARS, QUERY_MAX_CHARS, passageRanges, takeTurns } from "./semantic/semanticVectors";

export type { MemberContext };

const SCHEMA_SQL = `
  create table if not exists member_memory_notes (
    id text primary key,
    kind text not null,
    title text not null,
    title_key text not null,
    tags_json text not null,
    scope text not null,
    scope_key text not null,
    source text,
    author text not null,
    updated_by text not null,
    version integer not null,
    created_at text not null,
    updated_at text not null,
    verified_at text,
    last_read_at text,
    awaiting_repository integer not null default 0,
    -- Every session gets the note in full (loadFullContent).
    load_full_content integer not null default 0,
    archived_at text,
    -- The order of changes, for the owner's copy (export).
    change_seq integer not null default 0,
    -- The member's own retry keys (device, chat, member and its requestId),
    -- with what the request asked, so a retry is told from a reuse.
    create_request_key text unique,
    create_request_hash text,
    last_request text,
    -- Large columns last: filters and sorting never read past them.
    body text not null,
    search_text text not null
  );
  create index if not exists member_memory_notes_scope on member_memory_notes(scope, scope_key);
  create index if not exists member_memory_notes_live on member_memory_notes(archived_at, kind, updated_at);
`;
/** Columns added after the table was first made (a server from an earlier build). */
const ADDED_COLUMNS: Array<{ column: string; definition: string }> = [
  { column: "change_seq", definition: "integer not null default 0" },
  { column: "load_full_content", definition: "integer not null default 0" }
];
const CHANGE_INDEX_SQL = "create index if not exists member_memory_notes_changes on member_memory_notes(change_seq, id);";
/** The order of changes only goes up (a delete never frees a number), and a
 *  deleted note is kept as a mark with its place, so the owner's copy learns
 *  of every change and every deletion. */
const ORDER_SQL = `
  create table if not exists member_memory_counter (key text primary key, value integer not null);
  create table if not exists member_memory_deleted (id text primary key, change_seq integer not null, deleted_at text not null);
  create index if not exists member_memory_deleted_changes on member_memory_deleted(change_seq, id);
  insert or ignore into member_memory_counter(key, value) values ('change_seq',
    max((select coalesce(max(change_seq), 0) from member_memory_notes), (select coalesce(max(change_seq), 0) from member_memory_deleted)));
`;

const DAY_MS = 24 * 60 * 60_000;
/** Notes counted for a search before the server answers other requests. */
const COUNT_BATCH = 50;
/**
 * Notes picked for a message by meaning (prints of 1536 numbers), tuned on
 * the User's notes and messages (2026-11-26: 37 queries with known answers,
 * 60 of her real messages): a note at least this close, and close to the
 * closest one, fits. Her real messages got notes about one time in five,
 * and nothing for "ok", "done" or "I'm home".
 */
const PICK_MIN = 0.4;
const PICK_GAP = 0.07;
/** A note further than this in meaning is not given by a search (it may
 *  still come for a word it holds). */
const SEARCH_MEANING_MIN = 0.15;
const PICK_PRINT_TIMEOUT_MS = 3_000;
/** The message put into English for picking: within the time above, a
 *  late translation leaves the message as written. */
const PICK_TRANSLATE_TIMEOUT_MS = 1_500;
/** Less time than this left of the pick's: its English is not printed (the
 *  device waits 4 s for the whole pick). */
const PICK_ENGLISH_PRINT_MIN_MS = 800;
const SEARCH_PRINT_TIMEOUT_MS = 4_000;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
/** Notes copied from a CLI's own memory (the CLI memory sync) carry it:
 *  they come last in the list a session starts with. */
const CLI_MEMORY_TAG = "cli-memory";
/** The list apps before 2026-11-27 ask for (shortIndex). */
const SHORT_INDEX_MAX_NOTES = 25;
const SHORT_INDEX_STALE_DAYS = 60;
/** At most this many of the User's projects are named when a member names
 *  one she does not have. */
const PROJECTS_LISTED = 40;

/**
 * Members' long-term memory on the User's server (shared/memory.ts). The
 * server decides who sees and changes a note from its own copy of the chat a
 * member acts in: the member must be in that chat and run on the device that
 * asks (as for documents, Д4), and its role and project are the chat's.
 * Changes are made one at a time, so a version check and its write never
 * interleave with another change.
 */
export class HubMemory {
  private ready?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  /** When stale statuses were last archived (at most every few minutes). */
  private sweptAt?: number;

  private readonly semantic?: HubSemantic;
  private readonly chatSearch?: ChatSearchService;
  /** What members' CLIs remember on their own (shared/cliMemory.ts). */
  private readonly cliMemory: HubCliMemory;

  constructor(
    private readonly storage: StorageService,
    private readonly log: (event: string, payload: Record<string, unknown>) => void = () => undefined,
    private readonly now: () => Date = () => new Date(),
    /** Search by meaning (the User's OpenAI key) and the chats' word index. */
    search: { semantic?: HubSemantic; chatSearch?: ChatSearchService } = {}
  ) {
    this.semantic = search.semantic;
    this.chatSearch = search.chatSearch;
    this.semantic?.setNoteSource({ notesPage: (afterId, limit) => this.notesPage(afterId, limit) });
    this.cliMemory = new HubCliMemory({
      query: (sql) => this.query(sql),
      run: (sql) => this.run(sql),
      now: () => this.now(),
      log: (event, payload) => this.log(event, payload),
      noteChanged: (note) => this.semantic?.noteChanged(note),
      noteRemoved: (id) => this.semantic?.noteRemoved(id),
      machineHosts: (device, projectPath) => this.machineHosts(device, projectPath)
    });
  }

  /** Whether a cloud machine hosts a member in a chat of this project, or
   *  in any chat without one (the chats' members only: a chat's body can be
   *  large). */
  private async machineHosts(device: HubDevice, projectPath: string | undefined): Promise<boolean> {
    if (device.role !== "machine" || !device.machineId) return false;
    const rows = await this.query<{ participantsJson: string | null }>(`select json_extract(coalesce(nullif(body_json, ''), payload_json), '$.metadata.participants') as participantsJson
      from conversations where kind = 'chat' and ${projectPath === undefined ? `instr(coalesce(nullif(body_json, ''), payload_json), ${quote(JSON.stringify(device.machineId))}) > 0` : `repo_path = ${quote(projectPath)}`};`);
    return rows.some((row) => {
      try {
        const participants = JSON.parse(row.participantsJson ?? "[]") as unknown;
        return Array.isArray(participants) && participants.some((participant) => (participant as { homeMachineId?: unknown } | null)?.homeMachineId === device.machineId);
      } catch {
        return false;
      }
    });
  }

  /** Notes not archived and visible to members, by id, as they are printed (HubSemantic). */
  private async notesPage(afterId: string, limit: number): Promise<PrintableNote[]> {
    await this.init();
    const rows = await this.query<{ id: string; title: string; tagsJson: string; body: string }>(`select id, title, tags_json as tagsJson, body
      from member_memory_notes where archived_at is null and scope <> 'unmatched' and id > ${quote(afterId)} order by id limit ${Math.max(1, Math.floor(limit))};`);
    return rows.map((row) => ({ id: row.id, title: row.title, tags: parseTags(row.tagsJson), body: row.body }));
  }

  private init(): Promise<void> {
    this.ready ??= (async () => {
      await this.run(SCHEMA_SQL);
      const columns = new Set((await this.query<{ name: string }>("pragma table_info(member_memory_notes);")).map((row) => row.name));
      for (const added of ADDED_COLUMNS) {
        if (!columns.has(added.column)) await this.run(`alter table member_memory_notes add column ${added.column} ${added.definition};`);
      }
      await this.run(CHANGE_INDEX_SQL);
      await this.run(ORDER_SQL);
      await this.cliMemory.migrateUnmatchedGlobalImports();
    })().catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  private query<T>(sql: string): Promise<T[]> {
    return this.storage.sqlExecutor().queryJson<T>(sql);
  }

  private run(sql: string): Promise<void> {
    return this.storage.sqlExecutor().runSql(sql);
  }

  /** One request from a device on the roster. */
  async handle(device: HubDevice, raw: unknown): Promise<MemoryResult<unknown>> {
    await this.init();
    const request = raw as HubMemoryRequest | undefined;
    if (!request || typeof request !== "object" || typeof (request as { action?: unknown }).action !== "string") {
      return invalid("The memory request has no action.");
    }
    if (device.role === "phone") return denied("The phone does not read or write members' memory.");
    switch (request.action) {
      case "semantic-settings":
      case "semantic-key": {
        if (device.role !== "owner") return denied("Only the computer that set up this server gives it the OpenAI key.");
        if (!this.semantic) return invalid("This server does not search by meaning.");
        if (request.action === "semantic-settings") return { ok: true, value: await this.semantic.view() };
        if (request.remove === true) return { ok: true, value: await this.semantic.removeKey() };
        const set = await this.semantic.setKey(request.key);
        return set.ok ? set : invalid(set.message);
      }
      case "list":
      case "owner-read":
      case "owner-set-scope":
      case "delete":
      case "full-content":
      case "export":
      case "import":
        if (device.role !== "owner") return denied("Only the computer that set up this server looks at every note.");
        if (request.action === "full-content") return this.serialize(() => this.setFullContent(request.noteId, request.loadFullContent, device));
        if (request.action === "list") return this.ownerList(request);
        if (request.action === "owner-read") return this.readNote(request.noteId, undefined);
        if (request.action === "owner-set-scope") return this.serialize(() => this.ownerSetScope(request, device));
        if (request.action === "export") return this.exportNotes(request.after);
        if (request.action === "import") return this.serialize(() => this.importNotes(request.notes, device));
        return this.serialize(() => this.deleteNote(request.noteId, device));
      case "cli-sync":
      case "cli-sync-unmatched":
        // In the same order as members' changes: a version read is never
        // moved on by a change in between.
        return this.serialize(() => this.cliMemory.sync(device, request.entries));
      case "index":
      case "full-notes":
      case "tags":
      case "search":
      case "pick":
      case "chat-search":
      case "read":
      case "write":
      case "archive": {
        const member = await this.member(device, request);
        if ("code" in member) return { ok: false, error: member };
        // In the same order as changes: a version read for a change is never
        // moved on by an archive in between.
        await this.serialize(() => this.sweepIfDue());
        if (request.action === "index") return this.index(member, request);
        if (request.action === "full-notes") return this.fullNotes(member, request);
        if (request.action === "pick") return this.pick(member, request);
        if (request.action === "chat-search") {
          return searchProjectChats({ storage: this.storage, semantic: this.semantic, chatSearch: this.chatSearch, log: this.log }, member, request);
        }
        if (request.action === "tags") return { ok: true, value: { tags: await this.tagsInUse(member, MEMORY_TAGS_MAX_LISTED) } satisfies MemoryTagsValue };
        if (request.action === "search") return this.search(member, request);
        // A note named by its short id (the list's) is the one it starts; for a retry, the one it was made on.
        const retried = request.action === "read" || typeof request.requestId !== "string" ? undefined : requestKey(member, request.requestId);
        const named = request.action === "write" && request.noteId === undefined ? undefined : await noteNamed((sql) => this.query(sql), this.scopeSql(member), request.noteId, retried);
        if (named && typeof named === "object") return { ok: false, error: named };
        if (request.action === "read") return this.readNote(named ?? request.noteId, member);
        if (request.action === "write") return this.serialize(() => this.write(member, named === undefined ? request : { ...request, noteId: named }, device));
        return this.serialize(() => this.archive(member, { ...request, noteId: named ?? request.noteId }, device));
      }
      default:
        return invalid(`Unknown memory action: ${String((request as { action?: unknown }).action).slice(0, 40)}.`);
    }
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async member(device: HubDevice, ref: Partial<MemoryMemberRef>): Promise<MemberContext | MemoryError> {
    if (typeof ref.conversationId !== "string" || typeof ref.participantId !== "string" || !ref.conversationId || !ref.participantId) {
      return { code: "invalid_request", message: "A memory request names the chat and the member it is for." };
    }
    // The chat's members and project only: a chat's body can be megabytes.
    const chat = await this.storage.conversationAccess(ref.conversationId);
    if (!chat || chat.kind !== "chat") return { code: "access_denied", message: "The server has no such chat (yet)." };
    const participants = chat.participants as ChatParticipant[];
    const participant = participants.find((item) => item?.id === ref.participantId);
    if (!participant) return { code: "access_denied", message: "This member is not in the chat." };
    const devices = await this.storage.hub().devices();
    if (homeDeviceId({ metadata: { participants } } as unknown as Conversation, participant.id, devices) !== device.deviceId) {
      return { code: "access_denied", message: `@${participant.handle} runs on another device; only that device reads and writes memory for it.` };
    }
    const projectPath = typeof chat.repoPath === "string" && chat.repoPath.trim() ? chat.repoPath : undefined;
    return {
      conversationId: ref.conversationId,
      participantId: participant.id,
      deviceId: device.deviceId,
      handle: normalizeHandle(participant.handle),
      roleId: participant.roleConfigId || "",
      ...(projectPath ? { projectPath } : {})
    };
  }

  /** What a member may see: global notes and those of its project, role and
   *  chat; never a task status (the User, 2026-12-03: they are archived,
   *  and read only from the archive, when she asks). */
  private visibleSql(member: MemberContext): string {
    return `archived_at is null and kind <> 'status' and ${this.scopeSql(member)}`;
  }

  /** The scopes a member sees, archived or not. */
  private scopeSql(member: MemberContext): string {
    const parts = [
      "scope = 'global'",
      `(scope = 'chat' and scope_key = ${quote(member.conversationId)})`,
      ...(member.roleId ? [`(scope = 'role' and scope_key = ${quote(member.roleId)})`] : []),
      ...(member.projectPath ? [`(scope = 'project' and scope_key = ${quote(member.projectPath)})`] : [])
    ];
    return `(${parts.join(" or ")})`;
  }

  /** No task status is kept (the User, 2026-12-03): one still live (from before, or moved here
   *  with a chat) is archived, looked for at most every few minutes, not on every request. */
  private async sweepIfDue(): Promise<void> {
    const now = this.now();
    if (this.sweptAt !== undefined && now.getTime() - this.sweptAt >= 0 && now.getTime() - this.sweptAt < MEMORY_SWEEP_INTERVAL_MS) return;
    this.sweptAt = now.getTime();
    const stale = "kind = 'status' and archived_at is null";
    const due = await this.query<{ total: number }>(`select count(*) as total from member_memory_notes where ${stale};`);
    if (!Number(due[0]?.total ?? 0)) return;
    await this.run(`${BUMP_SQL} update member_memory_notes set archived_at = ${quote(now.toISOString())}, version = version + 1, updated_by = 'server',
      change_seq = ${SEQ_SQL} where ${stale};`);
  }

  /**
   * The list a session starts with (the User, 2026-11-27: a full index):
   * every note the member sees but task statuses and its own CLI's memory,
   * in the order of MEMORY_INDEX_MAX_BYTES (her preferences; members' notes
   * of the chat's own project, role and chat, those waiting for the
   * repository first; members' global notes; notes copied from the CLIs'
   * memory, the project's first; each by activity), with short ids, cut
   * from the end only past those bytes. Only summaries are read, never bodies.
   */
  private async index(member: MemberContext, request: { picks?: unknown; full?: unknown; ownCliMemory?: unknown }): Promise<MemoryResult<MemoryIndexValue>> {
    // An app older than the server (a machine runtime not upgraded yet) asks
    // without `full` and gets the list it knows how to show.
    if (request.full !== true) return this.shortIndex(member, request.picks === true);
    const picks = request.picks === true && Boolean(this.semantic?.ready());
    const { rows, ordered, shortIds } = await this.listed(member, request.ownCliMemory);
    // Cut as the app writes it, so a server never sends far more than fits.
    const notes: Row[] = [];
    let bytes = 0;
    for (const row of ordered) {
      const size = Buffer.byteLength(memoryIndexLine(summaryOf(row), shortIds.get(row.id))) + 1;
      if (bytes + size > MEMORY_INDEX_MAX_BYTES) break;
      notes.push(row);
      bytes += size;
    }
    const tags = await this.tagsInUse(member, MEMORY_INDEX_MAX_TAGS);
    const full = await this.fullNotesOf(ordered, shortIds);
    return { ok: true, value: { notes: notes.map(summaryOf), more: rows.length - notes.length, ...(tags.length ? { tags } : {}), ...(picks ? { picks: true } : {}), full: true, shortIds: true,
      fullNotes: full.notes, fullNotesMore: full.more } };
  }

  /** Every note the member sees but task statuses and its own CLI's memory,
   *  in the list's order, with the short ids the list gives them. */
  private async listed(member: MemberContext, ownCliMemory: unknown): Promise<{ rows: Row[]; ordered: Row[]; shortIds: Map<string, string> }> {
    // Not what the member's own CLI gives it by itself.
    const own = await this.cliMemory.notesFromPlaces(member.deviceId, memoryOwnCliPlaces(ownCliMemory));
    // Deterministic order: independent of last_read_at so reading a note never shuffles the startup index.
    const rows = (await this.query<Row>(`select ${SUMMARY_COLUMNS} from member_memory_notes where ${this.visibleSql(member)}
      order by case when awaiting_repository = 1 then 0 else 1 end, updated_at desc, id;`)).filter((row) => !own.has(row.id));
    const ordered = rows.map((row, index) => ({ row, index, group: listGroup(row) }))
      .sort((left, right) => left.group - right.group || left.index - right.index)
      .map((entry) => entry.row);
    return { rows, ordered, shortIds: memoryShortIds(ordered.map((row) => row.id)) };
  }

  /** The notes marked to load in full, as many as fit
   *  MEMORY_FULL_NOTES_MAX_BYTES (counted as the app writes them); a note
   *  that does not fit leaves room for a smaller one after it. By the list's
   *  groups (the User's preferences first), then the last changed first: not
   *  by reads, so reading a note does not push another out and bring it back
   *  to every session again. */
  private async fullNotesOf(ordered: Row[], shortIds: Map<string, string>): Promise<MemoryFullNotesValue> {
    const marked = ordered.filter((row) => Number(row.loadFullContent) === 1)
      .sort((left, right) => listGroup(left) - listGroup(right) || (left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0) ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    if (!marked.length) return { notes: [], more: 0 };
    const bodies = new Map((await this.query<{ id: string; body: string }>(
      `select id, body from member_memory_notes where id in (${marked.map((row) => quote(row.id)).join(", ")});`)).map((row) => [row.id, row.body]));
    const notes: MemoryFullNote[] = [];
    let bytes = 0;
    for (const row of marked) {
      const body = bodies.get(row.id);
      if (body === undefined) continue;
      const note: MemoryFullNote = { ...summaryOf(row), body };
      const size = Buffer.byteLength(memoryFullNoteText(note, shortIds.get(row.id))) + 2;
      if (bytes + size > MEMORY_FULL_NOTES_MAX_BYTES) continue;
      notes.push(note);
      bytes += size;
    }
    return { notes, more: marked.length - notes.length };
  }

  /** The notes the member's sessions get in full, as they are now. */
  private async fullNotes(member: MemberContext, request: { ownCliMemory?: unknown }): Promise<MemoryResult<MemoryFullNotesValue>> {
    const { ordered, shortIds } = await this.listed(member, request.ownCliMemory);
    return { ok: true, value: await this.fullNotesOf(ordered, shortIds) };
  }

  /** The owner's switch (Settings → Memory): whether every session gets the
   *  note in full. Not a member's change: the version stays (a member's
   *  change on top of it is no conflict, and a note copied from a CLI's
   *  memory keeps following it); the order of changes moves, so the owner's
   *  copy takes it. */
  private async setFullContent(noteId: unknown, loadFullContent: unknown, device: HubDevice): Promise<MemoryResult<MemoryNote>> {
    if (typeof noteId !== "string" || !NOTE_ID.test(noteId)) return invalid(noteIdMissing("to switch"));
    if (typeof loadFullContent !== "boolean") return invalid("loadFullContent is true or false.");
    const rows = await this.query<{ id: string }>(`select id from member_memory_notes where id = ${quote(noteId)};`);
    if (!rows[0]) return { ok: false, error: { code: "not_found", message: "There is no such note." } };
    await this.run(`${BUMP_SQL} update member_memory_notes set load_full_content = ${loadFullContent ? 1 : 0}, change_seq = ${SEQ_SQL}
      where id = ${quote(noteId)};`);
    this.log("hub.memory.full-content", { noteId, loadFullContent, deviceId: device.deviceId });
    return this.readNote(noteId, undefined);
  }

  /** The list as apps before 2026-11-27 ask for it: the 25 most relevant
   *  (notes waiting for the repository, then those used in the last 60
   *  days), or none while notes are picked for each message. */
  private async shortIndex(member: MemberContext, picks: boolean): Promise<MemoryResult<MemoryIndexValue>> {
    const counted = await this.query<{ total: number }>(`select count(*) as total from member_memory_notes where ${this.visibleSql(member)};`);
    const total = Number(counted[0]?.total ?? 0);
    const tags = await this.tagsInUse(member, MEMORY_INDEX_MAX_TAGS);
    if (picks && this.semantic?.ready()) return { ok: true, value: { notes: [], more: total, ...(tags.length ? { tags } : {}), picks: true } };
    const cutoff = new Date(this.now().getTime() - SHORT_INDEX_STALE_DAYS * DAY_MS).toISOString();
    // Deterministic order without last_read_at for older clients too.
    const activity = "max(updated_at, coalesce(verified_at, ''))";
    const rank = "case when awaiting_repository = 1 and scope = 'project' then 1 else 2 end";
    const rows = await this.query<Row>(`select ${SUMMARY_COLUMNS} from member_memory_notes where ${this.visibleSql(member)}
      and (${rank} < 2 or ${activity} >= ${quote(cutoff)}) order by ${rank}, ${activity} desc, id limit ${SHORT_INDEX_MAX_NOTES};`);
    return { ok: true, value: { notes: rows.map(summaryOf), more: Math.max(0, total - rows.length), ...(tags.length ? { tags } : {}) } };
  }

  /** The tags on the notes a member sees (not archived), most used first:
   *  so members pick a tag already in use instead of a new spelling of it. */
  private async tagsInUse(member: MemberContext, limit: number): Promise<MemoryTagCount[]> {
    const rows = await this.query<{ tag: string; count: number }>(`select tags.value as tag, count(*) as count
      from member_memory_notes, json_each(member_memory_notes.tags_json) as tags
      where ${this.visibleSql(member)} and json_valid(member_memory_notes.tags_json)
      group by tags.value order by count(*) desc, tags.value limit ${Math.max(1, Math.floor(limit))};`);
    return rows.filter((row) => typeof row.tag === "string" && row.tag).map((row) => ({ tag: row.tag, count: Number(row.count) }));
  }

  private async search(member: MemberContext, request: Extract<HubMemoryRequest, { action: "search" }>): Promise<MemoryResult<MemorySearchValue>> {
    if (request.query !== undefined && !validQuery(request.query)) return invalid(QUERY_RULE);
    const words = typeof request.query === "string" ? wordsAsked(request.query) : [];
    // Words are looked for below, ranked. A query with no word in it (only
    // one-letter words or signs) keeps the notes holding all it has, as before.
    const filters = this.filters(words.length ? { ...request, query: undefined } : request);
    if ("code" in filters) return { ok: false, error: filters };
    const limit = clampLimit(request.limit);
    // The archive (old task statuses, swept yet or not) only when asked for.
    const archive = `(archived_at is not null or kind = 'status') and ${this.scopeSql(member)}`;
    const where = `${request.archived === true ? archive : this.visibleSql(member)}${filters.sql}`;
    const activity = "max(updated_at, coalesce(verified_at, ''), coalesce(last_read_at, ''))";
    if (!words.length) {
      const rows = await this.query<Row>(`select ${SUMMARY_COLUMNS} from member_memory_notes where ${where} order by ${activity} desc limit ${limit};`);
      this.log("hub.memory.search", { conversationId: member.conversationId, found: rows.length });
      return { ok: true, value: { notes: rows.map(summaryOf), ranking: "any-word", ...(request.archived === true ? { archived: true } : {}) } };
    }
    // With the User's OpenAI key: the closest in meaning and the best by
    // words take turns, meaning first (a name or an id asked is not buried).
    // Both with the chat's own notes first at similar relevance (memoryRanking).
    const [byWords, meaning] = await Promise.all([
      this.rankByWords(where, words),
      this.semantic?.enabled() && request.archived !== true ? this.rankByMeaning(request.query as string, where) : Promise.resolve(undefined)
    ]);
    const wordOrder: Array<{ row: Row; part?: number }> = byWords.map((row) => ({ row }));
    const ordered = meaning?.length ? takeTurns<{ row: Row; part?: number }>(meaning, wordOrder, (item) => item.row.id) : wordOrder;
    const top = ordered.slice(0, limit);
    const bodies = new Map<string, string>();
    if (top.length) {
      const read = await this.query<{ id: string; body: string }>(`select id, body from member_memory_notes where id in (${top.map((item) => quote(item.row.id)).join(", ")});`);
      for (const row of read) bodies.set(row.id, row.body);
    }
    const notes: MemorySearchHit[] = top.map((item) => ({ ...summaryOf(item.row), snippet: snippetOf(passageOf(bodies.get(item.row.id) ?? "", item.part), words) }));
    const ranking = meaning?.length ? "meaning" : "any-word";
    this.log("hub.memory.search", { conversationId: member.conversationId, found: notes.length, words: words.length, ranking });
    return { ok: true, value: { notes, ranking, ...(request.archived === true ? { archived: true } : {}) } };
  }

  /** The notes holding any word asked, best match first. */
  private async rankByWords(where: string, words: SearchWord[]): Promise<Array<Row & { activity: string }>> {
    const activity = "max(updated_at, coalesce(verified_at, ''), coalesce(last_read_at, ''))";
    // Candidates: the notes holding any word's first letters (all its forms
    // hold them). Their search text is read to rank them; bodies only for the
    // notes given back.
    const holds = candidateAnchors(words).map((anchor) => `instr(search_text, ${quote(anchor)}) > 0`).join(" or ");
    const rows = await this.query<Row & { activity: string; searchText: string }>(`select ${SUMMARY_COLUMNS}, ${activity} as activity, search_text as searchText
      from member_memory_notes where ${where} and (${holds});`);
    const corpus = await this.query<{ total: number; averageLength: number | null }>(`select count(*) as total, avg(length(search_text)) as averageLength
      from member_memory_notes where ${where};`);
    // Counted a few notes at a time: on a server full of long notes this takes
    // a while, and other requests are answered meanwhile.
    const counted: Array<{ note: (typeof rows)[number]; counts: number[] }> = [];
    for (const [index, row] of rows.entries()) {
      if (index > 0 && index % COUNT_BATCH === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      counted.push({ note: row, counts: wordCounts(row.searchText, words) });
    }
    const ranked = rankCounted(counted, words, { total: Number(corpus[0]?.total ?? rows.length), averageLength: Number(corpus[0]?.averageLength ?? 0) })
      .map((item) => ({ note: item.note, placed: placedScore(item.score, isNear(item.note), "words") }));
    // The chat's own notes first at similar scores; equal scores: the most
    // recently active first, as without words.
    ranked.sort((left, right) => right.placed - left.placed || (left.note.activity < right.note.activity ? 1 : left.note.activity > right.note.activity ? -1 : 0));
    return ranked.map((item) => item.note);
  }

  /** The notes closest in meaning to a query, with the passage that is
   *  closest; undefined when OpenAI did not answer (search goes by words). */
  private async rankByMeaning(query: string, where: string): Promise<Array<{ row: Row; part: number }> | undefined> {
    const print = await this.semantic?.printQuery(query, SEARCH_PRINT_TIMEOUT_MS);
    if (!print || !this.semantic) return undefined;
    const rows = await this.query<Row>(`select ${SUMMARY_COLUMNS} from member_memory_notes where ${where};`);
    const scores = this.semantic.noteCloseness(print, rows.map((row) => row.id));
    // Close enough by itself; the chat's own notes first at similar closeness.
    return nearFirst(rows.flatMap((row) => {
      const score = scores.get(row.id);
      return score && score.score >= SEARCH_MEANING_MIN ? [{ item: { row, part: score.part }, score: score.score, near: isNear(row) }] : [];
    }), "meaning");
  }

  /**
   * The notes that fit a message, by meaning: only those close enough, at
   * most a few, none the member was given in its session already (unless
   * changed since). With no key, or when OpenAI does not answer, none.
   */
  private async pick(member: MemberContext, request: Extract<HubMemoryRequest, { action: "pick" }>): Promise<MemoryResult<MemoryPickValue>> {
    // Not now (no key, notes still printed, OpenAI not answering): said so,
    // and the member's device gives the list instead for a while.
    if (!this.semantic?.ready()) return { ok: true, value: { enabled: false, notes: [] } };
    if (typeof request.text !== "string" || request.text.includes("\u0000")) return invalid("Give the message's text to pick notes for.");
    const shown = new Map<string, number>();
    if (request.shown !== undefined) {
      if (!Array.isArray(request.shown) || request.shown.length > MEMORY_LIVE_NOTES_MAX) return invalid("shown lists the notes given already, by id and version.");
      for (const item of request.shown) if (item && typeof item.id === "string" && Number.isSafeInteger(item.version)) shown.set(item.id, item.version);
    }
    // As written and in English, whatever the language (notes are mostly in
    // English, some in the User's own): each note is as close as the closer.
    // Both asked at once; a message with no print does not wait for its English.
    // The English one only within the time the pick has (the device waits
    // for it), and its failure stops nothing (no back-off for search).
    const started = Date.now();
    const translating = this.semantic.inEnglish(request.text, PICK_TRANSLATE_TIMEOUT_MS);
    const print = await this.semantic.printQuery(request.text.slice(0, QUERY_MAX_CHARS), PICK_PRINT_TIMEOUT_MS);
    if (!print) return { ok: true, value: { enabled: false, notes: [] } };
    const english = await translating;
    const left = PICK_PRINT_TIMEOUT_MS - (Date.now() - started);
    const englishPrint = english && english !== request.text.trim() && left >= PICK_ENGLISH_PRINT_MIN_MS
      ? await this.semantic.printQuery(english, left, { optional: true })
      : undefined;
    // Not the member's own CLI memory (the list's notes), nor a note its
    // sessions have in full already (one marked that does not fit is a line
    // of the list, and can be picked).
    const { ordered, shortIds } = await this.listed(member, request.ownCliMemory);
    const whole = new Set((await this.fullNotesOf(ordered, shortIds)).notes.map((note) => note.id));
    const visible = ordered.filter((row) => !whole.has(row.id));
    const scores = this.semantic.noteCloseness(print, visible.map((row) => row.id));
    const englishScores = englishPrint ? this.semantic.noteCloseness(englishPrint, visible.map((row) => row.id)) : undefined;
    const scored = visible.flatMap((row) => {
      const asWritten = scores.get(row.id)?.score;
      const inEnglish = englishScores?.get(row.id)?.score;
      const score = asWritten === undefined ? inEnglish : inEnglish === undefined ? asWritten : Math.max(asWritten, inEnglish);
      return score === undefined ? [] : [{ item: row, score, near: isNear(row) }];
    });
    const closest = scored.reduce((best, entry) => Math.max(best, entry.score), 0);
    // The chat's own notes first at similar closeness (memoryRanking); each
    // still close enough by itself.
    const picked = pickedNearFirst(scored, { min: PICK_MIN, gap: PICK_GAP, max: MEMORY_PICK_MAX }, (row) => shown.get(row.id) === Number(row.version));
    const rows = picked.length
      ? await this.query<Row>(`select ${SUMMARY_COLUMNS} from member_memory_notes where id in (${picked.map((entry) => quote(entry.item.id)).join(", ")}) and ${this.visibleSql(member)};`)
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const notes = picked.flatMap((entry) => {
      const row = byId.get(entry.item.id);
      return row ? [summaryOf(row)] : [];
    });
    this.log("hub.memory.pick", { conversationId: member.conversationId, picked: notes.length, closest: Math.round(closest * 1000) / 1000, translated: Boolean(englishPrint) });
    return { ok: true, value: { enabled: true, notes, shortIds: true } };
  }

  private filters(request: { query?: unknown; tags?: unknown; tag?: unknown; kind?: unknown; scope?: unknown }, allowUnmatched = false): { sql: string } | MemoryError {
    let sql = "";
    if (request.query !== undefined) {
      if (!validQuery(request.query)) return { code: "invalid_request", message: QUERY_RULE };
      for (const word of searchWords(request.query)) sql += ` and instr(search_text, ${quote(word)}) > 0`;
    }
    const tags = request.tags !== undefined ? request.tags : request.tag !== undefined ? [request.tag] : undefined;
    if (tags !== undefined) {
      if (!Array.isArray(tags) || tags.length > MEMORY_TAGS_MAX || tags.some((tag) => typeof tag !== "string" || tag.includes("\u0000") || tag.length > MEMORY_TAG_MAX_CHARS)) {
        return { code: "invalid_request", message: "Give at most a dozen short tags to search by." };
      }
      for (const tag of normalizeMemoryTags(tags)) sql += ` and instr(tags_json, ${quote(JSON.stringify(tag))}) > 0`;
    }
    if (request.kind !== undefined) {
      if (!isMemoryWrittenKind(request.kind)) return { code: "invalid_request", message: request.kind === "status" ? MEMORY_NO_STATUS_NOTES : "kind is runbook or article." };
      sql += ` and kind = ${quote(request.kind)}`;
    }
    if (request.scope !== undefined) {
      if (!isMemoryScope(request.scope) || (!allowUnmatched && !isMemoryMemberScope(request.scope))) {
        return { code: "invalid_request", message: allowUnmatched ? "scope is global, project, role, chat or unmatched." : "scope is global, project, role or chat." };
      }
      sql += ` and scope = ${quote(request.scope)}`;
    }
    return { sql };
  }

  private async readNote(noteId: unknown, member: MemberContext | undefined): Promise<MemoryResult<MemoryNote>> {
    if (typeof noteId !== "string" || !NOTE_ID.test(noteId)) return invalid(noteIdMissing("to read"));
    // A member reads an archived note of its places too (it was given its id
    // by a search of the archive); it says archivedAt.
    const where = member ? ` and ${this.scopeSql(member)}` : "";
    const rows = await this.query<Row>(`select ${SUMMARY_COLUMNS}, body from member_memory_notes where id = ${quote(noteId)}${where};`);
    const row = rows[0];
    if (!row) return { ok: false, error: { code: "not_found", message: "There is no such note, or it is not one this member sees." } };
    if (member) {
      const readAt = this.now().toISOString();
      // Bump change_seq (not version) so the owner's mirror receives lastReadAt without affecting edit concurrency or CLI sync.
      await this.serialize(() => this.run(`${BUMP_SQL} update member_memory_notes set last_read_at = ${quote(readAt)}, change_seq = ${SEQ_SQL} where id = ${quote(noteId)};`));
      return { ok: true, value: noteOf({ ...row, lastReadAt: readAt }) };
    }
    return { ok: true, value: noteOf(row) };
  }

  private async write(member: MemberContext, request: Extract<HubMemoryRequest, { action: "write" }>, device: HubDevice): Promise<MemoryResult<MemoryNote>> {
    if (typeof request.requestId !== "string" || !REQUEST_ID.test(request.requestId)) return invalid("A write carries a requestId of letters, digits and .:_- only.");
    // A change names the version it is based on: without noteId it is a
    // change whose note is not named (a member sent `id`), never a new note.
    if (request.noteId === undefined && request.baseVersion !== undefined) return invalid(`${noteIdMissing("to change")} Omit baseVersion to write a new note.`);
    return request.noteId === undefined ? this.create(member, request, device) : this.update(member, request, device);
  }

  private async create(member: MemberContext, request: Extract<HubMemoryRequest, { action: "write" }>, device: HubDevice): Promise<MemoryResult<MemoryNote>> {
    const key = requestKey(member, request.requestId);
    const hash = requestHash(request);
    // A retry of this member's own create: the note it made. If the owner
    // later moved the note out of this member's visibility, refuse instead of
    // leaking edits or re-publishing a duplicate copy.
    const again = await this.query<Row>(`select ${SUMMARY_COLUMNS}, body, create_request_hash as createRequestHash from member_memory_notes
      where create_request_key = ${quote(key)};`);
    if (again[0]) {
      if (again[0].createRequestHash !== hash) return invalid("This requestId was already used for another note; send a new one or none.");
      const visible = await this.query<{ id: string }>(`select id from member_memory_notes where id = ${quote(again[0].id)} and ${this.scopeSql(member)};`);
      // If the member no longer sees this note, allow idempotent retry only for
      // an untouched cross-project create (version 1); once moved or edited
      // elsewhere, never leak its body or re-create a duplicate.
      if (!visible[0] && !(request.project !== undefined && Number(again[0].version) === 1)) {
        return { ok: false, error: { code: "not_found", message: "There is no such note, or it is not one this member sees." } };
      }
      return { ok: true, value: noteOf(again[0]) };
    }
    if (request.kind === undefined || request.scope === undefined || request.title === undefined || request.body === undefined) {
      return invalid("A new note has a kind, a scope, a title and a body.");
    }
    const project = await this.projectAsked(request.project, request.scope);
    if (typeof project === "object") return { ok: false, error: project };
    const fields = validFields({
      kind: request.kind, scope: request.scope, title: request.title, body: request.body, tags: request.tags ?? [],
      source: request.source, awaitingRepository: request.awaitingRepository ?? false, loadFullContent: request.loadFullContent ?? false,
      ...(project !== undefined ? { scopeKey: project } : {})
    }, member);
    if ("code" in fields) return { ok: false, error: fields };
    const duplicate = await this.duplicateOf(fields, undefined, member);
    if (duplicate) return { ok: false, error: duplicate };
    // Count only member-visible live notes so hidden unmatched imports cannot block members.
    const live = await this.query<{ total: number }>("select count(*) as total from member_memory_notes where archived_at is null and scope <> 'unmatched';");
    if (Number(live[0]?.total ?? 0) >= MEMORY_LIVE_NOTES_MAX) {
      return invalid(`Your server already keeps ${MEMORY_LIVE_NOTES_MAX} notes. Archive notes that no longer hold, or merge this one into an existing note.`);
    }
    const id = randomUUID();
    const now = this.now().toISOString();
    await this.run(`${BUMP_SQL} insert into member_memory_notes(id, kind, title, title_key, tags_json, scope, scope_key, source, author, updated_by,
      version, created_at, updated_at, verified_at, awaiting_repository, load_full_content, create_request_key, create_request_hash, last_request, change_seq, body, search_text) values (
      ${quote(id)}, ${quote(fields.kind)}, ${quote(fields.title)}, ${quote(memoryTitleKey(fields.title))}, ${quote(JSON.stringify(fields.tags))},
      ${quote(fields.scope)}, ${quote(fields.scopeKey)}, ${fields.source ? quote(fields.source) : "null"}, ${quote(member.handle)}, ${quote(member.handle)},
      1, ${quote(now)}, ${quote(now)}, ${quote(now)}, ${fields.awaitingRepository ? 1 : 0}, ${fields.loadFullContent ? 1 : 0}, ${quote(key)}, ${quote(hash)}, ${quote(`${key}:${hash}`)},
      ${SEQ_SQL}, ${quote(fields.body)}, ${quote(searchText(fields))});`);
    this.log("hub.memory.created", { noteId: id, kind: fields.kind, scope: fields.scope, deviceId: device.deviceId, conversationId: member.conversationId });
    this.semantic?.noteChanged({ id, title: fields.title, tags: fields.tags, body: fields.body });
    return this.readNote(id, undefined);
  }

  private async update(member: MemberContext, request: Extract<HubMemoryRequest, { action: "write" }>, device: HubDevice): Promise<MemoryResult<MemoryNote>> {
    if (typeof request.noteId !== "string" || !NOTE_ID.test(request.noteId)) return invalid(`${noteIdMissing("to change")} Omit noteId to write a new note.`);
    const key = requestKey(member, request.requestId);
    const done = `${key}:${requestHash(request)}`;
    // A note this member sees; one it no longer sees only when this very
    // change made it so (it moved the note to another project) and its
    // answer was lost.
    const rows = await this.query<Row>(`select ${SUMMARY_COLUMNS}, body, last_request as lastRequest from member_memory_notes
      where id = ${quote(request.noteId)} and (${this.visibleSql(member)} or (archived_at is null and last_request = ${quote(done)}));`);
    const row = rows[0];
    if (!row) return { ok: false, error: { code: "not_found", message: "There is no such note, or it is not one this member sees." } };
    // The same change sent again (its answer was lost): it is done already.
    if (row.lastRequest === done) return { ok: true, value: noteOf(row) };
    if (row.lastRequest?.startsWith(`${key}:`)) return invalid("This requestId was already used for another change; send a new one or none.");
    if (!Number.isSafeInteger(request.baseVersion)) return invalid("A change names the version it is based on (baseVersion).");
    if (request.baseVersion !== row.version) {
      return { ok: false, error: { code: "conflict", message: `The note changed since version ${request.baseVersion}; it is at version ${row.version} now. Read it again and redo the change on top of it.`, current: summaryOf(row) } };
    }
    const current = noteOf(row);
    const project = await this.projectAsked(request.project, request.scope ?? current.scope);
    if (typeof project === "object") return { ok: false, error: project };
    const scopeKey = project ?? (request.scope === undefined ? row.scopeKey : undefined);
    const fields = validFields({
      kind: request.kind ?? current.kind,
      scope: request.scope ?? current.scope,
      title: request.title ?? current.title,
      body: request.body ?? current.body,
      tags: request.tags ?? current.tags,
      source: request.source !== undefined ? request.source : current.source,
      awaitingRepository: request.awaitingRepository ?? current.awaitingRepository,
      loadFullContent: request.loadFullContent ?? current.loadFullContent === true,
      ...(scopeKey !== undefined ? { scopeKey } : {})
    }, member);
    if ("code" in fields) return { ok: false, error: fields };
    const duplicate = await this.duplicateOf(fields, row.id, member);
    if (duplicate) return { ok: false, error: duplicate };
    const now = this.now().toISOString();
    await this.run(`${BUMP_SQL} update member_memory_notes set kind = ${quote(fields.kind)}, title = ${quote(fields.title)}, title_key = ${quote(memoryTitleKey(fields.title))},
      body = ${quote(fields.body)}, tags_json = ${quote(JSON.stringify(fields.tags))}, search_text = ${quote(searchText(fields))},
      scope = ${quote(fields.scope)}, scope_key = ${quote(fields.scopeKey)}, source = ${fields.source ? quote(fields.source) : "null"},
      awaiting_repository = ${fields.awaitingRepository ? 1 : 0}, load_full_content = ${fields.loadFullContent ? 1 : 0}, updated_by = ${quote(member.handle)}, version = version + 1,
      updated_at = ${quote(now)}${request.verified === true ? `, verified_at = ${quote(now)}` : ""}, last_request = ${quote(done)},
      change_seq = ${SEQ_SQL} where id = ${quote(row.id)} and version = ${row.version};`);
    const after = await this.query<Row>(`select ${SUMMARY_COLUMNS}, body, last_request as lastRequest from member_memory_notes where id = ${quote(row.id)};`);
    // Changed meanwhile (deleted in Settings, or moved on): never reported as done.
    if (!after[0]) return { ok: false, error: { code: "not_found", message: "The note was deleted meanwhile." } };
    if (after[0].lastRequest !== done) {
      return { ok: false, error: { code: "conflict", message: `The note changed meanwhile; it is at version ${after[0].version} now. Read it again and redo the change on top of it.`, current: summaryOf(after[0]) } };
    }
    this.log("hub.memory.updated", { noteId: row.id, version: row.version + 1, deviceId: device.deviceId, conversationId: member.conversationId });
    this.semantic?.noteChanged({ id: row.id, title: fields.title, tags: fields.tags, body: fields.body });
    return { ok: true, value: noteOf(after[0]) };
  }

  private async archive(member: MemberContext, request: Extract<HubMemoryRequest, { action: "archive" }>, device: HubDevice): Promise<MemoryResult<MemoryNoteSummary>> {
    if (typeof request.requestId !== "string" || !REQUEST_ID.test(request.requestId)) return invalid("An archive carries a requestId of letters, digits and .:_- only.");
    if (typeof request.noteId !== "string" || !NOTE_ID.test(request.noteId)) return invalid(noteIdMissing("to archive"));
    const done = `${requestKey(member, request.requestId)}:${requestHash({ noteId: request.noteId })}`;
    // A note this member sees; an archived one only when this very archive
    // made it so (a retry).
    const rows = await this.query<Row>(`select ${SUMMARY_COLUMNS}, last_request as lastRequest from member_memory_notes where id = ${quote(request.noteId)}
      and ${this.scopeSql(member)} and (archived_at is null or last_request = ${quote(done)});`);
    const row = rows[0];
    if (!row) return { ok: false, error: { code: "not_found", message: "There is no such note, or it is not one this member sees." } };
    if (row.archivedAt) return { ok: true, value: summaryOf(row) };
    const now = this.now().toISOString();
    await this.run(`${BUMP_SQL} update member_memory_notes set archived_at = ${quote(now)}, version = version + 1, updated_by = ${quote(member.handle)},
      last_request = ${quote(done)}, change_seq = ${SEQ_SQL} where id = ${quote(row.id)};`);
    this.log("hub.memory.archived", { noteId: row.id, deviceId: device.deviceId, conversationId: member.conversationId });
    const after = await this.query<Row>(`select ${SUMMARY_COLUMNS} from member_memory_notes where id = ${quote(row.id)};`);
    return { ok: true, value: summaryOf(after[0] ?? row) };
  }

  /**
   * The project a note is filed under when the member names one (`project`):
   * one of the User's projects, the folders of her chats on this server, so
   * a note about another project's work is seen in that project's chats
   * instead of every chat (the User, 2026-11-27). Undefined when none is
   * named (the chat's own project, as before).
   */
  private async projectAsked(asked: unknown, scope: unknown): Promise<string | undefined | MemoryError> {
    if (asked === undefined) return undefined;
    if (typeof asked !== "string" || !asked.trim() || asked.length > MEMORY_PROJECT_MAX_CHARS || asked.includes("\u0000")) {
      return { code: "invalid_request", message: "project is the folder name or path of one of the User's projects." };
    }
    if (scope !== "project") return { code: "invalid_request", message: "project goes with scope project: the note is then that project's." };
    const rows = await this.query<{ path: string }>(`select distinct repo_path as path from conversations
      where kind = 'chat' and repo_path is not null and trim(repo_path) <> '';`);
    const projects = [...new Map(rows.filter((row) => typeof row.path === "string").map((row) => [row.path.trim().replace(/[\\/]+$/, ""), row.path])).values()]
      .sort((left, right) => memoryProjectName(left).localeCompare(memoryProjectName(right)) || left.localeCompare(right));
    const named = memoryProjectsNamed(asked, projects);
    if (named.length === 1) return named[0];
    const listed = (list: string[]) => `${list.slice(0, PROJECTS_LISTED).map((path) => `${memoryProjectName(path)} (${path})`).join(", ")}${list.length > PROJECTS_LISTED ? ` and ${list.length - PROJECTS_LISTED} more` : ""}`;
    if (named.length > 1) {
      return { code: "invalid_request", message: `Several of the User's projects are called "${memoryProjectName(asked)}": ${listed(named)}. Name the one the note concerns by its path.` };
    }
    return {
      code: "invalid_request",
      message: projects.length
        ? `The User has no project "${asked.trim().slice(0, 200)}" (a folder of her chats). Her projects: ${listed(projects)}. Name the one the note concerns by its folder name or path.`
        : "The User has no chats in a project folder yet, so there is no project to keep a note for."
    };
  }

  private async duplicateOf(fields: ValidFields, exceptId: string | undefined, member: MemberContext): Promise<MemoryError | undefined> {
    const rows = await this.query<Row>(`select ${SUMMARY_COLUMNS} from member_memory_notes where archived_at is null
      and kind = ${quote(fields.kind)} and scope = ${quote(fields.scope)} and scope_key = ${quote(fields.scopeKey)}
      and title_key = ${quote(memoryTitleKey(fields.title))}${exceptId ? ` and id <> ${quote(exceptId)}` : ""} limit 1;`);
    const row = rows[0];
    if (!row) return undefined;
    // In another project (filed there with `project`): this member cannot
    // read or change that note, so it is not pointed at it.
    if (fields.scope === "project" && fields.scopeKey !== member.projectPath) {
      return {
        code: "duplicate",
        message: `A ${row.kind} titled "${row.title}" already exists in the project ${fields.scopeKey}, whose notes this chat does not see. Give this note a more specific title, or leave the change to a chat of that project.`
      };
    }
    return {
      code: "duplicate",
      message: `A ${row.kind} titled "${row.title}" already exists here (id ${row.id}, version ${row.version}). Update that note instead of adding another.`,
      current: summaryOf(row)
    };
  }

  private async ownerList(request: Extract<HubMemoryRequest, { action: "list" }>): Promise<MemoryResult<MemoryOwnerListValue>> {
    await this.serialize(() => this.sweepIfDue());
    const filters = this.filters(request, true);
    if ("code" in filters) return { ok: false, error: filters };
    // No task status, archived or not: none is shown anywhere (2026-12-03).
    const archived = request.archived === true ? "archived_at is not null" : "archived_at is null";
    const rows = await this.query<Row>(`select ${SUMMARY_COLUMNS} from member_memory_notes where ${archived} and kind <> 'status'${filters.sql}
      order by updated_at desc limit ${MEMORY_LIST_MAX + 1};`);
    return { ok: true, value: { notes: rows.slice(0, MEMORY_LIST_MAX).map(summaryOf), truncated: rows.length > MEMORY_LIST_MAX } };
  }

  /** Owner-only scope change from Settings → Memory (e.g. promoting an
   *  unmatched CLI import to global or assigning it to a project). Sets
   *  `updated_by = 'owner'` and bumps version so CLI sync respects it. */
  private async ownerSetScope(request: Extract<HubMemoryRequest, { action: "owner-set-scope" }>, device: HubDevice): Promise<MemoryResult<MemoryNote>> {
    if (typeof request.noteId !== "string" || !NOTE_ID.test(request.noteId)) return invalid(noteIdMissing("to move"));
    if (request.scope !== "global" && request.scope !== "project" && request.scope !== "unmatched") {
      return invalid("scope is global, project or unmatched.");
    }
    const rows = await this.query<Row>(`select ${SUMMARY_COLUMNS}, body from member_memory_notes where id = ${quote(request.noteId)};`);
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
    const duplicate = (await this.query<Row>(`select ${SUMMARY_COLUMNS} from member_memory_notes where archived_at is null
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
    const now = this.now().toISOString();
    const awaitingRepo = request.scope === "project" ? Number(row.awaitingRepository) : 0;
    // Keep create_request_key so replaying the original create never creates a
    // duplicate copy in the old scope (create() checks current visibility);
    // clear last_request so an update replay cannot bypass visibility.
    await this.run(`${BUMP_SQL} update member_memory_notes set scope = ${quote(request.scope)}, scope_key = ${quote(scopeKey)},
      awaiting_repository = ${awaitingRepo}, updated_by = 'owner', version = version + 1, updated_at = ${quote(now)},
      last_request = null,
      change_seq = ${SEQ_SQL} where id = ${quote(row.id)} and version = ${row.version};`);
    const after = (await this.query<Row>(`select ${SUMMARY_COLUMNS}, body from member_memory_notes where id = ${quote(row.id)};`))[0];
    if (!after) return { ok: false, error: { code: "not_found", message: "The note was deleted meanwhile." } };
    this.log("hub.memory.scope-updated", { noteId: row.id, scope: request.scope, version: after.version, deviceId: device.deviceId });
    if (request.scope === "unmatched") this.semantic?.noteRemoved(row.id);
    else this.semantic?.noteChanged({ id: after.id, title: after.title, tags: parseTags(after.tagsJson), body: after.body ?? "" });
    return { ok: true, value: noteOf(after) };
  }

  /** The owner's copy: every note (archived too, bodies included) changed
   *  after a place in the order of changes, a page at a time. */
  private async exportNotes(after: unknown): Promise<MemoryResult<MemoryExportValue>> {
    const place = after as { seq?: unknown; id?: unknown } | undefined;
    const seq = place && Number.isSafeInteger(place.seq) ? Number(place.seq) : 0;
    const id = place && typeof place.id === "string" && NOTE_ID.test(place.id) ? place.id : "";
    const afterSql = `(change_seq > ${seq} or (change_seq = ${seq} and id > ${quote(id)}))`;
    const notes = await this.query<Row & { changeSeq: number }>(`select ${SUMMARY_COLUMNS}, body, change_seq as changeSeq from member_memory_notes
      where ${afterSql} order by change_seq, id limit ${MEMORY_EXPORT_PAGE + 1};`);
    const deleted = await this.query<{ id: string; changeSeq: number }>(`select id, change_seq as changeSeq from member_memory_deleted
      where ${afterSql} order by change_seq, id limit ${MEMORY_EXPORT_PAGE + 1};`);
    const head = await this.query<{ value: number }>("select value from member_memory_counter where key = 'change_seq';");
    // One order for both: notes changed and notes deleted.
    const entries = [
      ...notes.map((row) => ({ seq: Number(row.changeSeq), id: row.id, note: row })),
      ...deleted.map((row) => ({ seq: Number(row.changeSeq), id: row.id, note: undefined }))
    ].sort((left, right) => left.seq - right.seq || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    const page = entries.slice(0, MEMORY_EXPORT_PAGE);
    const last = page[page.length - 1];
    return {
      ok: true,
      value: {
        notes: page.flatMap((entry) => entry.note ? [{ ...noteOf(entry.note), changeSeq: entry.seq }] : []),
        deleted: page.flatMap((entry) => entry.note ? [] : [{ id: entry.id, changeSeq: entry.seq }]),
        head: Number(head[0]?.value ?? 0),
        ...(entries.length > MEMORY_EXPORT_PAGE && last ? { next: { seq: last.seq, id: last.id } } : {})
      }
    };
  }

  /** The owner's copy put on this server (moving to it): each note as it
   *  was, kept only where this server has no note of that id. */
  private async importNotes(raw: unknown, device: HubDevice): Promise<MemoryResult<MemoryImportValue>> {
    if (!Array.isArray(raw) || raw.length > 500) return invalid("Send between 0 and 500 notes at a time.");
    let imported = 0;
    let skipped = 0;
    for (const item of raw as Array<Partial<MemoryNote>>) {
      const note = importableNote(item);
      if (!note) {
        skipped += 1;
        continue;
      }
      const existing = await this.query<{ id: string }>(`select id from member_memory_notes where id = ${quote(note.id)}
        union all select id from member_memory_deleted where id = ${quote(note.id)};`);
      if (existing[0]) {
        skipped += 1;
        continue;
      }
      // Classify untouched legacy global CLI imports before inserting so they
      // never briefly exist as global or get queued for semantic embeddings.
      const legacyUnmatched = legacyUnmatchedFolder(note);
      const effectiveScope = legacyUnmatched ? "unmatched" : note.scope;
      const effectiveScopeKey = legacyUnmatched ?? note.scopeKey;
      await this.run(`${BUMP_SQL} insert into member_memory_notes(id, kind, title, title_key, tags_json, scope, scope_key, source, author, updated_by,
        version, created_at, updated_at, verified_at, last_read_at, awaiting_repository, load_full_content, archived_at, change_seq, body, search_text) values (
        ${quote(note.id)}, ${quote(note.kind)}, ${quote(note.title)}, ${quote(memoryTitleKey(note.title))}, ${quote(JSON.stringify(note.tags))},
        ${quote(effectiveScope)}, ${quote(effectiveScopeKey)}, ${note.source ? quote(note.source) : "null"}, ${quote(note.author)}, ${quote(note.updatedBy)},
        ${note.version}, ${quote(note.createdAt)}, ${quote(note.updatedAt)}, ${note.verifiedAt ? quote(note.verifiedAt) : "null"},
        ${note.lastReadAt ? quote(note.lastReadAt) : "null"},
        ${note.awaitingRepository && effectiveScope === "project" ? 1 : 0}, ${note.loadFullContent ? 1 : 0}, ${note.archivedAt ? quote(note.archivedAt) : "null"}, ${SEQ_SQL},
        ${quote(note.body)}, ${quote(searchText(note))});`);
      // Clear any stale "deleted before move" tombstone if a deferred unmatched
      // import arrives after a cli-sync probe already checked for this note id.
      await this.cliMemory.clearDeletedMark(note.id);
      if (!note.archivedAt && effectiveScope !== "unmatched") this.semantic?.noteChanged({ id: note.id, title: note.title, tags: note.tags, body: note.body });
      imported += 1;
    }
    this.log("hub.memory.imported", { deviceId: device.deviceId, imported, skipped });
    return { ok: true, value: { imported, skipped, unmatchedSupported: true } };
  }

  private async deleteNote(noteId: unknown, device: HubDevice): Promise<MemoryResult<{ deleted: boolean }>> {
    if (typeof noteId !== "string" || !NOTE_ID.test(noteId)) return invalid(noteIdMissing("to delete"));
    const rows = await this.query<{ id: string }>(`select id from member_memory_notes where id = ${quote(noteId)};`);
    // The deletion keeps its place in the order: the owner's copy drops the
    // note too (and never brings it back to another server).
    if (rows[0]) {
      await this.run(`${BUMP_SQL} insert or replace into member_memory_deleted(id, change_seq, deleted_at) values (${quote(noteId)}, ${SEQ_SQL}, ${quote(this.now().toISOString())});
        delete from member_memory_notes where id = ${quote(noteId)};`);
    }
    this.log("hub.memory.deleted", { noteId, deviceId: device.deviceId, existed: Boolean(rows[0]) });
    if (rows[0]) this.semantic?.noteRemoved(noteId);
    return { ok: true, value: { deleted: Boolean(rows[0]) } };
  }
}

/** The passage of a body a print was made from (the whole body when none). */
function passageOf(body: string, part: number | undefined): string {
  if (part === undefined) return body;
  const range = passageRanges(body, NOTE_PASSAGE_CHARS)[part];
  return range ? body.slice(range.start, range.end) : body;
}

/** A note of the asking chat's own (its project, the member's role, the
 *  chat): a member sees no other project's, role's or chat's notes, so any
 *  note it sees that is not global is its own. */
function isNear(row: { scope: string }): boolean {
  return row.scope !== "global";
}

/** A note's group in the list: the User's preferences, the chat's own notes,
 *  global ones, then copies of the CLIs' own memory (the chat's first). */
function listGroup(row: Row): number {
  const tags = parseTags(row.tagsJson);
  if (tags.includes(CLI_MEMORY_TAG)) return isNear(row) ? 3 : 4;
  if (tags.includes("preference")) return 0;
  return isNear(row) ? 1 : 2;
}

