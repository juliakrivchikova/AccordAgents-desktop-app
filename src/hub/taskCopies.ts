import {
  TASKS_MAX, TASK_CHANGES_PAGE, TASK_COMMENTS_SERVER_MAX, defaultTaskBoard,
  type HubTasksRequest, type TaskBoard, type TaskChangesValue, type TaskError, type TaskResult
} from "../shared/tasks";
import {
  TASK_BOARD_COPY_COLUMNS, TASK_COMMENT_COPY_COLUMNS, TASK_COPY_COLUMNS, TASK_SUBSCRIPTION_COPY_COLUMNS,
  type TaskCopyRow, type TaskExportValue, type TaskImportValue
} from "../shared/serverMove";
import { jsonColumn } from "../main/services/sqliteSession";
import { quote } from "./memoryRows";
import { TASK_BUMP_SQL, TASK_FROM, TASK_SEQ_SQL, TASK_SUMMARY_COLUMNS, summaryOfTask, type TaskRow } from "./taskRows";

interface Io {
  query<T>(sql: string): Promise<T[]>;
  run(sql: string): Promise<void>;
}

type Import = Extract<HubTasksRequest, { action: "import" }>;

/** Tasks a page of the export holds at most, and about how much it says. */
const EXPORT_PAGE = 50;
const EXPORT_PAGE_BYTES = 2 * 1024 * 1024;
/** Columns as a select names them, read back under their own names. */
const read = (columns: readonly string[]): string => columns.map((column) => (column.endsWith("_json") ? jsonColumn(column, column) : column)).join(", ");

/** Rows one import takes at most (its body is small anyway). */
const IMPORT_ROWS_MAX = 2_000;
const VALUE_MAX_CHARS = 200_000;
const TASK_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Columns that are never empty, with what an empty one becomes. */
const TASK_DEFAULTS: Readonly<Record<string, string | number>> = {
  moved_by: "", fields_json: "{}", links_json: "[]", history_json: "[]", notes: "", search_text: ""
};
const TASK_REQUIRED = ["id", "project", "title", "column_id", "column_at", "version", "created_at", "updated_at", "created_by", "updated_by"];
const BOARD_REQUIRED = ["project", "board_json", "version"];
const COMMENT_REQUIRED = ["id", "task_id", "project", "seq", "at", "by", "body"];
const COMMENT_DEFAULTS: Readonly<Record<string, string | number>> = { chain: 0 };
const SUBSCRIPTION_REQUIRED = ["task_id", "conversation_id", "participant_id", "handle", "at", "by"];

/**
 * The order of changes on the server's tasks, read two ways: what changed
 * (summaries, for the computer's windows and wakes) and the whole of it (the
 * computer's copy of the board, put on a server it moves to; shared/serverMove.ts).
 */
export class TaskCopies {
  constructor(
    private readonly io: Io,
    private readonly boards: (projects: Iterable<string>) => Promise<Map<string, TaskBoard>>
  ) {}

  async headSeq(): Promise<number> {
    const rows = await this.io.query<{ value: number }>("select value from hub_task_counter where key = 'change_seq';");
    return Number(rows[0]?.value ?? 0);
  }

  /** What changed after a place in the order of changes, a page at a time. */
  async changes(after: unknown): Promise<TaskResult<TaskChangesValue>> {
    if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 0) return invalid("Name the place to read changes after.");
    const head = await this.headSeq();
    const rows = await this.io.query<TaskRow>(`select ${TASK_SUMMARY_COLUMNS} from ${TASK_FROM} where t.change_seq > ${after}
      order by t.change_seq limit ${TASK_CHANGES_PAGE + 1};`);
    const more = rows.length > TASK_CHANGES_PAGE;
    const page = rows.slice(0, TASK_CHANGES_PAGE);
    const through = more ? Number(page[page.length - 1].changeSeq) : head;
    const deleted = await this.io.query<{ id: string }>(`select id from hub_task_deleted where change_seq > ${after} and change_seq <= ${through} order by change_seq;`);
    const boardRows = await this.io.query<{ project: string }>(`select project from hub_task_boards where change_seq > ${after} and change_seq <= ${through};`);
    const boards = await this.boards(page.map((row) => row.project));
    return {
      ok: true,
      value: {
        tasks: page.map((row) => summaryOfTask(row, boards.get(row.project) ?? defaultTaskBoard(row.project))),
        deleted: deleted.map((row) => row.id),
        boards: boardRows.map((row) => row.project),
        head,
        ...(more ? { next: through } : {})
      }
    };
  }

  /** Every task changed after a place, whole (comments and followers with
   *  it), with the boards changed and the tasks deleted in that span. */
  async exportPage(after: unknown): Promise<TaskResult<TaskExportValue>> {
    const from = after ?? 0;
    if (typeof from !== "number" || !Number.isSafeInteger(from) || from < 0) return invalid("Name the place to read tasks after.");
    const head = await this.headSeq();
    const rows = await this.io.query<TaskCopyRow & { change_seq: number }>(`select ${read(TASK_COPY_COLUMNS)}, change_seq from hub_tasks
      where change_seq > ${from} order by change_seq, id limit ${EXPORT_PAGE * 2};`);
    // What is under each task, read for the whole page at once.
    const ids = rows.map((row) => quote(String(row.id))).join(", ") || "''";
    const commentsOf = groupBy(await this.io.query<TaskCopyRow>(`select ${read(TASK_COMMENT_COPY_COLUMNS)} from hub_task_comments
      where task_id in (${ids}) order by task_id, seq;`));
    const subscriptionsOf = groupBy(await this.io.query<TaskCopyRow>(`select ${read(TASK_SUBSCRIPTION_COPY_COLUMNS)} from hub_task_subscriptions
      where task_id in (${ids});`));
    const tasks: TaskExportValue["tasks"] = [];
    let bytes = 0;
    for (const { change_seq: changeSeq, ...row } of rows) {
      const last = tasks[tasks.length - 1];
      // A page ends between two places in the order, never inside one.
      if (last && last.changeSeq !== Number(changeSeq) && (tasks.length >= EXPORT_PAGE || bytes > EXPORT_PAGE_BYTES)) break;
      const id = String(row.id);
      const task = { row, comments: commentsOf.get(id) ?? [], subscriptions: subscriptionsOf.get(id) ?? [], changeSeq: Number(changeSeq) };
      bytes += Buffer.byteLength(JSON.stringify(task));
      tasks.push(task);
    }
    const more = rows.length > tasks.length || rows.length === EXPORT_PAGE * 2;
    const through = more ? tasks[tasks.length - 1].changeSeq : head;
    const boards = await this.io.query<TaskCopyRow>(`select ${read(TASK_BOARD_COPY_COLUMNS)} from hub_task_boards
      where change_seq > ${from} and change_seq <= ${through};`);
    const deleted = await this.io.query<{ id: string }>(`select id from hub_task_deleted where change_seq > ${from} and change_seq <= ${through} order by change_seq;`);
    return { ok: true, value: { tasks, boards, deleted: deleted.map((row) => row.id), head, ...(more ? { next: through } : {}) } };
  }

  /**
   * Puts the computer's copy here, each row as it was: what this server has
   * none of, and what the copy holds a later version of (the computer comes
   * back from another server it worked on). A task this server deleted stays
   * deleted. A moved task never wakes anyone: it comes with no move of its
   * own (column_seq 0) and tells nobody.
   */
  async importRows(request: Import): Promise<TaskResult<TaskImportValue>> {
    const sent = [request.boards, request.tasks, request.comments, request.subscriptions];
    if (sent.some((raw) => raw !== undefined && !Array.isArray(raw))) return invalid("Rows of an import are a list.");
    if (sent.reduce((total, raw) => total + (raw?.length ?? 0), 0) > IMPORT_ROWS_MAX) return invalid(`An import takes at most ${IMPORT_ROWS_MAX} rows.`);
    // A row this server cannot keep is left out, never the rows beside it.
    const validTask = (row: TaskCopyRow) => TASK_ID.test(String(row.id));
    const validUnder = (row: TaskCopyRow) => TASK_ID.test(String(row.task_id));
    const boardRows = rowsOf(request.boards, TASK_BOARD_COPY_COLUMNS, BOARD_REQUIRED, {});
    const taskRows = rowsOf(request.tasks, TASK_COPY_COLUMNS, TASK_REQUIRED, TASK_DEFAULTS).filter(validTask).map(withoutLive);
    const commentRows = rowsOf(request.comments, TASK_COMMENT_COPY_COLUMNS, COMMENT_REQUIRED, COMMENT_DEFAULTS).filter(validUnder);
    const subscriptionRows = rowsOf(request.subscriptions, TASK_SUBSCRIPTION_COPY_COLUMNS, SUBSCRIPTION_REQUIRED, {}).filter(validUnder);
    // Only what is new here, or a later version of what it has, is written;
    // only what is new counts against what the server keeps.
    const taskIds = inList(taskRows.map((row) => String(row.id)));
    const held = new Map((await this.io.query<{ id: string; version: number; updatedAt: string }>(`select id, version, updated_at as updatedAt
      from hub_tasks where id in (${taskIds});`)).map((row) => [row.id, row]));
    const deleted = new Set((await this.io.query<{ id: string }>(`select id from hub_task_deleted where id in (${taskIds});`)).map((row) => row.id));
    const taskLater = taskRows.filter((row) => !deleted.has(String(row.id)) && laterThan(row, held.get(String(row.id))));
    const boardsHeld = new Map((await this.io.query<{ project: string; version: number }>(`select project, version from hub_task_boards
      where project in (${inList(boardRows.map((row) => String(row.project)))});`)).map((row) => [row.project, Number(row.version)]));
    const boardWrites = boardRows.filter((row) => !boardsHeld.has(String(row.project)) || Number(row.version) > boardsHeld.get(String(row.project))!);
    const knownComments = new Set((await this.io.query<{ id: string }>(`select id from hub_task_comments
      where id in (${inList(commentRows.map((row) => String(row.id)))});`)).map((row) => row.id));
    const commentsNew = commentRows.filter((row) => !knownComments.has(String(row.id)));
    // Past what the server keeps, the rest is left out (what fits comes).
    const before = await this.counts();
    let room = Math.max(0, TASKS_MAX - before.tasks);
    const taskWrites = taskLater.filter((row) => held.has(String(row.id)) || room-- > 0);
    const newComments = commentsNew.slice(0, Math.max(0, TASK_COMMENTS_SERVER_MAX - before.comments));
    const taskSet = TASK_COPY_COLUMNS.filter((column) => column !== "id").map((column) => `${column} = excluded.${column}`).join(", ");
    const boardSet = TASK_BOARD_COPY_COLUMNS.filter((column) => column !== "project").map((column) => `${column} = excluded.${column}`).join(", ");
    const sql = [
      ...boardWrites.map((row) => `${TASK_BUMP_SQL} insert into hub_task_boards(${TASK_BOARD_COPY_COLUMNS.join(", ")}, change_seq)
        values (${values(TASK_BOARD_COPY_COLUMNS, row)}, ${TASK_SEQ_SQL}) on conflict(project) do update set ${boardSet}, change_seq = excluded.change_seq;`),
      ...taskWrites.map((row) => `${TASK_BUMP_SQL} insert into hub_tasks(${TASK_COPY_COLUMNS.join(", ")}, change_seq)
        values (${values(TASK_COPY_COLUMNS, row)}, ${TASK_SEQ_SQL}) on conflict(id) do update set ${taskSet}, change_seq = excluded.change_seq;`),
      ...newComments.map((row) => `insert or ignore into hub_task_comments(${TASK_COMMENT_COPY_COLUMNS.join(", ")})
        select ${values(TASK_COMMENT_COPY_COLUMNS, row)} where exists (select 1 from hub_tasks where id = ${quote(String(row.task_id))});`),
      ...subscriptionRows.map((row) => `insert or ignore into hub_task_subscriptions(${TASK_SUBSCRIPTION_COPY_COLUMNS.join(", ")})
        select ${values(TASK_SUBSCRIPTION_COPY_COLUMNS, row)} where exists (select 1 from hub_tasks where id = ${quote(String(row.task_id))});`),
      // A task that got new comments is read again by the computer's windows.
      ...[...new Set(newComments.map((row) => String(row.task_id)))].map((id) => `${TASK_BUMP_SQL}
        update hub_tasks set change_seq = ${TASK_SEQ_SQL} where id = ${quote(id)};`)
    ];
    if (sql.length) await this.io.run(`begin immediate; ${sql.join("\n")} commit;`);
    const after = await this.counts();
    return {
      ok: true,
      value: {
        tasks: after.tasks - before.tasks,
        comments: after.comments - before.comments,
        subscriptions: after.subscriptions - before.subscriptions,
        boards: after.boards - before.boards
      }
    };
  }

  private async counts(): Promise<TaskImportValue> {
    const rows = await this.io.query<TaskImportValue>(`select (select count(*) from hub_tasks) as tasks, (select count(*) from hub_task_comments) as comments,
      (select count(*) from hub_task_subscriptions) as subscriptions, (select count(*) from hub_task_boards) as boards;`);
    const row = rows[0];
    return { tasks: Number(row?.tasks ?? 0), comments: Number(row?.comments ?? 0), subscriptions: Number(row?.subscriptions ?? 0), boards: Number(row?.boards ?? 0) };
  }
}

/** The rows of one table as sent that a task keeps: every column known,
 *  each a string, a finite number or null, the required ones there. */
function rowsOf(raw: unknown, columns: readonly string[], required: readonly string[], defaults: Readonly<Record<string, string | number>>): TaskCopyRow[] {
  if (!Array.isArray(raw)) return [];
  const rows: TaskCopyRow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row: TaskCopyRow = {};
    const fits = columns.every((column) => {
      const value = (item as Record<string, unknown>)[column] ?? defaults[column] ?? null;
      row[column] = value as string | number | null;
      if (value === null) return !required.includes(column);
      return (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && value.length <= VALUE_MAX_CHARS && !value.includes("\u0000"));
    });
    if (fits) rows.push(row);
  }
  return rows;
}

/** A moved task comes with no turn of its own running here (that is the
 *  old server's) and no move anyone is told of (column_seq 0). */
function withoutLive(row: TaskCopyRow): TaskCopyRow {
  let members = row.members_json;
  if (typeof members === "string") {
    try {
      const parsed = JSON.parse(members) as unknown;
      if (Array.isArray(parsed)) members = JSON.stringify(parsed.map((member) => member && typeof member === "object" ? { ...member, live: undefined } : member));
    } catch {
      // Kept as it was: the server reads it as it reads any.
    }
  }
  return { ...row, live_json: null, members_json: members, column_seq: 0 };
}

function values(columns: readonly string[], row: TaskCopyRow): string {
  return columns.map((column) => {
    const value = row[column];
    return value === null || value === undefined ? "null" : typeof value === "number" ? String(value) : quote(value);
  }).join(", ");
}

/** The copy's row is new here, or a later version of the task kept here. */
function laterThan(row: TaskCopyRow, held: { version: number; updatedAt: string } | undefined): boolean {
  if (!held) return true;
  const version = Number(row.version);
  return version > Number(held.version) || (version === Number(held.version) && String(row.updated_at) > held.updatedAt);
}

function inList(ids: string[]): string {
  return ids.length ? ids.map(quote).join(", ") : "''";
}

function groupBy(rows: TaskCopyRow[]): Map<string, TaskCopyRow[]> {
  const out = new Map<string, TaskCopyRow[]>();
  for (const row of rows) {
    const id = String(row.task_id);
    const list = out.get(id);
    if (list) list.push(row);
    else out.set(id, [row]);
  }
  return out;
}

function invalid(message: string): { ok: false; error: TaskError } {
  return { ok: false, error: { code: "invalid_request", message } };
}
