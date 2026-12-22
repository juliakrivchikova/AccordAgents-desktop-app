/**
 * Members' long-term memory: notes members keep for themselves and each other
 * (runbooks, articles, task statuses) on the User's own server, so a member
 * on this computer and one on a cloud machine read the same notes. The User
 * never has to think about it: members write, find, update and archive notes
 * themselves; Settings → Memory only lets her look and delete.
 *
 * Who sees a note is decided by the server from the chat the member acts in
 * (never from what the member says about itself): every member sees global
 * notes, notes of its chat's project, of its own role and of its chat.
 */

import type { CliMemoryEntry } from "./cliMemory";
import type { SearchKeyCopy } from "./serverMove";

/** Every kind a stored note may have. `status` is no longer written (the
 *  User, 2026-12-03: where work stands lives on its task on the board):
 *  the server archives the old ones, lists, picks, finds and shows none of
 *  them, and a member reads them only when asked to look in the archive
 *  (app_memory_search `archived`). */
export const MEMORY_NOTE_KINDS = ["runbook", "article", "status"] as const;
export type MemoryNoteKind = typeof MEMORY_NOTE_KINDS[number];
/** The kinds a note is written as. */
export const MEMORY_WRITTEN_KINDS = ["runbook", "article"] as const;
export type MemoryWrittenKind = typeof MEMORY_WRITTEN_KINDS[number];
/** What a member trying to keep a task status is told. */
export const MEMORY_NO_STATUS_NOTES = "Status notes are no longer kept: where work stands goes on its task on the board (app_tasks_update, or app_tasks_create for work not on it yet). kind is runbook or article.";

/** Scopes a member may read, write and filter by. */
export const MEMORY_MEMBER_SCOPES = ["global", "project", "role", "chat"] as const;
export type MemoryMemberScope = typeof MEMORY_MEMBER_SCOPES[number];

/** Every scope a stored note may have. `unmatched` holds CLI memory imports
 *  from folders that match no project on the server: visible to the owner in
 *  Settings → Memory, hidden from members until matched to a project or moved
 *  by the owner (2026-12-04). */
export const MEMORY_SCOPES = ["global", "project", "role", "chat", "unmatched"] as const;
export type MemoryScope = typeof MEMORY_SCOPES[number];

export const MEMORY_TITLE_MAX_CHARS = 160;
/** A runbook's description: what it does and when to use it, the way a
 *  skill's description is (the CLIs take up to 1024 characters there). A
 *  runbook with one reaches members as a skill (the User, 2026-12-08). */
export const MEMORY_DESCRIPTION_MAX_CHARS = 1024;
/** Said to a member whose runbook has no description, or an article one. */
export const MEMORY_RUNBOOK_NEEDS_DESCRIPTION = "A runbook needs a description: what it does, then when to use it, in the third person, one or two sentences under 1024 characters. With it the runbook is a skill in every member's skill list.";
/** A note's body, runbook or article alike (the User, 2026-12-07: raised
 *  from 16 KB for every note). A member reads a note whole through
 *  app_memory_read, and what that returns for a 32 KB body (about 38 KB for
 *  a runbook full of quoted commands, as JSON) stays under what both CLIs
 *  take from one tool call without a cut: Codex keeps 48,000 bytes of one by
 *  default in any language (10,000 tokens counted as 4 bytes each, plus its
 *  20% allowance), Claude Code moves one past 25,000 tokens to a file. */
export const MEMORY_BODY_MAX_BYTES = 32 * 1024;
/** What a server older than that keeps (it updates itself soon after the
 *  app): what it refuses for it is sent again once it says it keeps more. */
export const MEMORY_BODY_MAX_BYTES_BEFORE_2026_12_07 = 16 * 1024;
export const MEMORY_TAGS_MAX = 12;
export const MEMORY_TAG_MAX_CHARS = 40;
export const MEMORY_SOURCE_MAX_CHARS = 500;
export const MEMORY_QUERY_MAX_CHARS = 500;
export const MEMORY_SEARCH_DEFAULT_LIMIT = 20;
export const MEMORY_SEARCH_MAX_LIMIT = 100;
/** A session starts with every note its member sees, one line each (the
 *  User, 2026-11-27: a full index), in this order: the User's preferences
 *  (tag `preference`), members' notes of the chat's own project, role and
 *  chat, members' global notes, then notes copied from the CLIs' own memory
 *  (tag `cli-memory`; the project's first). Only the bytes below bound it:
 *  past them the list is cut from the end and says how many are left out. */
/** At most this many bytes (UTF-8) of the list go into a session's first
 *  message. */
export const MEMORY_INDEX_MAX_BYTES = 32 * 1024;
/** The kilobytes of note bodies the notes loaded in full (loadFullContent)
 *  share, as members and the User are told: a note of the largest body
 *  (MEMORY_BODY_MAX_BYTES) comes whole (the User, 2026-12-08, raised from
 *  8 KB). */
export const MEMORY_FULL_NOTES_KB = 32;
/** At most this many bytes (UTF-8) of the notes loaded in full go with a
 *  session's instructions, on top of the list: MEMORY_FULL_NOTES_KB and room
 *  for one note's heading (its kind, title, where and id: under 800 bytes),
 *  so the largest note still fits. Past them a note stays one line of the
 *  list. The instructions grow by this much: Claude Code reads them from a
 *  file past 96 KB (instructionsFile.ts), Codex members get them over
 *  app-server's stdio, Antigravity and Grok Build over ACP. */
export const MEMORY_FULL_NOTES_MAX_BYTES = MEMORY_FULL_NOTES_KB * 1024 + 1024;
/** At most this many tags are named at the start of a session. */
export const MEMORY_INDEX_MAX_TAGS = 12;
/** At most this many tags are given when a member asks for them. */
export const MEMORY_TAGS_MAX_LISTED = 200;
/** The owner's list in Settings shows at most this many notes per page. */
export const MEMORY_LIST_MAX = 500;
/** At most this many notes are kept unarchived on a server: a member that
 *  loops cannot fill it. */
export const MEMORY_LIVE_NOTES_MAX = 2000;
/** How often the server archives old task statuses, at most. */
export const MEMORY_SWEEP_INTERVAL_MS = 10 * 60_000;
/** A note's id in the list a session starts with and in the notes picked
 *  for a message: its first characters (a UUID is mostly noise to a
 *  member, 28% of the list on the User's notes, 2026-12-03), more where two
 *  listed notes share them. The server takes them wherever a member names a
 *  note (noteNamed). */
export const MEMORY_SHORT_ID_LENGTH = 8;
/** At most this many of a member's own CLI memory places (files, mostly:
 *  each topic file its Claude Code index links) are named when the list or
 *  picks are asked for (ownCliMemory); Claude Code's own scan of a memory
 *  folder stops at 200 files. */
export const MEMORY_OWN_CLI_PLACES_MAX = 256;
/** Longest such place. */
export const MEMORY_OWN_CLI_PLACE_MAX_CHARS = 400;

/** Where the server keeps members' memory (protocol v3, signed requests). */
export const HUB_MEMORY_PATH = "/v3/memory";

export interface MemoryNoteSummary {
  id: string;
  kind: MemoryNoteKind;
  title: string;
  tags: string[];
  scope: MemoryScope;
  /** The project folder (as the chat names it) for a project note. */
  projectPath?: string;
  /** The role id for a role note. */
  roleId?: string;
  /** The chat for a chat note. */
  conversationId?: string;
  /** The CLI folder or working directory for an unmatched CLI import. */
  unmatchedFolder?: string;
  /** Source folder label shown in the index if a CLI import remains global. */
  sourceFolder?: string;
  /** Handle of the member that created the note. */
  author: string;
  /** Handle of the member that changed it last. */
  updatedBy: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  /** When a member last confirmed the note still holds. */
  verifiedAt?: string;
  /** When a member last opened the note with app_memory_read. */
  lastReadAt?: string;
  /** Project knowledge that belongs in the repository and waits for the
   *  next task in this project to be moved there. */
  awaitingRepository: boolean;
  /** Every session of a member that sees the note gets it in full with its
   *  instructions, not one line of the list: a rule that must hold whenever
   *  the member works (a member decides; the User sees and switches it in
   *  Settings → Memory). Absent: false. */
  loadFullContent?: boolean;
  /** A runbook's description (MEMORY_DESCRIPTION_MAX_CHARS): with one the
   *  runbook reaches members as a skill, not a line of the notes list;
   *  absent on an article and on a runbook written before descriptions. */
  description?: string;
  archivedAt?: string;
}

/** A note a session gets in full (loadFullContent), within
 *  MEMORY_FULL_NOTES_MAX_BYTES. */
export interface MemoryFullNote extends MemoryNoteSummary {
  body: string;
}

/** The notes a member's sessions get in full, as they are now: a session
 *  compares their versions with what it was given (memberSessions). */
export interface MemoryFullNotesValue {
  notes: MemoryFullNote[];
  /** Notes marked to load in full that did not fit the bytes. */
  more: number;
}

export interface MemoryNote extends MemoryNoteSummary {
  body: string;
  /** Where the knowledge comes from (a link, a commit, a document). */
  source?: string;
}

/** The member a request is made for: the server checks it is in that chat
 *  and runs on the device that asks. */
export interface MemoryMemberRef {
  conversationId: string;
  participantId: string;
}

export interface MemorySearchQuery {
  query?: string;
  tags?: string[];
  kind?: MemoryWrittenKind;
  scope?: MemoryMemberScope;
  limit?: number;
  /** Archived notes instead (old task statuses among them): only when the
   *  User asks to look in the archive; by words, tags, kind or scope. */
  archived?: boolean;
  /** Only notes last changed strictly before this moment (ISO 8601). */
  before?: string;
  /** That project's notes and the global ones (its folder name or path; ""
   *  for no project), instead of the asking chat's places. */
  project?: string;
}

export interface MemoryWriteRequest {
  /** Absent: a new note. */
  noteId?: string;
  /** Required with noteId: the version the change is based on. */
  baseVersion?: number;
  kind?: MemoryWrittenKind;
  title?: string;
  body?: string;
  tags?: string[];
  scope?: MemoryMemberScope;
  /** With scope project: the project the note concerns when it is not the
   *  chat's own (its folder's name or path); one of the User's projects,
   *  those of her chats on the server. The note is then seen in that
   *  project's chats only. */
  project?: string;
  source?: string;
  awaitingRepository?: boolean;
  /** Every session gets the note in full (MemoryNoteSummary.loadFullContent). */
  loadFullContent?: boolean;
  /** A runbook's description (MemoryNoteSummary.description); omitted on a
   *  change, it stays. */
  description?: string;
  /** The asking app gives runbooks with a description as skills: a runbook
   *  it writes must have one (an older app knows no description). */
  skills?: boolean;
  /** The member checked the note still holds. */
  verified?: boolean;
  /** The same request sent again (a retry) changes nothing twice. */
  requestId: string;
}

export interface MemoryArchiveRequest {
  noteId: string;
  requestId: string;
}

export type MemoryErrorCode =
  | "invalid_request"
  | "not_found"
  | "conflict"
  | "duplicate"
  | "access_denied"
  | "server_unavailable";

export interface MemoryError {
  code: MemoryErrorCode;
  message: string;
  /** For conflict and duplicate: the note as it stands. */
  current?: MemoryNoteSummary;
}

export type MemoryResult<T> = { ok: true; value: T } | { ok: false; error: MemoryError };

/** One signed request to the server's memory. */
export type HubMemoryRequest =
  // `picks`: the asking app adds notes picked by meaning to each message
  // (memoryPicks). `full`: every note the member sees (an app asking
  // without it gets the 25 most relevant, or none while notes are picked;
  // an older server ignores it).
  // `ownCliMemory`: where the asking member's own CLI keeps the memory it
  // loads by itself on this device (MemoryOwnCliPlaces): the notes copied
  // from there are not listed or picked again (an older server ignores it).
  // `skills`: the asking app gives the runbooks with a description as
  // skills (action `skills`), so they are not listed or picked (an older
  // server ignores it).
  | ({ action: "index"; picks?: boolean; full?: boolean; ownCliMemory?: string[]; skills?: boolean } & MemoryMemberRef)
  // The runbooks with a description the member sees, as skills; the body
  // only of those not `known` at their version (an older server answers
  // with an unknown action: it has no descriptions).
  | ({ action: "skills"; known?: MemoryShownNote[]; ownCliMemory?: string[] } & MemoryMemberRef)
  // The notes the member's sessions get in full, as they are now (a
  // session told of a change to one in its next message).
  | ({ action: "full-notes"; ownCliMemory?: string[] } & MemoryMemberRef)
  | ({ action: "tags" } & MemoryMemberRef)
  | ({ action: "search" } & MemoryMemberRef & MemorySearchQuery)
  | ({ action: "read"; noteId: string } & MemoryMemberRef)
  | ({ action: "write" } & MemoryMemberRef & MemoryWriteRequest)
  | ({ action: "archive" } & MemoryMemberRef & MemoryArchiveRequest)
  // Notes that fit a message, by meaning (only with the User's OpenAI key).
  | ({ action: "pick"; text: string; shown?: MemoryShownNote[]; ownCliMemory?: string[]; skills?: boolean } & MemoryMemberRef)
  // Messages of the chats of this chat's project.
  | ({ action: "chat-search"; query: string; limit?: number; before?: string; project?: string } & MemoryMemberRef)
  // Another chat of this chat's project, read as the chat's own
  // app_chat_read_messages reads it (the User, 2026-12-13: no ban on reading
  // the project's chats).
  | ({ action: "chat-read" } & MemoryMemberRef & ChatReadRequest)
  | ({ action: "chat-attachments" } & MemoryMemberRef & ChatAttachmentsRequest)
  | ({ action: "chat-artifacts" } & MemoryMemberRef & ChatArtifactsRequest)
  // The owner only: the OpenAI key for search by meaning (Settings → General).
  | { action: "semantic-settings" }
  | { action: "semantic-key"; key?: string; remove?: boolean }
  /** The computer's copy of the key, and that copy put on a server it moves
   *  to, where no key is set (shared/serverMove.ts). */
  | { action: "semantic-key-copy" }
  | { action: "semantic-key-carry"; copy: SearchKeyCopy }
  // The owner only (Settings → Memory).
  | ({ action: "list" } & MemoryOwnerListQuery)
  | { action: "owner-read"; noteId: string }
  | ({ action: "owner-set-scope" } & MemorySetScopeRequest)
  | { action: "delete"; noteId: string }
  // Whether every session gets the note in full (her switch in Settings).
  | { action: "full-content"; noteId: string; loadFullContent: boolean }
  // The owner's copy of every note (so they move with the chats to another
  // server): what changed after a place, and putting a copy on a new server.
  | { action: "export"; after?: MemoryExportPlace }
  | { action: "import"; notes: MemoryNote[] }
  // A device where members' CLIs run (the computer, a cloud machine): what
  // its CLIs remember on their own, new or changed (shared/cliMemory.ts).
  // `cli-sync-unmatched` carries unmatched-folder entries so an older server
  // atomically refuses them instead of filing them as global.
  | { action: "cli-sync"; entries: CliMemoryEntry[] }
  | { action: "cli-sync-unmatched"; entries: CliMemoryEntry[] };

/** A place in the order of changes on one server. */
export interface MemoryExportPlace {
  seq: number;
  id: string;
}

export interface MemoryExportedNote extends MemoryNote {
  changeSeq: number;
}

export interface MemoryExportValue {
  notes: MemoryExportedNote[];
  /** Notes deleted (by the User, in Settings) in this page's stretch. */
  deleted: Array<{ id: string; changeSeq: number }>;
  /** The server's latest place: lower than a copy's cursor means the
   *  server's notes were started anew (the copy reads everything again). */
  head: number;
  /** Where the next page starts; absent when this was the last one. */
  next?: MemoryExportPlace;
}

export interface MemoryImportValue {
  imported: number;
  /** Already on the server (by id), or not a valid note. */
  skipped: number;
  /** Present on servers that understand the `unmatched` scope (2026-12-04). */
  unmatchedSupported?: boolean;
  /** The largest body this server keeps; a server that does not say keeps
   *  MEMORY_BODY_MAX_BYTES_BEFORE_2026_12_07. */
  bodyMaxBytes?: number;
}

/** Notes in one page of the owner's copy read from the server. */
export const MEMORY_EXPORT_PAGE = 100;
/** How large one page of notes moved to a new server may be (under the
 *  server's limit for a request body). */
export const MEMORY_IMPORT_PAGE_BYTES = 180 * 1024;

export interface MemoryOwnerListQuery {
  query?: string;
  tag?: string;
  kind?: MemoryWrittenKind;
  scope?: MemoryScope;
  /** Archived notes only (otherwise only notes not archived). */
  archived?: boolean;
}

export interface MemoryIndexValue {
  /** Every note the member sees, in the order and within the bytes of
   *  MEMORY_INDEX_MAX_BYTES; empty from an older server that picks notes for
   *  each message instead (`picks`). */
  notes: MemoryNoteSummary[];
  /** How many visible notes there are beyond the ones listed. */
  more: number;
  /** The tags used most among the notes this member sees. */
  tags?: MemoryTagCount[];
  /** Search by meaning is on: notes that fit come with each message. */
  picks?: boolean;
  /** Every note the member sees was asked for (`full`) and given, as
   *  MEMORY_INDEX_MAX_BYTES describes; absent from an older server. */
  full?: boolean;
  /** The server takes a note's short id (MEMORY_SHORT_ID_LENGTH) wherever a
   *  member names a note, and leaves out the notes the member's own CLI has
   *  (ownCliMemory); absent from an older server, whose list keeps whole ids. */
  shortIds?: boolean;
  /** The notes marked to load in full that fit MEMORY_FULL_NOTES_MAX_BYTES,
   *  in the list's order (they are in `notes` too); absent from an older
   *  server, which knows no such mark. */
  fullNotes?: MemoryFullNote[];
  /** Notes marked to load in full that did not fit the bytes. */
  fullNotesMore?: number;
  /** The runbooks with a description were left out (`skills` asked): they
   *  are skills; absent from an older server, which lists them. */
  skills?: boolean;
}

/** A tag in use, with how many notes (not archived) carry it. */
export interface MemoryTagCount {
  tag: string;
  count: number;
}

export interface MemoryTagsValue {
  tags: MemoryTagCount[];
}

/** A note found by search: with the passage where the words asked were
 *  found (absent for a search by tags, kind or scope only). */
export interface MemorySearchHit extends MemoryNoteSummary {
  snippet?: string;
}

export interface MemorySearchValue {
  /** Best match first when words were asked; otherwise the most recently
   *  written, read or confirmed first. */
  notes: MemorySearchHit[];
  /** "meaning": the closest in meaning (the User's OpenAI key) and the best
   *  by the words asked take turns, meaning first. "any-word": a note with any word asked is found,
   *  ranked. Absent from an older server, which finds only notes holding
   *  every word. */
  ranking?: "any-word" | "meaning";
  /** These are archived notes (`archived` asked of a server that has the
   *  archive search); absent from an older one, which searched live notes. */
  archived?: boolean;
  /** The moment `before` bounded the notes by, as UTC ISO, and the project
   *  path searched ("" for none); absent from an older server, which ignores them. */
  before?: string;
  project?: string;
}

/** A note a member was already given in its session (not given again
 *  until it changes). */
export interface MemoryShownNote {
  id: string;
  version: number;
}

/** At most this many notes are picked for one message. */
export const MEMORY_PICK_MAX = 5;
/** What of a message notes are picked for (the rest is not looked at). */
export const MEMORY_PICK_TEXT_MAX_CHARS = 6000;
/** At most this many notes given already are named with a pick. */
export const MEMORY_PICK_SHOWN_MAX = 500;

export interface MemoryPickValue {
  /** Whether the server picks by meaning (the User's OpenAI key is set). */
  enabled: boolean;
  /** The notes that fit, closest first; often none. */
  notes: MemoryNoteSummary[];
  /** As MemoryIndexValue.shortIds. */
  shortIds?: boolean;
}

/** A runbook given as a skill: its body only when the asking app did not
 *  know it at this version. */
export interface MemorySkillNote extends MemoryNoteSummary {
  description: string;
  body?: string;
}

export interface MemorySkillsValue {
  /** Every runbook with a description the member sees (but its own CLI's
   *  memory), at most MEMORY_SKILLS_MAX, the chat's own first. */
  skills: MemorySkillNote[];
}

/** At most this many runbooks reach a member as skills; past them, a
 *  runbook stays a line of the member's notes list. */
export const MEMORY_SKILLS_MAX = 200;
/** At most this many runbook bodies a device keeps and names as known when it
 *  asks for skills (the server reads no more of them). */
export const MEMORY_SKILLS_KNOWN_MAX = 4 * MEMORY_SKILLS_MAX;

export const CHAT_SEARCH_DEFAULT_LIMIT = 10;
export const CHAT_SEARCH_MAX_LIMIT = 30;

/** A message found in the chats of a member's project. */
export interface ChatSearchHit {
  conversationId: string;
  chatTitle: string;
  messageId: string;
  /** "User", or the member's handle. */
  author: string;
  createdAt: string;
  /** Where the message matched, cut short. */
  snippet: string;
  /** The message is in the searching member's own chat: read it, or the
   *  messages around it, with app_chat_read_messages. */
  thisChat?: true;
}

export interface ChatSearchValue {
  hits: ChatSearchHit[];
  /** "meaning": the closest in meaning and the best by the words asked take
   *  turns, meaning first; "any-word": messages holding any word asked. */
  ranking: "meaning" | "any-word";
  /** Old messages are still being printed: some are found by words only. */
  catchingUp?: boolean;
  /** As MemorySearchValue's, for messages. */
  before?: string;
  /** Said with `before` by a server that gives each message as it stood
   *  then (services/messageAtMoment.ts); one that says only `before` gave
   *  them as they are now, and an app gives nothing of its answer. */
  beforeSettled?: true;
  project?: string;
}

/** What a member asks of another chat of its project (app_chat_read_messages
 *  with `conversationId`): the same filters as for its own chat. */
export interface ChatReadRequest {
  /** The chat to read: any of the User's (the User, 2026-12-20). */
  chatId: string;
  messageId?: string;
  /** With `messageId`: how many messages before and after it to give too. */
  messagesBefore?: number;
  messagesAfter?: number;
  threadId?: string;
  beforeSequence?: number;
  afterSequence?: number;
  limit?: number;
  detail?: "text" | "turn" | "full";
  /** Only messages created strictly before this moment (ISO 8601). */
  before?: string;
}

/** At most this many messages around one, each side. */
export const CHAT_READ_AROUND_MAX = 100;
/** The most a server gives of one read, in bytes of its messages (one
 *  message is always given whole). Long chats hold replies of 150 KB. */
export const CHAT_READ_BYTES_MAX = 300_000;

/** A page of another chat's messages, shaped as the tool gives its own
 *  chat's, with the chat's title. */
export interface ChatReadValue {
  conversationId: string;
  chatTitle: string;
  filters: Record<string, unknown> & { before?: string; beforeSettled?: true };
  messages: Record<string, unknown>[];
  page: {
    oldestSequence?: number;
    newestSequence?: number;
    hasMoreBefore: boolean;
    hasMoreAfter: boolean;
    totalMessages: number;
    totalMatchingMessages: number;
    /** Messages left out to keep the answer small: ask for fewer, or page. */
    leftOutForSize?: number;
  };
}

/** What a member asks of another chat's pictures and files (the attachment
 *  tools with `conversationId`): the chat's attachments with where each sits,
 *  or one by its id. The answer carries each attachment's whole record (where
 *  its bytes are), which the member's device reads the bytes with. */
export interface ChatAttachmentsRequest {
  chatId: string;
  messageId?: string;
  threadId?: string;
  attachmentId?: string;
  limit?: number;
}

/** At most this many attachments in one answer. */
export const CHAT_ATTACHMENTS_LIST_MAX = 50;

/** One attachment of another chat: the message it came with and its record. */
export interface ChatAttachmentEntry {
  messageId: string;
  sequence: number;
  author: string;
  threadId?: string;
  /** The attachment's record as the chat keeps it (storageKey, hubBlob...). */
  attachment: Record<string, unknown>;
  kind: "image" | "file";
}

export interface ChatAttachmentsValue {
  conversationId: string;
  chatTitle: string;
  attachments: ChatAttachmentEntry[];
  /** More attachments than the answer holds. */
  more: boolean;
}

/** What a member asks of another chat's documents (the artifact tools with
 *  `conversationId`): reading only. */
export interface ChatArtifactsRequest {
  chatId: string;
  op: "list" | "read" | "diff";
  artifactId?: string;
  name?: string;
  version?: number;
  includeHistory?: boolean;
  fromVersion?: number;
  toVersion?: number;
}

/** The most a server gives of one document's text, in bytes. */
export const CHAT_ARTIFACT_TEXT_MAX = 300_000;

/** What Settings shows of search by meaning: never the key itself. */
export interface SemanticSettingsView {
  keySet: boolean;
  /** Why the key stopped working (OpenAI refused it, no credit left). */
  keyError?: string;
  notesPrinted?: number;
  messagesPrinted?: number;
  /** Old notes and messages are still being printed. */
  catchingUp?: boolean;
  /** The last failure while printing (OpenAI unreachable, slowed down). */
  lastError?: string;
}

/** What Settings → General gets: the server's view, or why there is none. */
export interface SemanticSettingsResult {
  status: "ok" | "unavailable";
  view?: SemanticSettingsView;
  message?: string;
}

export interface MemoryOwnerListValue {
  notes: MemoryNoteSummary[];
  /** Whether there were more notes than one page shows. */
  truncated: boolean;
}

/** What Settings → Memory asks for (the owner's view of every note). */
export interface MemorySettingsListRequest extends MemoryOwnerListQuery {}

export interface MemorySettingsListResult {
  /** "unavailable": this computer is not linked to a server yet, or the
   *  server is older and keeps no memory. */
  status: "ok" | "unavailable";
  notes: MemoryNoteSummary[];
  truncated: boolean;
  message?: string;
  /** Names to show for the roles and chats the notes are kept for. */
  roleLabels: Record<string, string>;
  chatTitles: Record<string, string>;
  /** Known project folders (from chats), so Settings → Memory can assign an
   *  unmatched or global note to a project. */
  projects?: string[];
}

export interface MemoryNoteIdRequest {
  noteId: string;
}

export interface MemorySetScopeRequest {
  noteId: string;
  scope: "global" | "project" | "unmatched";
  /** Required when scope is "project". */
  projectPath?: string;
}

/** The User's switch in Settings → Memory: every session gets the note in
 *  full, or as a line of its list (MemoryNoteSummary.loadFullContent). */
export interface MemoryFullContentRequest extends MemoryNoteIdRequest {
  loadFullContent: boolean;
}

export function isMemoryNoteKind(value: unknown): value is MemoryNoteKind {
  return typeof value === "string" && (MEMORY_NOTE_KINDS as readonly string[]).includes(value);
}

export function isMemoryWrittenKind(value: unknown): value is MemoryWrittenKind {
  return typeof value === "string" && (MEMORY_WRITTEN_KINDS as readonly string[]).includes(value);
}

export function isMemoryMemberScope(value: unknown): value is MemoryMemberScope {
  return typeof value === "string" && (MEMORY_MEMBER_SCOPES as readonly string[]).includes(value);
}

export function isMemoryScope(value: unknown): value is MemoryScope {
  return typeof value === "string" && (MEMORY_SCOPES as readonly string[]).includes(value);
}

/** Tags as the server keeps them: lower case, single spaces, no duplicates. */
export function normalizeMemoryTags(tags: readonly unknown[] | undefined): string[] {
  const seen = new Set<string>();
  for (const tag of tags ?? []) {
    if (typeof tag !== "string") continue;
    const normalized = tag.trim().replace(/^#/, "").replace(/\s+/g, " ").toLowerCase();
    if (normalized) seen.add(normalized);
  }
  return [...seen];
}

/** A title as duplicates are told by: case, spacing and punctuation aside
 *  (a title of punctuation or emoji only is told by itself). */
export function memoryTitleKey(title: string): string {
  const lower = title.toLowerCase().normalize("NFKC");
  return lower.replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim() || lower.replace(/\s+/g, " ").trim();
}

/** At most this long a project named for a note (a folder's name or path). */
export const MEMORY_PROJECT_MAX_CHARS = 1000;

/** A folder path as projects are told by: without a trailing slash. */
function projectPathKey(path: string): string {
  return path.trim().replace(/[\\/]+$/, "");
}

/** A project folder's own name: its last part. */
export function memoryProjectName(path: string): string {
  const key = projectPathKey(path);
  return key.slice(Math.max(key.lastIndexOf("/"), key.lastIndexOf("\\")) + 1);
}

/**
 * The projects a name asked for a note means, among the User's (her chats'
 * folders): the folder of that very path, else every folder of that name
 * (case aside). One is the project; none or several is for the member to
 * say again.
 */
export function memoryProjectsNamed(asked: string, projects: readonly string[]): string[] {
  const key = projectPathKey(asked);
  if (!key) return [];
  const exact = projects.filter((path) => projectPathKey(path) === key);
  if (exact.length) return exact.slice(0, 1);
  const name = memoryProjectName(key).toLowerCase();
  return projects.filter((path) => memoryProjectName(path).toLowerCase() === name);
}

/** The memory actions that change notes (sent as POST); the rest only read. */
export const MEMORY_CHANGE_ACTIONS = ["write", "archive", "delete", "owner-set-scope", "import", "cli-sync", "cli-sync-unmatched", "full-content"] as const;

export function isMemoryChangeAction(action: string): boolean {
  return (MEMORY_CHANGE_ACTIONS as readonly string[]).includes(action);
}

/** Sent as POST though they change no note: a message's whole text (too
 *  long for an address), and the OpenAI key (never in an address, which
 *  logs may keep). */
export const MEMORY_POST_ONLY_ACTIONS = ["pick", "semantic-key", "semantic-key-copy", "semantic-key-carry"] as const;

/** A server older than this app does not know the action asked. */
export function isUnknownMemoryAction(result: MemoryResult<unknown>): boolean {
  return !result.ok && result.error.code === "invalid_request" && /^Unknown memory action/.test(result.error.message);
}

export function isMemoryPostAction(action: string): boolean {
  return isMemoryChangeAction(action) || (MEMORY_POST_ONLY_ACTIONS as readonly string[]).includes(action);
}

/** One note in the list a session starts with: kind, title, scope, id
 *  (the server and the app count and write it alike). `id`: the id it is
 *  shown with (memoryShortIds), the note's whole id without it. */
export function memoryIndexLine(note: Pick<MemoryNoteSummary, "id" | "kind" | "title" | "scope" | "awaitingRepository" | "sourceFolder" | "description">, id = note.id,
  /** The member's runbooks with a description are its skills (the server
   *  keeps descriptions): one without is marked, for the memory skill has it
   *  put in shape once. On an older server none has one, and none is marked. */
  skills = false): string {
  const where = note.scope === "project" ? "project"
    : note.scope === "role" ? "your role"
    : note.scope === "chat" ? "this chat"
    : note.sourceFolder ? `global, ${oneLineText(note.sourceFolder, 60)}` : "global";
  const kind = skills && note.kind === "runbook" && !note.description ? "runbook, no description" : oneLineText(note.kind, 20);
  return `- [${kind}] ${oneLineText(note.title, 160)} (${where}${note.awaitingRepository ? ", waits for the repository" : ""} · ${id})`;
}

/** A runbook's description as stored: one line, within MEMORY_DESCRIPTION_MAX_CHARS;
 *  undefined when there is none. */
export function memoryDescriptionText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const flat = value.replace(/\s+/g, " ").trim();
  return flat || undefined;
}

/** A note given in full with a session's instructions: its list line as a
 *  heading, then its body (the server and the app count it alike). */
export function memoryFullNoteText(note: Pick<MemoryFullNote, "id" | "kind" | "title" | "scope" | "awaitingRepository" | "body">, id = note.id): string {
  return `${memoryIndexLine(note, id).replace(/^- /, "### ")}\n${note.body.trim()}`;
}

/** Each note's short id: its first MEMORY_SHORT_ID_LENGTH characters, or as
 *  many more as tell it apart from every other note given (two notes whose
 *  ids start alike). */
export function memoryShortIds(ids: readonly string[]): Map<string, string> {
  // Sorted, an id shares its longest start with a neighbour.
  const sorted = [...new Set(ids)].sort();
  const common = (left: string | undefined, right: string): number => {
    let length = 0;
    while (left !== undefined && length < left.length && length < right.length && left[length] === right[length]) length += 1;
    return length;
  };
  const shown = new Map<string, string>();
  sorted.forEach((id, index) => {
    const shared = Math.max(common(sorted[index - 1], id), common(sorted[index + 1], id));
    shown.set(id, id.slice(0, Math.min(id.length, Math.max(MEMORY_SHORT_ID_LENGTH, shared + 1))));
  });
  return shown;
}

/** A note's place, the asking member's own CLI memory (ownCliMemory): a
 *  folder (ending with "/" or "\\") holds every file in it, a file only itself. */
export function memoryOwnCliPlaceHolds(place: string, file: string): boolean {
  return /[\\/]$/.test(place) ? file.startsWith(place) : file === place;
}

/** The places a member named as its own CLI memory, as the server takes them. */
export function memoryOwnCliPlaces(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((place): place is string => typeof place === "string" && place.length > 1 && place.length <= MEMORY_OWN_CLI_PLACE_MAX_CHARS && !place.includes("\u0000"))
    .slice(0, MEMORY_OWN_CLI_PLACES_MAX);
}

function oneLineText(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
