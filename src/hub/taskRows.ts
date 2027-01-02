import { randomBytes } from "node:crypto";
import { jsonColumn } from "../main/services/sqliteSession";
import {
  TASK_BOARD_COLUMNS_MAX, TASK_BOARD_FIELDS_MAX, TASK_BOARD_NAME_MAX_CHARS, TASK_BOARD_PRIORITIES_MAX, TASK_BOARD_TYPES_MAX,
  TASK_BOARD_VALUES_MAX, TASK_COLUMN_KINDS, TASK_FIELD_KINDS, TASK_FIELD_TEXT_MAX_CHARS, TASK_HISTORY_MAX, TASK_LINKS_MAX,
  TASK_LINK_LABEL_MAX_CHARS, TASK_LINK_URL_MAX_CHARS, TASK_LIVE_STEP_MAX_CHARS, TASK_PLAN_MAX_STEPS, TASK_PLAN_STEP_MAX_CHARS,
  TASK_SINGLE_COLUMN_KINDS, boardEntry, lostColumnKind, migratedColumnKinds, migratedColumns, taskProgress,
  type TaskBoard, type TaskBoardChange, type TaskColumn, type TaskField, type TaskFieldValue, type TaskHistoryEntry, type TaskLabels,
  type TaskLink, type TaskLive, type TaskLiveState, type TaskMember, type TaskPlanBy, type TaskPlanStep, type TaskPriority, type TaskRecord, type TaskSummary, type TaskType
} from "../shared/tasks";
import { checklistProgress, parsedChecklist } from "../shared/taskChecklist";
import type { TaskCard, TaskCardAnswered } from "../shared/taskCards";
import { storedAttached } from "../shared/attached";
import type { Attached, ChatUserQuestionSet } from "../shared/types";

/** Tasks as the server's tables keep them (HubTasks). */

export const TASK_SCHEMA_SQL = `
  create table if not exists hub_tasks (
    id text primary key,
    project text not null,
    title text not null,
    type text,
    priority text,
    column_id text not null,
    column_at text not null,
    -- The change that put it in its column, and who made it (the main
    -- session is woken when anyone else closes or blocks a task).
    column_seq integer not null default 0,
    moved_by text not null default '',
    fields_json text not null default '{}',
    conversation_id text,
    assignee_id text,
    assignee_handle text,
    links_json text not null default '[]',
    -- Its assignee's plan: its CLI's own list (steps), or one it wrote with
    -- app_tasks_plan ({ by: "agent", participantId, steps, at }; rowPlanOf).
    plan_json text,
    live_json text,
    version integer not null,
    created_at text not null,
    updated_at text not null,
    created_by text not null,
    updated_by text not null,
    -- The order of changes, for "what changed since" reads.
    change_seq integer not null default 0,
    -- Retry keys (device, chat, member and its requestId) with what was asked.
    create_request_key text unique,
    create_request_hash text,
    last_request text,
    history_json text not null default '[]',
    -- Large columns last.
    notes text not null default '',
    search_text text not null default ''
  );
  create index if not exists hub_tasks_project on hub_tasks(project, column_id);
  create index if not exists hub_tasks_chat on hub_tasks(conversation_id);
  create index if not exists hub_tasks_assignee on hub_tasks(assignee_id);
  create index if not exists hub_tasks_changes on hub_tasks(change_seq, id);
  create table if not exists hub_task_boards (
    project text primary key,
    board_json text not null,
    version integer not null,
    updated_at text,
    updated_by text,
    change_seq integer not null default 0,
    last_request text
  );
  create index if not exists hub_task_boards_changes on hub_task_boards(change_seq);
  create table if not exists hub_task_counter (key text primary key, value integer not null);
  create table if not exists hub_task_deleted (id text primary key, change_seq integer not null, deleted_at text not null);
  create index if not exists hub_task_deleted_changes on hub_task_deleted(change_seq, id);
  insert or ignore into hub_task_counter(key, value) values ('change_seq', 0);
  create table if not exists hub_task_comments (
    id text primary key,
    task_id text not null,
    project text not null,
    seq integer not null,
    at text not null,
    by text not null,
    conversation_id text,
    participant_id text,
    chat_title text,
    body text not null,
    reply_to text,
    chain integer not null default 0,
    deliveries_json text,
    quiet text,
    request_key text unique,
    request_hash text
  );
  create unique index if not exists hub_task_comments_order on hub_task_comments(task_id, seq);
  create table if not exists hub_task_subscriptions (
    task_id text not null,
    conversation_id text not null,
    participant_id text not null,
    handle text not null,
    at text not null,
    by text not null,
    primary key (task_id, conversation_id, participant_id)
  );
  create index if not exists hub_task_subscriptions_chat on hub_task_subscriptions(conversation_id);
  create table if not exists hub_task_wakes (task_id text not null, at text not null);
  create index if not exists hub_task_wakes_task on hub_task_wakes(task_id, at);
  -- A task's last move by a change, until its followers were told of it:
  -- the same change sent again finishes a telling a server stop cut short.
  create table if not exists hub_task_move_tells (task_id text primary key, version integer not null, request text not null, told integer not null);
`;

/** Columns added to the task tables after they were first made
 *  (addTaskColumns adds each a server's table lacks). */
export const TASK_ADDED_COLUMNS: ReadonlyArray<{ table: string; column: string; definition: string }> = [
  // Why the app put the task in its column (taskTurnEnds); cleared by the
  // next move, or when its assignee works on it again.
  { table: "hub_tasks", column: "column_note", definition: "text" },
  // When the app wrote it.
  { table: "hub_tasks", column: "column_note_at", definition: "text" },
  // The chat of the member that moved it to its column: a handle alone
  // names a member of any chat. Null for the User and the app.
  { table: "hub_tasks", column: "moved_in", definition: "text" },
  // Members doing parts of it (StoredMember[] as JSON), when its work is
  // split; null for a task one member does.
  { table: "hub_tasks", column: "members_json", definition: "text" },
  // Its checklist (TaskChecklistItem[] as JSON, taskChecklist); null for none.
  { table: "hub_tasks", column: "checklist_json", definition: "text" },
  // The cards that hold it blocked (StoredTaskCard[] as JSON, taskCards); null for none.
  { table: "hub_tasks", column: "cards_json", definition: "text" },
  // The papers attached to it (StoredTaskPaper[] as JSON, taskPapers); null for none.
  { table: "hub_tasks", column: "papers_json", definition: "text" },
  // What the User attached to its description, and to a comment (Attached as JSON); null for none.
  { table: "hub_tasks", column: "files_json", definition: "text" },
  { table: "hub_task_comments", column: "files_json", definition: "text" },
  // What wakes a follower (taskFollows); null for one from before the choice.
  { table: "hub_task_subscriptions", column: "events_json", definition: "text" }
];

/** Adds the columns a server's task tables lack (after TASK_SCHEMA_SQL). */
export async function addTaskColumns(io: { query: <T>(sql: string) => Promise<T[]>; run: (sql: string) => Promise<void> }): Promise<void> {
  for (const table of new Set(TASK_ADDED_COLUMNS.map((added) => added.table))) {
    const columns = new Set((await io.query<{ name: string }>(`pragma table_info(${table});`)).map((row) => row.name));
    for (const added of TASK_ADDED_COLUMNS) {
      if (added.table === table && !columns.has(added.column)) await io.run(`alter table ${table} add column ${added.column} ${added.definition};`);
    }
  }
}

/** Takes the next place in the order of changes; sent in the same batch as
 *  the change that uses TASK_SEQ_SQL (changes are made one at a time). */
export const TASK_BUMP_SQL = "update hub_task_counter set value = value + 1 where key = 'change_seq';";
export const TASK_SEQ_SQL = "(select value from hub_task_counter where key = 'change_seq')";

export interface TaskRow {
  id: string;
  project: string;
  title: string;
  type: string | null;
  priority: string | null;
  columnId: string;
  columnAt: string;
  columnSeq: number;
  movedBy: string;
  movedIn?: string | null;
  columnNote?: string | null;
  fieldsJson: string;
  conversationId: string | null;
  chatTitle?: string | null;
  assigneeId: string | null;
  assigneeHandle: string | null;
  linksJson: string;
  planJson: string | null;
  liveJson: string | null;
  membersJson?: string | null;
  /** The checklist: in full on a task read whole, its counts on a list's. */
  checklistJson?: string | null;
  checklistTotal?: number;
  checklistDone?: number;
  cardsJson?: string | null;
  papersJson?: string | null;
  filesJson?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  changeSeq?: number;
  commentCount?: number;
  historyJson?: string;
  notes?: string;
  lastRequest?: string | null;
  createRequestHash?: string | null;
}

/** Its checklist's items for the counts, the ones `parsedChecklist` reads
 *  (stored JSON that does not read never stops a list). */
const CHECKLIST_ITEMS_SQL = `json_each(case when json_valid(t.checklist_json) then case when json_type(t.checklist_json) = 'array' then t.checklist_json end end) i
  where i.type = 'object' and json_type(i.value, '$.id') = 'text' and json_type(i.value, '$.text') = 'text'`;
/** A task's columns without its notes, history and checklist's items (lists). */
export const TASK_SUMMARY_COLUMNS = `t.id, t.project, t.title, t.type, t.priority, t.column_id as columnId, t.column_at as columnAt,
  t.column_seq as columnSeq, t.moved_by as movedBy, t.moved_in as movedIn, t.column_note as columnNote, t.fields_json as fieldsJson, t.conversation_id as conversationId, c.title as chatTitle, t.assignee_id as assigneeId,
  t.assignee_handle as assigneeHandle, ${jsonColumn("t.links_json", "linksJson")}, ${jsonColumn("t.plan_json", "planJson")}, ${jsonColumn("t.live_json", "liveJson")}, ${jsonColumn("t.members_json", "membersJson")}, ${jsonColumn("t.cards_json", "cardsJson")}, t.version,
  t.created_at as createdAt, t.updated_at as updatedAt, t.created_by as createdBy, t.updated_by as updatedBy, t.change_seq as changeSeq,
  (select count(*) from hub_task_comments k where k.task_id = t.id) as commentCount,
  (select count(*) from ${CHECKLIST_ITEMS_SQL}) as checklistTotal,
  (select count(*) from ${CHECKLIST_ITEMS_SQL} and json_extract(i.value, '$.done') = 1) as checklistDone`;
export const TASK_FULL_COLUMNS = `${TASK_SUMMARY_COLUMNS}, ${jsonColumn("t.history_json", "historyJson")}, t.notes, t.last_request as lastRequest, ${jsonColumn("t.checklist_json", "checklistJson")}, ${jsonColumn("t.papers_json", "papersJson")}, ${jsonColumn("t.files_json", "filesJson")}`;
/** The chat's title, as the server's copy of it has it. */
export const TASK_FROM = "hub_tasks t left join conversations c on c.id = t.conversation_id";

function parsed<T>(json: string | null | undefined, fallback: T): T {
  if (!json) return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

export function rowFields(row: Pick<TaskRow, "fieldsJson">): Record<string, TaskFieldValue> {
  const value = parsed<unknown>(row.fieldsJson, {});
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter((entry): entry is [string, TaskFieldValue] => typeof entry[1] === "string" || typeof entry[1] === "number"));
}

export function rowLinks(row: Pick<TaskRow, "linksJson">): TaskLink[] {
  const value = parsed<unknown>(row.linksJson, []);
  return Array.isArray(value) ? value.filter((link): link is TaskLink => typeof link?.label === "string" && typeof link?.url === "string") : [];
}

export const rowFiles = (row: { filesJson?: string | null }): Attached | undefined => storedAttached(parsed<unknown>(row.filesJson, undefined));

/** A plan a member wrote with app_tasks_plan, as plan_json keeps it: whose
 *  it is goes with it (the server drops it when the task is given to another
 *  member, assigneesPlan), and it shows only while that member is the
 *  assignee. */
export interface StoredAgentPlan {
  by: TaskPlanBy;
  participantId: string;
  /** Empty once its member cleared it: when it did still counts (at). */
  steps: TaskPlanStep[];
  /** When its member wrote it, by its device's clock (TaskSummary planAt). */
  at?: string;
}

/** plan_json as kept: the CLI's list, a member's own plan, or nothing. */
export function storedPlan(json: string | null | undefined): TaskPlanStep[] | StoredAgentPlan | undefined {
  const value = parsed<unknown>(json, undefined);
  if (Array.isArray(value)) return value as TaskPlanStep[];
  const own = value as Partial<StoredAgentPlan> | undefined;
  return own && own.by === "agent" && typeof own.participantId === "string" && Array.isArray(own.steps) ? own as StoredAgentPlan : undefined;
}

/** The task's plan as shown: its CLI's list, or the one its assignee wrote
 *  itself (one written by an earlier assignee is not the new one's). */
export function rowPlanOf(row: Pick<TaskRow, "planJson" | "assigneeId">): { steps: TaskPlanStep[]; by?: TaskPlanBy; at?: string } | undefined {
  const plan = storedPlan(row.planJson);
  if (!plan) return undefined;
  if (Array.isArray(plan)) return { steps: plan };
  return plan.participantId === row.assigneeId ? { steps: plan.steps, by: plan.by, ...(plan.at ? { at: plan.at } : {}) } : undefined;
}

export function rowLive(row: Pick<TaskRow, "liveJson">): TaskLive | undefined {
  const value = parsed<unknown>(row.liveJson, undefined);
  return value && typeof value === "object" && typeof (value as TaskLive).state === "string" ? value as TaskLive : undefined;
}

/** A task's member as the server keeps it (TaskMember without the board's names). */
export interface StoredMember {
  participantId: string;
  handle: string;
  column: string;
  plan?: TaskPlanStep[];
  /** Its member wrote that plan with app_tasks_plan (TaskPlanBy), or
   *  cleared it so (no plan), at planAt (StoredAgentPlan at). */
  planBy?: TaskPlanBy;
  planAt?: string;
  live?: TaskLive;
  /** Its part is in Blocked because the app put it there while its member
   *  waits for the User's answer (taskWaits); kept on the server only. */
  waits?: true;
  /** Why its member put its part in a blocked column (taskReasons). */
  note?: string;
}

export function rowMembers(row: Pick<TaskRow, "membersJson">): StoredMember[] {
  const value = parsed<unknown>(row.membersJson, []);
  if (!Array.isArray(value)) return [];
  return value.filter((member): member is StoredMember => typeof member?.participantId === "string" && typeof member?.handle === "string" &&
    typeof member?.column === "string");
}

/** Members as stored: null when there are none. */
export function membersJson(members: readonly StoredMember[]): string | null {
  return members.length ? JSON.stringify(members) : null;
}

/** A task's members as lists (no plans) or a full read give them. */
function membersOf(row: Pick<TaskRow, "membersJson">, board: TaskBoard, closed: boolean, withPlans: boolean): TaskMember[] {
  return rowMembers(row).map((member) => {
    const column = board.columns.find((entry) => entry.id === member.column);
    const progress = taskProgress(member.plan);
    return {
      participantId: member.participantId,
      handle: member.handle,
      column: member.column,
      ...(column ? { columnName: column.name, columnKind: column.kind } : {}),
      ...(withPlans && member.plan?.length ? { plan: member.plan } : {}),
      ...(member.plan?.length && member.planBy ? { planBy: member.planBy } : {}),
      ...(member.planBy && member.planAt ? { planAt: member.planAt } : {}),
      ...(progress ? { progress } : {}),
      ...(member.note && column?.kind === "blocked" ? { columnNote: member.note } : {}),
      ...(member.waits && column?.kind === "blocked" ? { heldForAnswer: true } : {}),
      // A closed task's members keep no live state (summaryOfTask).
      ...(member.live && !closed ? { live: member.live } : {})
    };
  });
}

/** A task's card as the server keeps it (TaskCard with what sends it on). */
export interface StoredTaskCard extends TaskCard {
  /** What it asks, whole: raised again on a server the task moved to. */
  set: ChatUserQuestionSet;
  /** The call that raised it. */
  batchId: string;
  /** The turn it was raised in, when that turn is its own member's. */
  runId?: string;
  /** Its answer whole, when `answer` is it shortened. */
  answerWhole?: string;
  /** The message that carries its answer to the member, once answered. */
  noticeId?: string;
  /** Answers the member may not have read when its turn failed (a failure card). */
  earlier?: TaskCardAnswered[];
  /** Which question of its paper it asks, as it reads (taskPapers questionKey). */
  key?: string;
}

/** A paper attached to a task, as the server keeps it. */
export interface StoredTaskPaper {
  artifactId: string;
  conversationId: string;
  /** Its questions (questionKey) the User moved the task on without: they block it no more. */
  passed?: string[];
}

export function rowPapers(row: Pick<TaskRow, "papersJson">): StoredTaskPaper[] {
  const value = parsed<unknown>(row.papersJson, []);
  return Array.isArray(value) ? value.filter((paper): paper is StoredTaskPaper => typeof paper?.artifactId === "string" && typeof paper?.conversationId === "string") : [];
}

/** Papers as stored: null when there are none. */
export function papersJson(papers: readonly StoredTaskPaper[]): string | null {
  return papers.length ? JSON.stringify(papers) : null;
}

export function rowCards(row: Pick<TaskRow, "cardsJson">): StoredTaskCard[] {
  const value = parsed<unknown>(row.cardsJson, []);
  return Array.isArray(value) ? value.filter((card): card is StoredTaskCard => typeof card?.id === "string" && typeof card?.toId === "string" &&
    (card?.state === "open" || card?.state === "answered") && Array.isArray(card?.set?.questions)) : [];
}

/** Cards as stored: null when there are none. */
export function cardsJson(cards: readonly StoredTaskCard[]): string | null {
  return cards.length ? JSON.stringify(cards) : null;
}

/** SQL: the task waits for an answer on a card (t. or a bare hub_tasks). */
export const TASK_CARD_WAITS_SQL = `instr(coalesce(cards_json, ''), '"state":"open"') > 0`;

/** The cards as lists and reads give them. */
function cardsOf(row: Pick<TaskRow, "cardsJson">): TaskCard[] {
  return rowCards(row).map(({ set: _set, batchId: _batch, runId: _run, answerWhole: _whole, noticeId: _notice, earlier: _earlier, key: _key, ...card }) => card);
}

/** What a move writes in moved_in. */
export const moverChat = (actor?: { kind: string; conversationId?: string }): string | null =>
  actor?.kind === "member" ? actor.conversationId ?? null : null;

export function rowHistory(row: Pick<TaskRow, "historyJson">): TaskHistoryEntry[] {
  const value = parsed<unknown>(row.historyJson, []);
  return Array.isArray(value) ? value as TaskHistoryEntry[] : [];
}

/** The names of a task's ids on its board now. */
export function labelsOf(row: Pick<TaskRow, "columnId" | "type" | "priority" | "fieldsJson">, board: TaskBoard): TaskLabels {
  const column = board.columns.find((entry) => entry.id === row.columnId);
  const type = row.type ? board.types.find((entry) => entry.id === row.type) : undefined;
  const priority = row.priority ? board.priorities.find((entry) => entry.id === row.priority) : undefined;
  const values = rowFields(row);
  const fields: Record<string, TaskFieldValue> = {};
  for (const field of board.fields) if (values[field.id] !== undefined) fields[field.name] = values[field.id];
  return {
    ...(column ? { column: column.name, columnKind: column.kind, ...(column.kind === "working" ? { work: true } : {}) } : {}),
    ...(type ? { type: type.name } : {}),
    ...(priority ? { priority: priority.name, priorityRed: priority.red } : {}),
    ...(Object.keys(fields).length ? { fields } : {})
  };
}

export function summaryOfTask(row: TaskRow, board: TaskBoard): TaskSummary {
  // A closed task has no live state: the computer stops keeping it current
  // once it leaves the open columns (open-assigned), so what is kept is the
  // state it had when it was closed (QA 2026-12-02: "running" for good).
  const closed = board.columns.find((column) => column.id === row.columnId)?.kind === "done";
  const live = closed ? undefined : rowLive(row);
  const plan = rowPlanOf(row);
  const progress = taskProgress(plan?.steps);
  // A list reads the checklist's counts only, a task read whole its items.
  const checklist = row.checklistJson !== undefined ? checklistProgress(parsedChecklist(row.checklistJson))
    : Number(row.checklistTotal) > 0 ? { done: Number(row.checklistDone ?? 0), total: Number(row.checklistTotal) } : undefined;
  const members = membersOf(row, board, closed, false);
  const cards = closed ? [] : cardsOf(row);
  return {
    id: row.id,
    project: row.project,
    title: row.title,
    ...(row.type ? { type: row.type } : {}),
    ...(row.priority ? { priority: row.priority } : {}),
    column: row.columnId,
    fields: rowFields(row),
    ...(row.conversationId ? { conversationId: row.conversationId } : {}),
    ...(row.chatTitle ? { chatTitle: row.chatTitle } : {}),
    ...(row.assigneeId && row.assigneeHandle ? { assignee: { participantId: row.assigneeId, handle: row.assigneeHandle } } : {}),
    ...(members.length ? { members } : {}),
    links: rowLinks(row),
    ...(progress ? { progress } : {}),
    ...(progress && plan?.by ? { planBy: plan.by } : {}),
    ...(plan?.by && plan.at ? { planAt: plan.at } : {}),
    ...(checklist ? { checklistProgress: checklist } : {}),
    ...(live ? { live } : {}),
    version: Number(row.version),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    columnAt: row.columnAt,
    columnSeq: Number(row.columnSeq),
    movedBy: row.movedBy,
    // The app's own moves leave the last member's chat behind.
    ...(row.movedIn && row.movedBy.startsWith("@") ? { movedIn: row.movedIn } : {}),
    ...(row.columnNote ? { columnNote: row.columnNote } : {}),
    ...(cards.length ? { cards } : {}),
    labels: labelsOf(row, board),
    ...(Number(row.commentCount) > 0 ? { commentCount: Number(row.commentCount) } : {})
  };
}

export function recordOfTask(row: TaskRow, board: TaskBoard): TaskRecord {
  const plan = rowPlanOf(row);
  const summary = summaryOfTask(row, board);
  const closed = summary.labels.columnKind === "done";
  const members = membersOf(row, board, closed, true);
  const attached = rowFiles(row);
  return {
    ...summary, ...(members.length ? { members } : {}), notes: row.notes ?? "", ...(attached ? { attached } : {}), checklist: parsedChecklist(row.checklistJson),
    ...(plan?.steps.length ? { plan: plan.steps } : {}), history: rowHistory(row)
  };
}

/** Lower case by the language's own rules (sqlite's lower() knows only ASCII). */
export function taskSearchText(title: string, notes: string): string {
  return `${title}\n${notes}`.toLocaleLowerCase();
}

export function withHistory(history: TaskHistoryEntry[], added: TaskHistoryEntry[]): TaskHistoryEntry[] {
  return [...history, ...added].slice(-TASK_HISTORY_MAX);
}

/** One line of text, as a name or a label keeps it. */
export function oneLine(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

type Checked<T> = T | { error: string };

export function isError<T>(value: Checked<T>): value is { error: string } {
  return Boolean(value) && typeof value === "object" && "error" in (value as object) && typeof (value as { error?: unknown }).error === "string";
}

const SAFE_URL = /^(https?:\/\/|mailto:)/i;

/** Links as given, checked: a label and an http(s) or mailto address each. */
export function checkedLinks(value: unknown): Checked<TaskLink[]> {
  if (!Array.isArray(value)) return { error: "Links are a list of { label, url }." };
  if (value.length > TASK_LINKS_MAX) return { error: `A task keeps at most ${TASK_LINKS_MAX} links.` };
  const links: TaskLink[] = [];
  for (const raw of value) {
    const link = raw as Partial<TaskLink> | null;
    if (!link || typeof link.url !== "string") return { error: "Each link has a url." };
    const url = link.url.trim();
    if (!SAFE_URL.test(url) || url.length > TASK_LINK_URL_MAX_CHARS || /\s/.test(url)) {
      return { error: `A link is an http(s) or mailto address of at most ${TASK_LINK_URL_MAX_CHARS} characters: ${url.slice(0, 80)}` };
    }
    const label = oneLine(typeof link.label === "string" && link.label.trim() ? link.label : url, TASK_LINK_LABEL_MAX_CHARS);
    links.push({ label, url });
  }
  return links;
}

/** A plan as a CLI reported it (or a member wrote it), cut to the limits. */
export function checkedPlan(value: unknown): TaskPlanStep[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const steps: TaskPlanStep[] = [];
  for (const raw of value.slice(0, TASK_PLAN_MAX_STEPS)) {
    const step = raw as Partial<TaskPlanStep> | null;
    if (!step || typeof step.text !== "string" || !step.text.trim()) continue;
    const status = step.status === "completed" || step.status === "in_progress" ? step.status : "pending";
    steps.push({ text: oneLine(step.text, TASK_PLAN_STEP_MAX_CHARS), status });
  }
  return steps;
}

const LIVE_STATES: readonly TaskLiveState[] = ["running", "waiting", "background", "background-stopped", "idle", "removed", "archived"];
/** Background tasks' labels kept, at most, and how long each. */
const LIVE_BACKGROUND_LABELS_MAX = 10;
const LIVE_BACKGROUND_LABEL_MAX_CHARS = 200;
/** Members a task's assignee waits for, at most. */
const LIVE_WAITS_FOR_MAX = 10;
const HANDLE = /^[A-Za-z0-9_-]{1,32}$/;

export function checkedLive(value: unknown): TaskLive | undefined {
  const live = value as Partial<TaskLive> | null;
  if (!live || typeof live !== "object" || !LIVE_STATES.includes(live.state as TaskLiveState)) return undefined;
  const since = typeof live.since === "string" && !Number.isNaN(Date.parse(live.since)) ? new Date(live.since).toISOString() : new Date(0).toISOString();
  const step = typeof live.step === "string" && live.step.trim() ? oneLine(live.step, TASK_LIVE_STEP_MAX_CHARS) : undefined;
  const background = typeof live.backgroundTasks === "number" && Number.isSafeInteger(live.backgroundTasks) && live.backgroundTasks > 0
    ? Math.min(live.backgroundTasks, 999) : undefined;
  const labels = Array.isArray(live.backgroundLabels)
    ? live.backgroundLabels.filter((label): label is string => typeof label === "string" && Boolean(label.trim()))
      .slice(0, LIVE_BACKGROUND_LABELS_MAX).map((label) => oneLine(label, LIVE_BACKGROUND_LABEL_MAX_CHARS)) : [];
  const waitsFor = Array.isArray(live.waitsFor)
    ? [...new Set(live.waitsFor.filter((handle): handle is string => typeof handle === "string" && HANDLE.test(handle)))].slice(0, LIVE_WAITS_FOR_MAX) : [];
  return {
    state: live.state as TaskLiveState, ...(step ? { step } : {}), ...(background ? { backgroundTasks: background } : {}),
    ...(labels.length ? { backgroundLabels: labels } : {}), ...(waitsFor.length ? { waitsFor } : {}), since
  };
}

/** Field values set by field id or name; null clears one. */
export function checkedFieldValues(board: TaskBoard, current: Record<string, TaskFieldValue>, asked: unknown): Checked<Record<string, TaskFieldValue>> {
  if (!asked || typeof asked !== "object" || Array.isArray(asked)) return { error: "Fields are an object of field name → value." };
  const next = { ...current };
  for (const [key, raw] of Object.entries(asked as Record<string, unknown>)) {
    const field = boardEntry(board.fields, key);
    if (!field) return { error: `The board has no field "${oneLine(key, 60)}". Fields: ${board.fields.map((entry) => entry.name).join(", ") || "none"}.` };
    if (raw === null || raw === "") {
      delete next[field.id];
      continue;
    }
    if (field.kind === "number") {
      const number = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : Number.NaN;
      if (!Number.isFinite(number)) return { error: `${field.name} is a number.` };
      next[field.id] = number;
    } else if (field.kind === "list") {
      const text = String(raw).trim();
      const value = (field.values ?? []).find((entry) => entry.toLowerCase() === text.toLowerCase());
      if (value === undefined) return { error: `${field.name} is one of: ${(field.values ?? []).join(", ")}.` };
      next[field.id] = value;
    } else {
      if (typeof raw !== "string" && typeof raw !== "number") return { error: `${field.name} is text.` };
      next[field.id] = oneLine(String(raw), TASK_FIELD_TEXT_MAX_CHARS);
    }
  }
  return next;
}

/** An id for a new board entry, from its name, not used yet. */
function newId(name: string, used: Set<string>): string {
  const base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "item";
  let id = base;
  while (used.has(id)) id = `${base}-${randomBytes(3).toString("hex")}`;
  used.add(id);
  return id;
}

function checkedNames<T extends { id?: string; name: string }>(what: string, entries: unknown, max: number): Checked<Array<T & { name: string }>> {
  if (!Array.isArray(entries)) return { error: `${what} are a list.` };
  if (entries.length > max) return { error: `A board has at most ${max} ${what.toLowerCase()}.` };
  const names = new Set<string>();
  const out: Array<T & { name: string }> = [];
  for (const raw of entries) {
    const entry = raw as T | null;
    if (!entry || typeof entry.name !== "string" || !entry.name.trim()) return { error: `Each of the ${what.toLowerCase()} has a name.` };
    const name = oneLine(entry.name, TASK_BOARD_NAME_MAX_CHARS);
    if (names.has(name.toLowerCase())) return { error: `Two ${what.toLowerCase()} are named "${name}".` };
    names.add(name.toLowerCase());
    out.push({ ...entry, name });
  }
  return out;
}

/** Ids kept for entries that had them (or that match by name), new ones made. */
function withIds<T extends { id?: string; name: string }>(entries: T[], before: ReadonlyArray<{ id: string; name: string }>): Array<T & { id: string }> {
  const known = new Set(before.map((entry) => entry.id));
  const byName = new Map(before.map((entry) => [entry.name.toLowerCase(), entry.id]));
  // Ids named outright are theirs; an entry without one takes the id of the
  // entry of the same name, unless another entry named that id.
  const named = new Set(entries.map((entry) => entry.id).filter((id): id is string => typeof id === "string" && known.has(id)));
  const used = new Set<string>();
  const kept = entries.map((entry) => {
    let id: string | undefined;
    if (typeof entry.id === "string" && known.has(entry.id) && !used.has(entry.id)) id = entry.id;
    else {
      const same = byName.get(entry.name.toLowerCase());
      if (same && !named.has(same) && !used.has(same)) id = same;
    }
    if (id) used.add(id);
    return id;
  });
  for (const id of known) used.add(id);
  return entries.map((entry, index) => ({ ...entry, id: kept[index] ?? newId(entry.name, used) }));
}

/** A board as changed: lists given replace the board's, checked. */
export function changedBoard(board: TaskBoard, change: TaskBoardChange): Checked<Pick<TaskBoard, "columns" | "types" | "priorities" | "fields">> {
  let columns: TaskColumn[] = board.columns;
  if (change.columns !== undefined) {
    const named = checkedNames<Partial<TaskColumn> & { name: string }>("Columns", change.columns, TASK_BOARD_COLUMNS_MAX);
    if (isError(named)) return named;
    if (!named.length) return { error: "A board keeps at least one column." };
    // A kind of before kinds were the contract ("open") is taken as it is
    // read from a stored board (migratedColumnKinds).
    const kinds = migratedColumnKinds(named);
    const taken = new Set<TaskColumn["kind"]>();
    for (const [index, column] of named.entries()) {
      const kind = kinds[index];
      if (!kind) return { error: `Column "${column.name}" has a kind: ${TASK_COLUMN_KINDS.join(", ")}.` };
      if (TASK_SINGLE_COLUMN_KINDS.includes(kind) && taken.has(kind)) {
        return { error: `A board has one ${kind} column at most; "${column.name}" is a second one. Give it another kind (other for a column of the project's own meaning).` };
      }
      taken.add(kind);
      column.kind = kind;
    }
    // Its last Backlog, Working or Done column stays (a board stored without
    // one is taken as it is).
    const lost = lostColumnKind(board.columns.map((column) => column.kind), taken);
    if (lost) return { error: lost };
    columns = withIds(named, board.columns).map((column) => ({ id: column.id, name: column.name, kind: column.kind as TaskColumn["kind"] }));
  }
  let types: TaskType[] = board.types;
  if (change.types !== undefined) {
    const named = checkedNames<Partial<TaskType> & { name: string }>("Types", change.types, TASK_BOARD_TYPES_MAX);
    if (isError(named)) return named;
    types = withIds(named, board.types).map((type) => ({ id: type.id, name: type.name }));
  }
  let priorities: TaskPriority[] = board.priorities;
  if (change.priorities !== undefined) {
    const named = checkedNames<Partial<TaskPriority> & { name: string }>("Priorities", change.priorities, TASK_BOARD_PRIORITIES_MAX);
    if (isError(named)) return named;
    const before = new Map(board.priorities.map((entry) => [entry.id, entry.red]));
    priorities = withIds(named, board.priorities).map((priority) => ({
      id: priority.id, name: priority.name, red: typeof priority.red === "boolean" ? priority.red : before.get(priority.id) ?? false
    }));
  }
  let fields: TaskField[] = board.fields;
  if (change.fields !== undefined) {
    const named = checkedNames<Partial<TaskField> & { name: string }>("Fields", change.fields, TASK_BOARD_FIELDS_MAX);
    if (isError(named)) return named;
    const next: TaskField[] = [];
    for (const field of withIds(named, board.fields)) {
      if (!TASK_FIELD_KINDS.includes(field.kind as never)) return { error: `Field "${field.name}" is a list, a number or text.` };
      if (field.name.toLowerCase() === "priority" || field.name.toLowerCase() === "type") return { error: `"${field.name}" is built in; name the field otherwise.` };
      let values: string[] | undefined;
      if (field.kind === "list") {
        if (!Array.isArray(field.values) || !field.values.length) return { error: `List field "${field.name}" has values.` };
        if (field.values.length > TASK_BOARD_VALUES_MAX) return { error: `A list field has at most ${TASK_BOARD_VALUES_MAX} values.` };
        values = [...new Set(field.values.map((value) => oneLine(String(value), TASK_BOARD_NAME_MAX_CHARS)).filter(Boolean))];
      }
      next.push({ id: field.id, name: field.name, kind: field.kind as TaskField["kind"], ...(values ? { values } : {}), onCards: field.onCards === true });
    }
    fields = next;
  }
  return { columns, types, priorities, fields };
}

/** Where the tasks of each removed type go, by the removed type's id. Every
 *  task keeps a type (the User, 2026-12-02): a removed type that tasks have
 *  needs a type of the changed board for them, named in typeReplacements;
 *  without one the change is refused, saying how many tasks have it. */
export function typeMoves(before: readonly TaskType[], after: readonly TaskType[], asked: unknown, use: ReadonlyMap<string, number>): Checked<Map<string, TaskType>> {
  const example = `e.g. {"${before[0]?.name ?? "Bug"}": "${after[0]?.name ?? "Feature"}"}`;
  if (asked !== undefined && (asked === null || typeof asked !== "object" || Array.isArray(asked))) {
    return { error: `typeReplacements maps each removed type to the type its tasks move to, ${example}.` };
  }
  const entries = Object.entries((asked ?? {}) as Record<string, unknown>);
  if (entries.length > TASK_BOARD_TYPES_MAX) return { error: `typeReplacements names at most ${TASK_BOARD_TYPES_MAX} types.` };
  const kept = new Set(after.map((type) => type.id));
  const removed = before.filter((type) => !kept.has(type.id));
  const left = after.map((type) => type.name).join(", ");
  const moves = new Map<string, TaskType>();
  for (const [from, to] of entries) {
    const type = boardEntry(removed, from);
    if (!type) return { error: `typeReplacements names "${oneLine(from, 60)}", which this change does not remove. Removed: ${removed.map((entry) => entry.name).join(", ") || "none"}.` };
    const target = typeof to === "string" ? boardEntry(after, to) : undefined;
    if (!target) return { error: `The tasks of type "${type.name}" cannot move to "${oneLine(String(to), 60)}": the board has no such type after this change. Types: ${left || "none"}.` };
    moves.set(type.id, target);
  }
  const unplaced = removed.filter((type) => (use.get(type.id) ?? 0) > 0 && !moves.has(type.id));
  if (!unplaced.length) return moves;
  const tasks = (count: number) => `${count} task${count === 1 ? "" : "s"}`;
  const used = unplaced.length === 1
    ? `Type "${unplaced[0].name}" is used by ${tasks(use.get(unplaced[0].id) ?? 0)}`
    : `Types ${unplaced.map((type) => `"${type.name}" (${tasks(use.get(type.id) ?? 0)})`).join(", ")} are used by tasks`;
  if (!after.length) return { error: `${used}, and every task keeps a type: keep a type for them to move to.` };
  return { error: `${used}. Name the type they move to in typeReplacements, e.g. {"${unplaced[0].name}": "${after[0].name}"}. Types after this change: ${left}.` };
}

export function parseBoard(project: string, json: string, version: number, updatedAt: string | null, updatedBy: string | null, fallback: TaskBoard): TaskBoard {
  const value = parsed<Partial<TaskBoard>>(json, {});
  return {
    project,
    // Columns stored before kinds were the contract read with their kinds now.
    columns: Array.isArray(value.columns) && migratedColumns(value.columns).length ? migratedColumns(value.columns) : fallback.columns,
    types: Array.isArray(value.types) ? value.types : fallback.types,
    priorities: Array.isArray(value.priorities) ? value.priorities : fallback.priorities,
    fields: Array.isArray(value.fields) ? value.fields : fallback.fields,
    version: Number(version),
    ...(updatedAt ? { updatedAt } : {}),
    ...(updatedBy ? { updatedBy } : {})
  };
}
