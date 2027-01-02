import { SERVER_COPY_PAGE_BYTES, type TaskCopyRow, type TaskExportValue, type TaskImportValue } from "../../../shared/serverMove";
import type { HubTasksRequest, TaskResult } from "../../../shared/tasks";
import { jsonColumn } from "../sqliteSession";
import type { CopyLink, CopyOutcome, ServerCopy } from "./serverCopies";

/** Where this computer read the server's tasks to, per server. */
const CURSOR_KEY = (hubId: string) => `task-copy-cursor:${hubId}`;
/** That the copy of the board was put on a server (once each). */
const MOVED_KEY = (hubId: string) => `task-copy-moved:${hubId}`;
/** Rows of the copy read at a time when moving it. */
const READ_PAGE = 200;
/** Rows one import takes at most (the server's limit). */
const IMPORT_ROWS = 2_000;
/** A row bigger than this never fits one request (the server takes 256 KB). */
const ROW_MAX_BYTES = 240 * 1024;

interface Database {
  queryJson<T>(sql: string): Promise<T[]>;
  runSql(sql: string): Promise<void>;
}

interface ClientState {
  clientState(key: string): Promise<string | undefined>;
  setClientState(key: string, value: string): Promise<void>;
}

type ImportPart = "boards" | "tasks" | "comments" | "subscriptions";

/**
 * The computer's copy of the task board (every task with its comments and
 * followers, and the boards), so the board moves with the chats to another
 * server (the User, 2026-12-22: it stayed on the one she left). The copy
 * follows the server's order of changes; on a server the computer links to
 * for the first time it is put there, each task as it was, where that server
 * has none of that id.
 */
export class TaskCopy implements ServerCopy {
  readonly name = "tasks";
  /** Members' task requests wait while it moves: a task they made meanwhile
   *  would stand beside the one about to arrive. */
  readonly holds = true;
  private ready?: Promise<void>;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly database: () => Database,
    private readonly state: () => ClientState,
    private readonly log: (event: string, payload: Record<string, unknown>) => void = () => undefined
  ) {}

  private init(): Promise<void> {
    this.ready ??= this.database().runSql(`
      create table if not exists task_copy (id text primary key, change_seq integer not null, row_json text not null);
      create table if not exists task_copy_comments (id text primary key, task_id text not null, row_json text not null);
      create index if not exists task_copy_comments_task on task_copy_comments(task_id);
      create table if not exists task_copy_subscriptions (task_id text not null, conversation_id text not null, participant_id text not null,
        row_json text not null, primary key (task_id, conversation_id, participant_id));
      create table if not exists task_copy_boards (project text primary key, row_json text not null);
      create table if not exists task_copy_deleted (id text primary key);
    `).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  /** One thing at a time: a read of the server never crosses a move. */
  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work);
    this.chain = run.catch(() => undefined);
    return run;
  }

  async needsMove(hubId: string): Promise<boolean> {
    return !await this.state().clientState(MOVED_KEY(hubId));
  }

  sync(link: CopyLink, hubId: string): Promise<CopyOutcome> {
    return this.serialize(async () => {
      await this.init();
      const state = this.state();
      let place = Number(await state.clientState(CURSOR_KEY(hubId)) || 0);
      let changed = 0;
      for (let page = 0; page < 1_000; page += 1) {
        const result = await link.tasks<TaskExportValue>({ action: "export", after: place });
        if (!result.ok && /^Unknown task action/.test(result.error.message)) return this.later(result);
        if (!result.ok) return this.failed("sync", result);
        // The server's tasks were started anew under the same name: read
        // everything again (nothing here is dropped for it).
        if (result.value.head < place) {
          this.log("tasks.copy.cursor-reset", { head: result.value.head, cursor: place });
          place = 0;
          continue;
        }
        const statements = [
          ...result.value.tasks.flatMap((task) => {
            const id = quote(String(task.row.id));
            return [
              `insert into task_copy(id, change_seq, row_json) values (${id}, ${Math.max(0, Math.floor(task.changeSeq))}, ${json(task.row)})
                on conflict(id) do update set change_seq = excluded.change_seq, row_json = excluded.row_json;`,
              `delete from task_copy_comments where task_id = ${id}; delete from task_copy_subscriptions where task_id = ${id};`,
              ...task.comments.map((comment) => `insert or replace into task_copy_comments(id, task_id, row_json) values (${quote(String(comment.id))}, ${id}, ${json(comment)});`),
              ...task.subscriptions.map((sub) => `insert or replace into task_copy_subscriptions(task_id, conversation_id, participant_id, row_json)
                values (${id}, ${quote(String(sub.conversation_id))}, ${quote(String(sub.participant_id))}, ${json(sub)});`)
            ];
          }),
          ...result.value.boards.map((board) => `insert or replace into task_copy_boards(project, row_json) values (${quote(String(board.project))}, ${json(board)});`),
          ...result.value.deleted.map((id) => `delete from task_copy where id = ${quote(id)}; delete from task_copy_comments where task_id = ${quote(id)};
            delete from task_copy_subscriptions where task_id = ${quote(id)}; insert or ignore into task_copy_deleted(id) values (${quote(id)});`)
        ];
        if (statements.length) {
          await this.database().runSql(`begin immediate; ${statements.join("\n")} commit;`);
          changed += result.value.tasks.length + result.value.boards.length + result.value.deleted.length;
        }
        place = result.value.next ?? result.value.head;
        await state.setClientState(CURSOR_KEY(hubId), String(place));
        if (result.value.next === undefined) break;
      }
      if (changed) this.log("tasks.copy.synced", { changed });
      return "ok";
    });
  }

  /** Puts the copy on a server this computer links to for the first time:
   *  the boards, then every task, then what is under them. */
  moveTo(link: CopyLink, hubId: string): Promise<CopyOutcome> {
    return this.serialize(async () => {
      await this.init();
      if (await this.state().clientState(MOVED_KEY(hubId))) return "ok";
      // A task she deleted where the computer was before goes here too (it
      // comes back to a server that still has it).
      let deleted = 0;
      for (const { id } of await this.database().queryJson<{ id: string }>("select id from task_copy_deleted order by id;")) {
        const result = await link.tasks<{ deleted: boolean }>({ action: "delete", taskId: id });
        if (!result.ok && result.error.code === "invalid_request") continue;
        if (!result.ok) return this.failed("move", result);
        if (result.value.deleted) deleted += 1;
      }
      const imported: TaskImportValue = { tasks: 0, comments: 0, subscriptions: 0, boards: 0 };
      const parts: Array<{ part: ImportPart; table: string; key: string }> = [
        { part: "boards", table: "task_copy_boards", key: "project" },
        { part: "tasks", table: "task_copy", key: "id" },
        { part: "comments", table: "task_copy_comments", key: "id" },
        { part: "subscriptions", table: "task_copy_subscriptions", key: "task_id || ' ' || conversation_id || ' ' || participant_id" }
      ];
      for (const { part, table, key } of parts) {
        // The first page from the start: a board's key may be "" (chats without a project).
        let after: string | undefined;
        for (;;) {
          const rows = await this.database().queryJson<{ place: string; rowJson: string }>(`select ${key} as place, ${jsonColumn("row_json", "rowJson")} from ${table}
            where ${after === undefined ? "1" : `${key} > ${quote(after)}`} order by ${key} limit ${READ_PAGE};`);
          if (!rows.length) break;
          after = rows[rows.length - 1].place;
          for (const batch of batches(rows.flatMap((row) => parseRow(row.rowJson)), this.log)) {
            const result = await link.tasks<TaskImportValue>({ action: "import", [part]: batch } as HubTasksRequest);
            // What the server refuses for good (past what it keeps, a row it
            // cannot take) never holds the rest up, nor is it sent again.
            // A server older than the app is asked again once it updates.
            if (!result.ok && /^Unknown task action/.test(result.error.message)) return this.later(result);
            if (!result.ok && result.error.code === "invalid_request") {
              this.log("tasks.copy.move-refused", { part, rows: batch.length, message: result.error.message.slice(0, 200) });
              continue;
            }
            if (!result.ok) return this.failed("move", result);
            for (const counted of Object.keys(imported) as Array<keyof TaskImportValue>) imported[counted] += Number(result.value[counted] ?? 0);
          }
        }
      }
      await this.state().setClientState(MOVED_KEY(hubId), new Date().toISOString());
      this.log("tasks.copy.moved", { ...imported, deleted });
      return "ok";
    });
  }

  /** The copy goes to this server again if the computer comes back to it
   *  (with the tasks made elsewhere meanwhile). */
  leave(_link: CopyLink, hubId: string): Promise<void> {
    return this.serialize(() => this.state().setClientState(MOVED_KEY(hubId), ""));
  }

  /** How many tasks the copy holds (for tests and the debug log). */
  async size(): Promise<number> {
    await this.init();
    const rows = await this.database().queryJson<{ total: number }>("select count(*) as total from task_copy;");
    return Number(rows[0]?.total ?? 0);
  }

  private later(result: Extract<TaskResult<unknown>, { ok: false }>): CopyOutcome {
    this.log("tasks.copy.move-later", { message: result.error.message.slice(0, 200) });
    return "later";
  }

  private failed(step: string, result: Extract<TaskResult<unknown>, { ok: false }>): CopyOutcome {
    this.log(`tasks.copy.${step}-failed`, { code: result.error.code, message: result.error.message.slice(0, 200) });
    return result.error.code === "access_denied" ? "denied" : "failed";
  }
}

function parseRow(text: string): TaskCopyRow[] {
  try {
    const parsed = JSON.parse(text) as TaskCopyRow;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? [parsed] : [];
  } catch {
    return [];
  }
}

/** Rows in pages small enough for one request to the server. */
function batches(rows: TaskCopyRow[], log: (event: string, payload: Record<string, unknown>) => void): TaskCopyRow[][] {
  const out: TaskCopyRow[][] = [];
  let current: TaskCopyRow[] = [];
  let bytes = 0;
  for (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row));
    // One the server's request limit cannot take at all is left out.
    if (size > ROW_MAX_BYTES) {
      log("tasks.copy.row-too-big", { bytes: size });
      continue;
    }
    if (current.length && (bytes + size > SERVER_COPY_PAGE_BYTES || current.length >= IMPORT_ROWS)) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(row);
    bytes += size;
  }
  if (current.length) out.push(current);
  return out;
}

function json(value: unknown): string {
  return quote(JSON.stringify(value));
}

function quote(value: string): string {
  if (value.includes("\u0000")) throw new Error("A value with a NUL character cannot be stored.");
  return `'${value.replace(/'/g, "''")}'`;
}
