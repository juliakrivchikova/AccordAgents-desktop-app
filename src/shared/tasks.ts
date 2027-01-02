/**
 * Tasks and their board, kept on the User's server (hub/hubTasks.ts) beside
 * members' memory: one board per project (a chat's folder; chats without one
 * share the "No project" board), its columns, types, priorities and fields,
 * and the tasks on it. The User changes them in the app, members through
 * their tools (app_tasks_*), each change through the device that hosts the
 * member, as with memory.
 */

import type { TaskChecklistChange, TaskChecklistItem, TaskChecklistProgress } from "./taskChecklist";
import type { TaskCopyRow } from "./serverMove";
import type { TaskCard } from "./taskCards";
import type { TaskPaper } from "./taskPapers";
import type { Attached, ChatAttachment, ChatUserQuestionSet } from "./types";
import { URGENT_ALERT_SERVER_WRITER } from "./urgentAlerts";
import { type AppText, appSentence } from "./i18n/appText";

/** Where the server keeps tasks (protocol v3, signed requests). */
export const HUB_TASKS_PATH = "/v3/tasks";

/** Names what the User attached to tasks where a chat's id names the chat's own files:
 *  a device reads, shows and keeps them under it. */
export const TASK_FILES_CHAT = "task-files";

export const TASK_TITLE_MAX_CHARS = 200;
export const TASK_NOTES_MAX_CHARS = 20_000;
export const TASK_LINKS_MAX = 50;
export const TASK_LINK_LABEL_MAX_CHARS = 120;
export const TASK_LINK_URL_MAX_CHARS = 2_000;
export const TASK_PLAN_MAX_STEPS = 100;
export const TASK_PLAN_STEP_MAX_CHARS = 500;
export const TASK_HISTORY_MAX = 100;
export const TASK_LIVE_STEP_MAX_CHARS = 300;
export const TASK_FIELD_TEXT_MAX_CHARS = 200;
/** A board's columns, types, priorities and fields, at most. */
export const TASK_BOARD_COLUMNS_MAX = 20;
export const TASK_BOARD_TYPES_MAX = 30;
export const TASK_BOARD_PRIORITIES_MAX = 12;
export const TASK_BOARD_FIELDS_MAX = 20;
export const TASK_BOARD_VALUES_MAX = 50;
export const TASK_BOARD_NAME_MAX_CHARS = 60;
/** Tasks a server keeps at most: a member that loops cannot fill it. */
export const TASKS_MAX = 20_000;
/** Closed tasks given per closed column unless more are asked for. */
export const TASK_DONE_SHOWN = 5;
/** Who a change the app makes by itself is by, in a task's history (a task
 *  back in the backlog when its chat was archived). */
export const TASK_APP_ACTOR = "AccordAgents";
/** A list gives at most this many tasks. */
export const TASK_LIST_MAX = 500;
/** Plan and live state given in one sync, at most. */
export const TASK_SYNC_MAX = 200;
/** A comment under a task, at most (about a page). */
export const TASK_COMMENT_MAX_CHARS = 4_000;
/** Comments a task keeps at most, and a server in all. */
export const TASK_COMMENTS_MAX = 1_000;
export const TASK_COMMENTS_SERVER_MAX = 200_000;
/** Members subscribed to one task, at most. */
export const TASK_SUBSCRIBERS_MAX = 50;
/** A blocked reason's length on a card, at most. */
export const TASK_BLOCKED_REASON_MAX_CHARS = 160;
/** The newest comments a read of a task gives; older ones a page at a time. */
export const TASK_COMMENTS_SHOWN = 10;
export const TASK_COMMENTS_PAGE_MAX = 50;
/** A chain of replies (A answers B, B answers A…) wakes at most this many
 *  times: the comment after that is kept and shown, and wakes nobody. */
export const TASK_COMMENT_CHAIN_WAKES = 3;
/** Members a task's comments and moves wake in one hour, at most. */
export const TASK_WAKES_PER_HOUR = 20;
/** Changes given in one page of the "changed since" read. */
export const TASK_CHANGES_PAGE = 200;

/** What a column means for the app and its agents; its name and place are
 *  the User's (the User, 2026-12-02: the kind is the contract, so agents
 *  move by meaning on any board): new tasks wait in the Backlog; Working is
 *  where an assignee works on its task right now (In progress), Paused where
 *  it put it aside (Paused); Blocked where it waits for someone; Done;
 *  Other for any column the project gives its own meaning (In review,
 *  Waiting for delivery, "Auto review"). A board has one Backlog, one Working
 *  and at least one Done column, and at most one Paused column. */
export type TaskColumnKind = "backlog" | "working" | "paused" | "blocked" | "done" | "other";
export const TASK_COLUMN_KINDS: readonly TaskColumnKind[] = ["backlog", "working", "paused", "blocked", "done", "other"];
/** Kinds a board has at most one column of. */
export const TASK_SINGLE_COLUMN_KINDS: readonly TaskColumnKind[] = ["backlog", "working", "paused"];
/** Kinds a board always keeps a column of (@main, 2026-12-02): without its
 *  Done column, removing it would put its tasks back among the open ones. */
export const TASK_REQUIRED_COLUMN_KINDS: readonly TaskColumnKind[] = ["backlog", "working", "done"];
/** Each kind's name, as Board settings shows it. */
export const TASK_COLUMN_KIND_NAMES: Record<TaskColumnKind, AppText> = {
  backlog: "Backlog", working: "Working", paused: "Paused", blocked: "Blocked", done: "Done", other: "Other"
};
const REQUIRED_KIND_PLACE: Partial<Record<TaskColumnKind, string>> = {
  backlog: "new tasks wait there", working: "tasks being worked on are there", done: "finished tasks are there"
};

/** The same words in Board settings and to agents. */
function keptKindText(kind: TaskColumnKind): AppText {
  return appSentence(`A board keeps a ${TASK_COLUMN_KIND_NAMES[kind]} column (${REQUIRED_KIND_PLACE[kind]}): keep one, or give another column that kind.`);
}

/** Why a change of a board's columns is refused: it takes away the last
 *  column of a kind the board keeps and had (its only Done column, say). A
 *  board stored without one before this rule is taken as it is. */
export function lostColumnKind(before: Iterable<unknown>, after: Iterable<unknown>): AppText | undefined {
  const had = new Set(before);
  const has = new Set(after);
  const lost = TASK_REQUIRED_COLUMN_KINDS.find((kind) => had.has(kind) && !has.has(kind));
  return lost ? keptKindText(lost) : undefined;
}

type StoredColumn = { id?: unknown; name?: unknown; kind?: unknown } | null | undefined;

/** Columns' kinds as stored before kinds were the contract ("open" for every
 *  column where work went on): the default In progress (by id, else by name)
 *  is Working, else the first open column (the work column then); On hold
 *  (by id, else by name) Paused; every other open one Other. A board that
 *  has a Working or Paused column already takes no second one. Undefined for
 *  a column with no kind it can have. */
export function migratedColumnKinds(columns: ReadonlyArray<StoredColumn>): Array<TaskColumnKind | undefined> {
  const stored = columns.map((column) => column?.kind);
  const open = columns.map((column, index) => ({ column, index })).filter(({ index }) => stored[index] === "open");
  const name = (column: StoredColumn) => typeof column?.name === "string" ? column.name.trim().toLowerCase() : "";
  const pick = (among: typeof open, id: string, label: string) =>
    among.find(({ column }) => column?.id === id) ?? among.find(({ column }) => name(column) === label);
  const working = stored.includes("working") ? undefined : (pick(open, "in-progress", "in progress") ?? open[0])?.index;
  const held = open.filter(({ index }) => index !== working);
  const paused = stored.includes("paused") ? undefined : pick(held, TASK_ON_HOLD_COLUMN_ID, "on hold")?.index;
  return stored.map((kind, index) => {
    if (TASK_COLUMN_KINDS.includes(kind as TaskColumnKind)) return kind as TaskColumnKind;
    if (kind !== "open") return undefined;
    return index === working ? "working" : index === paused ? "paused" : "other";
  });
}

/** A board's columns with their kinds as they are now (migratedColumnKinds);
 *  a column with no kind it can have is left out. */
export function migratedColumns(columns: ReadonlyArray<StoredColumn>): TaskColumn[] {
  const named = columns.filter((column): column is { id: string; name: string; kind?: unknown } =>
    Boolean(column) && typeof column!.id === "string" && typeof column!.name === "string");
  const kinds = migratedColumnKinds(named);
  const out: TaskColumn[] = [];
  named.forEach((column, index) => {
    const kind = kinds[index];
    const renamed = RENAMED_DEFAULT_COLUMNS[column.id];
    // Its new name only while no other column has it.
    const rename = renamed && column.name === renamed.from && !named.some((other) => other !== column && other.name.trim().toLowerCase() === renamed.to.toLowerCase());
    if (kind) out.push({ id: column.id, name: rename ? renamed.to : column.name, kind });
  });
  return out;
}

/** Default columns renamed (the User, 2026-12-03: "Paused fits better than
 *  On hold"): a stored board that kept the old default name under its id
 *  reads the new one; one its owner renamed keeps hers. */
const RENAMED_DEFAULT_COLUMNS: Readonly<Record<string, { from: string; to: string }>> = {
  "on-hold": { from: "On hold", to: "Paused" },
  "waiting-to-deploy": { from: "Waiting to deploy", to: "Waiting for delivery" }
};

export interface TaskColumn {
  id: string;
  name: string;
  kind: TaskColumnKind;
}

export interface TaskType {
  id: string;
  name: string;
}

export interface TaskPriority {
  id: string;
  name: string;
  /** Shown in red (Blocker and Critical by default). */
  red: boolean;
}

export type TaskFieldKind = "list" | "number" | "text";
export const TASK_FIELD_KINDS: readonly TaskFieldKind[] = ["list", "number", "text"];

export interface TaskField {
  id: string;
  name: string;
  kind: TaskFieldKind;
  /** The values of a list field, in order. */
  values?: string[];
  /** Shown on the board's cards. */
  onCards: boolean;
}

export interface TaskBoard {
  /** The project folder; "" for chats without one. */
  project: string;
  columns: TaskColumn[];
  types: TaskType[];
  priorities: TaskPriority[];
  fields: TaskField[];
  /** 0 while the board was never changed (the defaults). */
  version: number;
  updatedAt?: string;
  updatedBy?: string;
  /** How many tasks have each type, by type id (types no task has are left
   *  out). Given by a board read that asks for it, for removing a type. */
  typeUse?: Record<string, number>;
}

export interface TaskLink {
  label: string;
  url: string;
}

export type TaskPlanStepStatus = "pending" | "in_progress" | "completed";

/** One step of a plan: the assignee CLI's own (its todo list), or the one
 *  its member writes with app_tasks_plan when its CLI keeps none. */
export interface TaskPlanStep {
  text: string;
  status: TaskPlanStepStatus;
}

/** Who keeps a plan shown on a task or a part: absent, its member's CLI
 *  (its own list, synced by the computer); "agent", its member with
 *  app_tasks_plan (the User, 2026-12-03: a CLI without a list of its own). */
export type TaskPlanBy = "agent";

/** What a member's app_tasks_plan wrote: the plan of the task, or of its own
 *  part of a split one, and what the plan was before. */
export interface TaskPlanWritten {
  taskId: string;
  plan: TaskPlanStep[];
  progress?: TaskSummary["progress"];
  /** Written to the member's part of a split task. */
  part: boolean;
  /** The plan it replaced was its CLI's own list. */
  replacedCli?: boolean;
}

/** How the assignee is doing, as the app sees it in the chat: its turn
 *  runs, it waits for the User's answer, only its CLI's background tasks run
 *  (no turn), its background work on the task stopped without finishing (its
 *  process went away: a quit, a crash, a kill), nothing runs, it left the
 *  chat, the chat was archived. */
export type TaskLiveState = "running" | "waiting" | "background" | "background-stopped" | "idle" | "removed" | "archived";

export interface TaskLive {
  state: TaskLiveState;
  /** The live step line (what the CLI does now), while running. */
  step?: string;
  /** Its CLI's background tasks running now, while running or in the
   *  background (Claude Code's "2 background tasks"). */
  backgroundTasks?: number;
  /** What they are, as the CLI describes them: while they run, and once
   *  they stopped (background-stopped). */
  backgroundLabels?: string[];
  /** Members (handles, no @) its turn on the task ended waiting for: it asked
   *  them and goes on when they answer ("Waits for @nora"). */
  waitsFor?: string[];
  /** When the assignee entered this state. */
  since: string;
}

export interface TaskAssignee {
  participantId: string;
  handle: string;
}

/** Members a task has besides its assignee, at most. */
export const TASK_MEMBERS_MAX = 12;

/**
 * A member that does a part of a task its assignee leads (the User,
 * 2026-12-03): work split among several members has the chat's main session
 * as its assignee, which owns the task's column, and each member owns its
 * part. A task one member does end to end has no members.
 */
export interface TaskMember extends TaskAssignee {
  /** Where its part stands: a column of the task's board, as the member
   *  moved it (by the column's kind, as an assignee moves a task). */
  column: string;
  /** That column's name and kind on the board now. */
  columnName?: string;
  columnKind?: TaskColumnKind;
  /** Its plan, as tasks read in full give it (lists give progress). */
  plan?: TaskPlanStep[];
  /** Who keeps that plan (TaskPlanBy). */
  planBy?: TaskPlanBy;
  /** When its member last wrote its own plan (TaskSummary planAt). */
  planAt?: string;
  progress?: TaskSummary["progress"];
  live?: TaskLive;
  /** Why its part is blocked, as its member said moving it there. */
  columnNote?: string;
  /** The app holds its part in Blocked while its member waits for an
   *  answer (it is at work all the same: partAtWork). */
  heldForAnswer?: boolean;
}

export interface TaskHistoryEntry {
  at: string;
  /** A member's handle, or "User". */
  by: string;
  text: string;
}

export type TaskFieldValue = string | number;

/** A task as lists give it: no notes, plan steps or history. */
export interface TaskSummary {
  id: string;
  project: string;
  title: string;
  /** Ids on the task's board; `labels` names them. */
  type?: string;
  priority?: string;
  column: string;
  fields: Record<string, TaskFieldValue>;
  /** The chat the work is in. */
  conversationId?: string;
  /** That chat's title as the server has it. */
  chatTitle?: string;
  assignee?: TaskAssignee;
  /** Members doing parts of it, when its work is split (TaskMember). */
  members?: TaskMember[];
  links: TaskLink[];
  /** Steps done and in all, and the step in progress, from the plan. */
  progress?: { done: number; total: number; current?: string };
  /** Its checklist's items done and in all (taskChecklist), when it has any. */
  checklistProgress?: TaskChecklistProgress;
  /** Who keeps that plan (TaskPlanBy): the computer's sync sends its CLI's
   *  next list over a member's own one. */
  planBy?: TaskPlanBy;
  /** When its assignee last wrote its own plan (app_tasks_plan, [] too), by
   *  the clock of the device it runs on: a list its CLI made before then
   *  never takes that plan's place (TaskSyncEntry planAt). */
  planAt?: string;
  live?: TaskLive;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  /** When it entered its column, at which change, and who moved it there. */
  columnAt: string;
  columnSeq: number;
  movedBy: string;
  /** The chat of the member that moved it (an older server does not say). */
  movedIn?: string;
  /** Why the app moved it to its column, while it stays there (its
   *  assignee could not: "Stopped by you", "Usage limit", "CLI error",
   *  "Interrupted"). */
  columnNote?: string;
  /** The cards that hold it blocked: those waiting for an answer, and those
   *  answered whose member has not gone on with it yet (taskCards). */
  cards?: TaskCard[];
  /** Names of the ids above, as the board has them now. */
  labels: TaskLabels;
  /** Comments under it (only the count: lists never carry their text). */
  commentCount?: number;
}

export interface TaskLabels {
  column?: string;
  columnKind?: TaskColumnKind;
  /** Its column is the board's work column (the first open one, In
   *  progress): its assignee is at it there, or the app moves it out when
   *  its turn on it is stopped or fails (taskTurnEnds). */
  work?: boolean;
  type?: string;
  priority?: string;
  priorityRed?: boolean;
  /** Field name → value, for fields the board still has. */
  fields?: Record<string, TaskFieldValue>;
}

export interface TaskRecord extends TaskSummary {
  notes: string;
  /** What the User attached to its description (`notes`). */
  attached?: Attached;
  /** Its checklist (taskChecklist); a server from before checklists gives none. */
  checklist?: TaskChecklistItem[];
  /** The papers attached to it (taskPapers); a server from before them gives none. */
  papers?: TaskPaper[];
  /** Its assignee's plan: its CLI's own list, or the one it wrote (planBy). */
  plan?: TaskPlanStep[];
  history: TaskHistoryEntry[];
  /** Who is told of its comments and of its moves to a blocked or done column. */
  subscribers?: TaskSubscriber[];
  /** Its newest comments (TASK_COMMENTS_SHOWN), oldest first. */
  comments?: TaskComment[];
  /** Older comments than these exist (read them with `comments`). */
  olderComments?: boolean;
}

/** Which comments under a task wake a follower: none, only answers to its
 *  own comments, or every one. */
export type TaskFollowComments = "none" | "replies" | "all";

/** A member woken by what it chose of a task's changes (the User,
 *  2026-12-03: "the agent subscribes to a specific change, not everything"):
 *  its moves to the columns it named and the comments it asked for (besides
 *  its assignee and members, who are told of comments anyway). */
export interface TaskSubscriber {
  conversationId: string;
  participantId: string;
  handle: string;
  /** Its chat's title as the server has it. */
  chatTitle?: string;
  at: string;
  /** Who subscribed it: "User", itself, or another member. */
  by: string;
  /** The columns whose arrival wakes it, by name, in the board's order. */
  columns: string[];
  comments: TaskFollowComments;
}

/** What a follower is woken by, in words: "Done, In review · all comments". */
export function taskFollowLabel(subscriber: Pick<TaskSubscriber, "columns" | "comments">, say: (text: AppText) => string = (text) => text): string {
  const comments = subscriber.comments === "all" ? say("all comments") : subscriber.comments === "replies" ? say("replies to its comments") : "";
  return [subscriber.columns.map((name) => boardNameText(name, say)).join(", "), comments].filter(Boolean).join(" · ") || say("nothing");
}

/** Where a comment (or a move) went: woken in its chat, or why not. */
export interface TaskDelivery {
  handle: string;
  conversationId: string;
  participantId: string;
  chatTitle?: string;
  outcome: "delivered" | "not-delivered";
  /** Why it was not delivered, in a line the User and the author read. */
  reason?: string;
}

/** A member of one of a project's chats (project-members). */
export interface TaskProjectMember {
  conversationId: string;
  chatTitle: string;
  participantId: string;
  handle: string;
}

/** A comment under a task: the User's (from the task) or a member's (its
 *  tool), kept on the server with the task. */
export interface TaskComment {
  id: string;
  taskId: string;
  /** Its place among the task's comments. */
  seq: number;
  at: string;
  /** "User" or "@handle". */
  by: string;
  /** The member's chat, for a member's comment. */
  chat?: { id: string; title?: string };
  /** Empty where files are all there is. */
  body: string;
  attached?: Attached;
  /** The comment it answers. */
  replyTo?: string;
  /** Replies in a row before it (TASK_COMMENT_CHAIN_WAKES). */
  chain: number;
  deliveries: TaskDelivery[];
  /** Why it woke nobody at all (the chain or the hourly limit). */
  quiet?: string;
  /** Only in the answer to a member that wrote it: whether it follows the
   *  task now (not when the task has as many followers as it keeps). */
  following?: boolean;
}

/** What the server writes into a member's chat when a task it works on or
 *  follows gets a comment, or is moved to a blocked or done column: the
 *  message that wakes it (ChatMessage metadata `taskNotice`, written only
 *  by the server). */
export interface TaskNotice {
  kind: "comment" | "moved";
  taskId: string;
  /** The task's project (its board). */
  project: string;
  taskTitle: string;
  /** The column's name it stands in now. */
  column: string;
  columnKind?: TaskColumnKind;
  /** The member it is for, and why: its assignee or a subscriber. */
  participantId: string;
  /** Why it is told: its assignee, a member doing a part of it, a follower. */
  reason: "assignee" | "member" | "subscriber";
  /** Who commented or moved it: "User" or "@handle". */
  by: string;
  /** That member's chat's title (another chat than this one). */
  byChatTitle?: string;
  /** A member's chat: the same chat as the one it is told in. */
  byThisChat?: boolean;
  commentId?: string;
  body?: string;
  replyTo?: string;
}

export type TaskErrorCode = "invalid_request" | "access_denied" | "not_found" | "conflict" | "server_unavailable";

export interface TaskError {
  code: TaskErrorCode;
  message: string;
  /** For conflict: the task (or board) as it stands. */
  current?: TaskRecord | TaskBoard;
}

export type TaskResult<T> = { ok: true; value: T } | { ok: false; error: TaskError };

/** The member a request is made for; absent, the User (the owner device only). */
export interface TaskMemberRef {
  conversationId?: string;
  participantId?: string;
}

export interface TaskListQuery {
  /** The owner names the project; a member's is its chat's. */
  project?: string;
  /** Only the tasks of this chat. */
  chat?: string;
  /** Words in the title or notes. */
  query?: string;
  /** Only this column (id or name). */
  column?: string;
  /** Only this assignee (handle or member id). */
  assignee?: string;
  /** The board's filters, several values each, none meaning all: the tasks
   *  of these chats (with chat, of any of them), in these columns, of these
   *  types and priorities (ids), assigned to or split among these
   *  handles (TASK_NOT_ASSIGNED: nobody is assigned), and whose list fields
   *  hold one of these values (by field id). A server from before them
   *  leaves them out: the board filters what it gives as well. */
  chats?: string[];
  columns?: string[];
  types?: string[];
  priorities?: string[];
  assignees?: string[];
  fieldValues?: Record<string, string[]>;
  /** The board asks whom and which chats its filters offer (TaskListValue
   *  assignees and chats); no other list pays for them. */
  filterChoices?: boolean;
  /** Closed tasks given per closed column (default TASK_DONE_SHOWN). */
  doneLimit?: number;
}

/** The assignee filter's value for tasks nobody is assigned. */
export const TASK_NOT_ASSIGNED = "__not-assigned__";

export interface TaskListValue {
  board: TaskBoard;
  tasks: TaskSummary[];
  /** Closed tasks per closed column, all of them (some may not be given). */
  doneTotals: Record<string, number>;
  /** Everyone the tasks of the chats asked for are assigned to or split
   *  among, whatever the other filters let through: who the assignee
   *  filter offers (a server from before it says none). */
  assignees?: string[];
  /** The chats of the project's tasks, whatever the filters let through:
   *  what the chat filter offers besides the chats the computer lists. */
  chats?: { id: string; title?: string }[];
}

/** What a create or an update sets; names or ids for column, type, priority,
 *  field ids or names for fields, a handle or member id for the assignee. */
export interface TaskFieldsChange {
  title?: string;
  notes?: string;
  type?: string | null;
  priority?: string | null;
  column?: string;
  fields?: Record<string, TaskFieldValue | null>;
  /** All links (replaces them). */
  links?: TaskLink[];
  /** Links added to the ones the task has. */
  addLinks?: TaskLink[];
  /** A handle or member id of the task's chat, or "self"; the chat's main
   *  session (or the User) may also name a member just added, by id and
   *  handle, before the server's copy of the chat has it. */
  assignee?: string | null | TaskAssignee;
  /** Into the board's first open column (delegated work). */
  startOpen?: boolean;
  /** Why the task (or the member's own part) is blocked: required of a
   *  member moving it to a blocked column, one short line its card shows
   *  (the User, 2026-12-03: "of course there must be a reason"). */
  reason?: string;
  /** The member has app_tasks_block: a move into a Blocked column is refused
   *  (it goes with a card). A program from before it says why with `reason`. */
  blocksWithCards?: boolean;
  /** The chat's main session gives a member (by id and handle) a part of
   *  the task (a delegation of a task already on the board): a task with no
   *  assignee becomes the member's; one given to another member is split,
   *  the main session becoming its assignee and the earlier assignee one of
   *  its members (the User, 2026-12-03). */
  addMember?: TaskAssignee;
  /** Its checklist's items added, reworded, ticked or removed (taskChecklist). */
  checklist?: TaskChecklistChange;
  /** Papers attached to it and taken off it, by artifactId (taskPapers). */
  addPapers?: string[];
  removePapers?: string[];
  /** The User's only: files added to its description, and those taken off it, by id. */
  attached?: Attached;
  detached?: string[];
}

export interface TaskCreateRequest extends TaskFieldsChange {
  requestId: string;
  /** The new task's id, chosen by the asking app (a delegation names the
   *  task on its member request before the server answers). */
  id?: string;
  /** The owner: the project and the chat of a new task. */
  project?: string;
  chat?: string;
}

export interface TaskUpdateRequest extends TaskFieldsChange {
  requestId: string;
  taskId: string;
  /** Required when the title, notes or all links change. */
  baseVersion?: number;
  /** A note in the task's history ("Rework: …"). */
  historyNote?: string;
  /** The User only: the chat the task is worked in now, of its project
   *  (Start on the board makes one). */
  chat?: string;
}

/** A member blocks a task with cards, or withdraws cards it raised
 *  (app_tasks_block; the cards as taskCardFromInput reads them). */
export interface TaskBlockRequest {
  requestId: string;
  taskId: string;
  cards?: unknown;
  /** Ids of open cards no longer needed. */
  withdraw?: unknown;
  /** The chat's main session on a split task: whose part it blocks. */
  member?: string;
}

/** What a block did: the task as it stands and the cards it raised. */
export interface TaskBlocked {
  task: TaskRecord;
  /** With what each asks, as the server keeps it. */
  raised: Array<TaskCard & { set?: ChatUserQuestionSet }>;
}

export interface TaskBoardChange {
  columns?: Array<Partial<TaskColumn> & { name: string; kind: TaskColumnKind }>;
  types?: Array<Partial<TaskType> & { name: string }>;
  priorities?: Array<Partial<TaskPriority> & { name: string }>;
  fields?: Array<Partial<TaskField> & { name: string; kind: TaskFieldKind }>;
  /** For each removed type that tasks have, the type they move to, by id or
   *  name: every task keeps a type (the User, 2026-12-02), so removing a type
   *  tasks have without one is refused. */
  typeReplacements?: Record<string, string>;
}

/** Plan and live state the computer sees in its chats, last write wins. */
export interface TaskSyncEntry {
  taskId: string;
  plan?: TaskPlanStep[] | null;
  /** When its CLI made that list, by the clock of the device its member runs
   *  on (its progress's createdAt): a member's own plan written later stays. */
  planAt?: string;
  live?: TaskLive | null;
  /** Its members' plan and live state, each by id (members it has only). */
  members?: Array<{ participantId: string; plan?: TaskPlanStep[] | null; planAt?: string; live?: TaskLive | null }>;
}

export interface TaskHeadValue {
  /** The latest change: a higher one means something changed. */
  head: number;
  /** Tasks waiting for the User's answer, in every project. */
  waiting: number;
}

export interface TaskChangesValue {
  tasks: TaskSummary[];
  /** Ids of tasks deleted in this stretch. */
  deleted: string[];
  /** Projects whose board changed in this stretch. */
  boards: string[];
  head: number;
  /** Where the next page starts; absent when this was the last one. */
  next?: number;
}

export interface TaskProjectsValue {
  /** Every project with a chat or a board, "" (No project) included when used. */
  projects: Array<{ project: string; open: number; waiting: number }>;
}

/** Where the board window opens: a project, filtered to a chat, at a task
 *  (the side panel's Open board and Open on the board). */
export interface TasksBoardTarget {
  project?: string;
  chat?: string;
  taskId?: string;
}

/** A chat the main window brings forward from the board (Open in chat), at
 *  a message of it when one is named. */
export interface TaskChatTarget {
  conversationId: string;
  messageId?: string;
  /** A pending request card of the chat (a question, a permission), which
   *  belongs to no message: the chat opens on it. */
  approvalId?: string;
  /** A member of the chat: its session opens (a member of a split task), on
   *  its `approvalId` card when one is named. */
  participantId?: string;
  /** A paper of the chat: it opens beside it. */
  artifactId?: string;
}

/** Why a chat the server knows was not opened (after "Not found: "). */
export const CHAT_NOT_HERE = "Its chat is not on this computer.";

/** What the windows are told when tasks may have changed (tasks:updated). */
export interface TasksUpdatedEvent {
  /** The server's latest change, when known. */
  head?: number;
  /** Tasks waiting for the User's answer (the sidebar's count). */
  waiting?: number;
}

/** What a `cards-ready` did: the chats asked now, and those still to ask. */
export interface TaskCardsAsked {
  asked: number;
  left: number;
}

/** A task's notice in a chat (TaskNotice), only as the server wrote it: a
 *  device's copy of a message carries what the server let through
 *  (storedMessage strips one a device made). */
export function taskNoticeOfMessage(message: { role?: string; metadata?: { serverWriter?: unknown; taskNotice?: unknown } }): TaskNotice | undefined {
  if (message.role !== "system" || message.metadata?.serverWriter !== URGENT_ALERT_SERVER_WRITER) return undefined;
  const notice = message.metadata.taskNotice as TaskNotice | undefined;
  if (!notice || typeof notice !== "object" || (notice.kind !== "comment" && notice.kind !== "moved") || typeof notice.taskId !== "string" ||
    typeof notice.participantId !== "string") return undefined;
  return notice;
}

/** Why a member is told of a task's comment or move, in its words. */
export function taskNoticeWhy(reason: TaskNotice["reason"]): string {
  return reason === "assignee" ? "you are its assignee" : reason === "member" ? "you work on a part of it" : "you follow it";
}

/** Who a task's notice is from, as its card and the phone say it. */
export function taskNoticeFrom(notice: Pick<TaskNotice, "by" | "byChatTitle" | "byThisChat">): string {
  return notice.byThisChat ? `${notice.by}, this chat` : notice.byChatTitle ? `${notice.by} in ${notice.byChatTitle}` : notice.by;
}

/** A task's notice in words for the User (the phone's row, a chat's
 *  preview): the comment with where it came from, or the move in one line;
 *  never what the app tells the member in it. */
export function taskNoticeUserText(notice: TaskNotice): string {
  if (notice.kind === "moved") return `Task “${notice.taskTitle}” moved to ${notice.column} by ${taskNoticeFrom(notice)}`;
  return `Comment on task “${notice.taskTitle}” from ${taskNoticeFrom(notice)}:\n\n${notice.body ?? ""}`;
}

/** One signed request to the server's tasks. */
export type HubTasksRequest =
  | ({ action: "list" } & TaskMemberRef & TaskListQuery)
  | ({ action: "read"; taskId: string } & TaskMemberRef)
  | ({ action: "create" } & TaskMemberRef & TaskCreateRequest)
  | ({ action: "update" } & TaskMemberRef & TaskUpdateRequest)
  | ({ action: "block" } & TaskMemberRef & TaskBlockRequest)
  | ({ action: "board"; project?: string; /** With typeUse (removing a type). */ typeUse?: boolean } & TaskMemberRef)
  | ({ action: "board-update"; requestId: string; project?: string; baseVersion: number } & TaskMemberRef & TaskBoardChange)
  /** A comment under a task; its assignee, members and the subscribers that
   *  asked for it are woken (not its author). A member that comments is told
   *  of the answers to it from then on. */
  | ({ action: "comment"; taskId: string; body: string; attached?: Attached; replyTo?: string; requestId: string } & TaskMemberRef)
  /** What one file attached to a task or to a comment is (ChatAttachment); its bytes are read as any file's. */
  | ({ action: "file"; fileId: string } & TaskMemberRef)
  /** A task's comments before `before` (its seq), newest last. */
  | ({ action: "comments"; taskId: string; before?: number; limit?: number } & TaskMemberRef)
  /** A member writes its plan of steps (app_tasks_plan): its task's as its
   *  assignee, its own part's on a split one; [] clears it. `at`: when, by
   *  the clock of the device the member runs on (TaskSummary planAt). Never
   *  a new version, as a sync's plan is not. */
  | ({ action: "plan"; taskId: string; steps: TaskPlanStep[]; at?: string } & TaskMemberRef)
  /** Follow a task or stop. A member does it for itself; the owner names
   *  the member (`member`), any member of a chat of the task's project.
   *  `columns` (names or ids) and `comments` say what wakes it; sent again,
   *  they replace what it chose. */
  | ({ action: "subscribe"; taskId: string; on: boolean; member?: { conversationId: string; participantId: string };
    columns?: string[]; comments?: TaskFollowComments } & TaskMemberRef)
  /** The device's members have app_tasks_block: the main sessions of its
   *  chats are asked, once, about tasks blocked without a card, one chat per
   *  call (TaskCardsAsked). */
  | { action: "cards-ready" }
  // The owner only.
  | { action: "projects" }
  /** The members of the project's chats not archived: who the User may
   *  subscribe to a task. */
  | { action: "project-members"; project: string }
  | { action: "head" }
  // Tasks not closed that have an assignee, in every project (the computer
  // keeps their plan and live state current).
  | { action: "open-assigned" }
  | { action: "changes"; after: number }
  | { action: "sync"; entries: TaskSyncEntry[] }
  | { action: "delete"; taskId: string }
  /** The computer's copy of the board (shared/serverMove.ts): read in the
   *  order of changes, and put on a server it links to for the first time. */
  | { action: "export"; after?: number }
  | { action: "import"; tasks?: TaskCopyRow[]; comments?: TaskCopyRow[]; subscriptions?: TaskCopyRow[]; boards?: TaskCopyRow[] };

/** What a deletion took with the task: its device lets its own copies go. */
export interface TaskDeleted {
  deleted: boolean;
  files?: ChatAttachment[];
}

/** The task actions that change something (sent as POST); the rest only read. */
export const TASK_CHANGE_ACTIONS = ["create", "update", "block", "cards-ready", "board-update", "sync", "delete", "comment", "subscribe", "plan", "import"] as const;

export function isTaskChangeAction(action: string): boolean {
  return (TASK_CHANGE_ACTIONS as readonly string[]).includes(action);
}

/** The board a project starts with (the User, 2026-11-30: these columns,
 *  three types, Jira's priorities). */
export function defaultTaskBoard(project: string): TaskBoard {
  return {
    project,
    columns: [
      { id: "backlog", name: "Backlog", kind: "backlog" },
      { id: "in-progress", name: "In progress", kind: "working" },
      { id: "in-review", name: "In review", kind: "other" },
      { id: "blocked", name: "Blocked", kind: "blocked" },
      { id: "on-hold", name: "Paused", kind: "paused" },
      { id: "waiting-to-deploy", name: "Waiting for delivery", kind: "other" },
      { id: "done", name: "Done", kind: "done" }
    ],
    types: [
      { id: "bug", name: "Bug" },
      { id: "feature", name: "Feature" },
      { id: "analysis", name: "Analysis" }
    ],
    priorities: [
      { id: "blocker", name: "Blocker", red: true },
      { id: "critical", name: "Critical", red: true },
      { id: "major", name: "Major", red: false },
      { id: "minor", name: "Minor", red: false },
      { id: "trivial", name: "Trivial", red: false }
    ],
    fields: [],
    version: 0
  };
}

/** The columns, types and priorities by the names the app gave them: any
 *  other name is the User's own, and nobody translates it. */
const OWN_BOARD_NAMES: ReadonlySet<string> = (({ columns, types, priorities }) =>
  new Set([...columns, ...types, ...priorities].map((entry) => entry.name)))(defaultTaskBoard(""));

/** A column's, type's or priority's name as a screen says it: `say` puts the app's own words in its language. */
export function boardNameText(name: string, say: (text: AppText) => string): string {
  return OWN_BOARD_NAMES.has(name) ? say(appSentence(name)) : name;
}

/** The priority a new task gets when none is named (the User, 2026-12-02:
 *  Major), if the board still has it. */
export function defaultTaskPriority(board: Pick<TaskBoard, "priorities">): TaskPriority | undefined {
  return boardEntry(board.priorities, "major");
}

/** Why a new task cannot have this type (every task has one of its board's,
 *  the User, 2026-12-02), or nothing when it can. A board without types
 *  takes tasks without one. */
export function taskTypeRefusal(board: Pick<TaskBoard, "types">, asked: unknown, isNew: boolean): string | undefined {
  const names = board.types.map((type) => type.name).join(", ");
  if (asked === undefined && !isNew) return undefined;
  if (typeof asked !== "string" || !asked.trim()) {
    return board.types.length > 0 ? `A task needs a type: one of ${names}.` : undefined;
  }
  return boardEntry(board.types, asked) ? undefined : `The board has no type "${asked.trim().slice(0, 60)}". Types: ${names || "none"}.`;
}

/** The column a new task lands in from the board: the first backlog one,
 *  else the first one. */
export function backlogColumn(board: TaskBoard): TaskColumn {
  return board.columns.find((column) => column.kind === "backlog") ?? board.columns[0];
}

/** The board's Working column (In progress), where an assignee puts a task
 *  it works on right now (the User's Start puts it there); a board may have
 *  none. */
export function workColumn(board: Pick<TaskBoard, "columns">): TaskColumn | undefined {
  return board.columns.find((column) => column.kind === "working");
}

/** The default board's Paused column (its id stays when it is renamed). */
export const TASK_ON_HOLD_COLUMN_ID = "on-hold";

/** Where the app puts a task out of the Working column when its assignee
 *  cannot move it (the User, 2026-12-02), by kind: Paused after a Stop, the
 *  first Blocked column after a failure, the Backlog when nobody can work on
 *  it; none when the board has no column of that kind (the task stays, its
 *  card says why). */
export function appMoveColumn(board: Pick<TaskBoard, "columns">, to: "paused" | "blocked" | "backlog"): TaskColumn | undefined {
  return board.columns.find((entry) => entry.kind === to);
}

/** An entry of a board found by id or by name (any case). */
export function boardEntry<T extends { id: string; name: string }>(entries: readonly T[], asked: string): T | undefined {
  const key = asked.trim().toLowerCase();
  if (!key) return undefined;
  return entries.find((entry) => entry.id === asked) ?? entries.find((entry) => entry.name.toLowerCase() === key);
}

/** A column named by its id or name; a default column renamed since
 *  (RENAMED_DEFAULT_COLUMNS) answers to its old name too, as members and
 *  programs from before the rename still call it. */
export function boardColumn<T extends { id: string; name: string }>(columns: readonly T[], asked: string): T | undefined {
  const found = boardEntry(columns, asked);
  if (found) return found;
  const key = asked.trim().toLowerCase();
  const id = Object.keys(RENAMED_DEFAULT_COLUMNS).find((renamed) => RENAMED_DEFAULT_COLUMNS[renamed].from.toLowerCase() === key);
  return id ? columns.find((column) => column.id === id) : undefined;
}

/** "2/6" and the step in progress, from a plan. */
export function taskProgress(plan: readonly TaskPlanStep[] | undefined): TaskSummary["progress"] {
  if (!plan?.length) return undefined;
  const current = plan.find((step) => step.status === "in_progress")?.text;
  return { done: plan.filter((step) => step.status === "completed").length, total: plan.length, ...(current ? { current } : {}) };
}

/** A project's name as lists show it (the folder's last part). */
export function taskProjectName(project: string): string {
  if (!project) return "No project";
  const parts = project.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || project;
}
