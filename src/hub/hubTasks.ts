import { createHash, randomUUID } from "node:crypto";
import type { StorageService } from "../main/services/storage";
import type { HubDevice } from "../shared/hubProtocol";
import type { ChatMessage, ChatParticipant, Conversation } from "../shared/types";
import {
  TASKS_MAX, TASK_CHANGES_PAGE, TASK_DONE_SHOWN, TASK_LINKS_MAX, TASK_LIST_MAX, TASK_NOTES_MAX_CHARS, TASK_SYNC_MAX, TASK_TITLE_MAX_CHARS,
  TASK_APP_ACTOR, appMoveColumn, backlogColumn, boardColumn, boardEntry, defaultTaskBoard, defaultTaskPriority, taskTypeRefusal, workColumn,
  type HubTasksRequest, type TaskBoard, type TaskChangesValue, type TaskError, type TaskHeadValue, type TaskHistoryEntry,
  type TaskLink, type TaskListValue, type TaskProjectsValue, type TaskRecord, type TaskResult, type TaskSummary
} from "../shared/tasks";
import { homeDeviceId } from "./hubOps";
import type { HubOpApplied } from "./hubOps/types";
import { TaskComments, type TaskCommentActor, type TaskNoticeWriter } from "./hubTaskComments";
import { quote } from "./memoryRows";
import { checklistApplied } from "./taskChecklist";
import { pauseSql, tellPaused, type PauseTold } from "./taskFocus";
import { listChatsSql, listFilters, listHandlesSql } from "./taskListFilters";
import { blockedReason, memberReason } from "./taskReasons";
import { blockedForWait, reassignedOffWait, waitMoves } from "./taskWaits";
import { memberAdded, memberIds, memberMatch, normalizeHandle, partMoved, partTurnEndSql, removedMembersSql, syncedMembers } from "./taskMembers";
import { assigneesPlan, partsWithoutAssignee, planWritten, syncedPlan } from "./taskPlans";
import { taskTurnEnds, type TaskTurnEnd } from "./taskTurnEnds";
import {
  addTaskColumns, TASK_BUMP_SQL, TASK_FROM, TASK_FULL_COLUMNS, TASK_SCHEMA_SQL, TASK_SEQ_SQL, TASK_SUMMARY_COLUMNS,
  changedBoard, checkedFieldValues, checkedLinks, checkedLive, isError, membersJson, oneLine, parseBoard, recordOfTask, rowFields,
  rowHistory, rowLinks, rowLive, rowMembers, summaryOfTask, taskSearchText, typeMoves, withHistory, type TaskRow
} from "./taskRows";

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const TASK_ID = /^[A-Za-z0-9-]{8,64}$/;
const CHAT_ID = /^[A-Za-z0-9-]{8,64}$/;
const PROJECT_MAX_CHARS = 1_000;

/** Who a request is for: the User (her computer) or a member in a chat. */
type Actor = TaskCommentActor;

type Change = Extract<HubTasksRequest, { action: "update" }>;
type Create = Extract<HubTasksRequest, { action: "create" }>;
type BoardUpdate = Extract<HubTasksRequest, { action: "board-update" }>;

/**
 * Tasks and their boards on the User's server (shared/tasks.ts). As with
 * members' memory, the server decides from its own copy of a chat who may do
 * what: a member must be in that chat and run on the device that asks, and
 * sees only its chat's project. The owner device (her computer) sees every
 * board. Changes are made one at a time, so a version check and its write
 * never interleave with another change.
 */
export class HubTasks {
  private ready?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  /** Comments under tasks and the members that follow them. */
  private readonly comments: TaskComments;
  private readonly io = { query: <T>(sql: string) => this.query<T>(sql), run: (sql: string) => this.run(sql) };

  constructor(
    private readonly storage: StorageService,
    private readonly log: (event: string, payload: Record<string, unknown>) => void = () => undefined,
    private readonly now: () => Date = () => new Date()
  ) {
    this.comments = new TaskComments({
      query: (sql) => this.query(sql),
      run: (sql) => this.run(sql),
      row: (taskId) => this.row(taskId),
      board: (project) => this.board(project),
      now: () => this.now(),
      log: (event, payload) => this.log(event, payload),
      requestKey
    });
  }

  /** Where the notices of comments and moves are written: the server's
   *  chats (HubOps.writeServerNotice). */
  useNotices(notices: TaskNoticeWriter): void {
    this.comments.useNotices(notices);
  }

  private init(): Promise<void> {
    this.ready ??= (async () => {
      await this.run(TASK_SCHEMA_SQL);
      await addTaskColumns(this.io);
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

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** One request from a device on the roster. */
  async handle(device: HubDevice, raw: unknown): Promise<TaskResult<unknown>> {
    await this.init();
    const request = raw as HubTasksRequest | undefined;
    if (!request || typeof request !== "object" || typeof (request as { action?: unknown }).action !== "string") return invalid("The task request has no action.");
    if (device.role === "phone") return denied("The phone does not read or change tasks yet.");
    const ref = request as { conversationId?: unknown; participantId?: unknown };
    const forMember = ref.conversationId !== undefined || ref.participantId !== undefined;
    switch (request.action) {
      case "projects":
      case "project-members":
      case "open-assigned":
      case "head":
      case "changes":
      case "sync":
      case "delete":
        if (device.role !== "owner" || forMember) return denied("Only the computer that set up this server does this.");
        if (request.action === "projects") return this.projects();
        if (request.action === "project-members") {
          const project = projectOf({ kind: "owner", deviceId: device.deviceId, by: "User" }, request.project);
          return typeof project === "string" ? { ok: true, value: { members: await this.comments.projectMembers(project) } } : { ok: false, error: project };
        }
        if (request.action === "head") return this.head();
        if (request.action === "open-assigned") return this.openAssigned();
        if (request.action === "changes") return this.changes(request.after);
        if (request.action === "sync") return this.serialize(() => this.sync(request.entries));
        return this.serialize(() => this.deleteTask(request.taskId, device));
      case "list":
      case "read":
      case "create":
      case "update":
      case "board":
      case "board-update":
      case "comment":
      case "comments":
      case "plan":
      case "subscribe": {
        const actor = forMember ? await this.member(device, ref) : device.role === "owner" ? { kind: "owner" as const, deviceId: device.deviceId, by: "User" as const } : undefined;
        if (!actor) return denied("A task request names the chat and the member it is for.");
        if ("code" in actor) return { ok: false, error: actor };
        if (request.action === "list") return this.list(actor, request);
        if (request.action === "read") return this.read(actor, request.taskId);
        if (request.action === "board") {
          const project = projectOf(actor, request.project);
          if (typeof project !== "string") return { ok: false, error: project };
          const board = await this.board(project);
          return { ok: true, value: request.typeUse === true ? { ...board, typeUse: Object.fromEntries(await this.typeUse(project)) } : board };
        }
        if (request.action === "comments") {
          const found = await this.visibleRow(actor, request.taskId);
          return "code" in found ? { ok: false, error: found } : this.comments.comments(found, request);
        }
        if (request.action === "comment" || request.action === "subscribe" || request.action === "plan") {
          return this.serialize(async () => {
            const found = await this.visibleRow(actor, request.taskId);
            if ("code" in found) return { ok: false, error: found };
            if (request.action === "plan") return planWritten(this.io, actor, found, request, { board: await this.board(found.project), now: this.now().toISOString(), log: this.log });
            return request.action === "comment" ? this.comments.comment(actor, found, request) : this.comments.subscribe(actor, found, request);
          });
        }
        if (request.action === "create") return this.serialize(() => this.create(actor, request));
        if (request.action === "update") return this.serialize(() => this.update(actor, request));
        return this.serialize(() => this.updateBoard(actor, request));
      }
      default:
        return invalid(`Unknown task action: ${String((request as { action?: unknown }).action).slice(0, 40)}.`);
    }
  }

  private async member(device: HubDevice, ref: { conversationId?: unknown; participantId?: unknown }): Promise<Actor | TaskError> {
    if (typeof ref.conversationId !== "string" || typeof ref.participantId !== "string" || !ref.conversationId || !ref.participantId) {
      return { code: "invalid_request", message: "A task request names the chat and the member it is for." };
    }
    // The chat's members and project only: a chat's body can be megabytes.
    const chat = await this.storage.conversationAccess(ref.conversationId);
    if (!chat || chat.kind !== "chat") return { code: "access_denied", message: "The server has no such chat (yet)." };
    const participants = chat.participants as ChatParticipant[];
    const participant = participants.find((item) => item?.id === ref.participantId);
    if (!participant) return { code: "access_denied", message: "This member is not in the chat." };
    const devices = await this.storage.hub().devices();
    if (homeDeviceId({ metadata: { participants } } as unknown as Conversation, participant.id, devices) !== device.deviceId) {
      return { code: "access_denied", message: `@${participant.handle} runs on another device; only that device reads and changes tasks for it.` };
    }
    const handle = normalizeHandle(participant.handle);
    return {
      kind: "member", deviceId: device.deviceId, by: `@${handle}`, conversationId: ref.conversationId, participantId: participant.id, handle,
      project: typeof chat.repoPath === "string" ? chat.repoPath.trim() : ""
    };
  }

  /** A project's board: its own once changed, the defaults until then. */
  private async board(project: string): Promise<TaskBoard> {
    const rows = await this.query<{ boardJson: string; version: number; updatedAt: string | null; updatedBy: string | null }>(`select board_json as boardJson, version,
      updated_at as updatedAt, updated_by as updatedBy from hub_task_boards where project = ${quote(project)};`);
    const fallback = defaultTaskBoard(project);
    return rows[0] ? parseBoard(project, rows[0].boardJson, rows[0].version, rows[0].updatedAt, rows[0].updatedBy, fallback) : fallback;
  }

  /** How many of the project's tasks have each type (of these only, if named). */
  private async typeUse(project: string, types?: readonly string[]): Promise<Map<string, number>> {
    const only = types ? ` and type in (${types.map(quote).join(", ")})` : " and type is not null";
    const rows = await this.query<{ type: string; total: number }>(`select type, count(*) as total from hub_tasks
      where project = ${quote(project)}${only} group by type;`);
    return new Map(rows.map((row) => [row.type, Number(row.total)]));
  }

  private async boards(projects: Iterable<string>): Promise<Map<string, TaskBoard>> {
    const wanted = [...new Set(projects)];
    const boards = new Map(wanted.map((project) => [project, defaultTaskBoard(project)]));
    if (!wanted.length) return boards;
    const rows = await this.query<{ project: string; boardJson: string; version: number; updatedAt: string | null; updatedBy: string | null }>(`select project,
      board_json as boardJson, version, updated_at as updatedAt, updated_by as updatedBy from hub_task_boards where project in (${wanted.map(quote).join(", ")});`);
    for (const row of rows) boards.set(row.project, parseBoard(row.project, row.boardJson, row.version, row.updatedAt, row.updatedBy, defaultTaskBoard(row.project)));
    return boards;
  }

  private async row(taskId: string): Promise<TaskRow | undefined> {
    return (await this.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM} where t.id = ${quote(taskId)};`))[0];
  }

  /** A task the actor may see: any for the owner, its chat's project's for a member. */
  private async visibleRow(actor: Actor, taskId: unknown): Promise<TaskRow | TaskError> {
    if (typeof taskId !== "string" || !TASK_ID.test(taskId)) return { code: "invalid_request", message: "Name the task by its id." };
    const row = await this.row(taskId);
    if (!row || (actor.kind === "member" && row.project !== actor.project)) {
      return { code: "not_found", message: "There is no such task, or it is not on this chat's project board." };
    }
    return row;
  }

  private async read(actor: Actor, taskId: unknown): Promise<TaskResult<TaskRecord>> {
    const row = await this.visibleRow(actor, taskId);
    if ("code" in row) return { ok: false, error: row };
    return { ok: true, value: await this.comments.withComments(recordOfTask(row, await this.board(row.project))) };
  }

  private async list(actor: Actor, request: Extract<HubTasksRequest, { action: "list" }>): Promise<TaskResult<TaskListValue>> {
    const project = projectOf(actor, request.project);
    if (typeof project !== "string") return { ok: false, error: project };
    const board = await this.board(project);
    const filters = listFilters(project, request, board);
    if ("error" in filters) return invalid(filters.error);
    const { where } = filters;
    const doneIds = board.columns.filter((column) => column.kind === "done").map((column) => column.id);
    const doneLimit = clamp(request.doneLimit, 0, TASK_LIST_MAX, TASK_DONE_SHOWN);
    const notDone = doneIds.length ? ` and t.column_id not in (${doneIds.map(quote).join(", ")})` : "";
    const rows = await this.query<TaskRow>(`select ${TASK_SUMMARY_COLUMNS} from ${TASK_FROM} where ${where}${notDone}
      order by t.updated_at desc limit ${TASK_LIST_MAX};`);
    const doneTotals: Record<string, number> = {};
    for (const columnId of doneIds) {
      const inColumn = `${where} and t.column_id = ${quote(columnId)}`;
      const total = await this.query<{ total: number }>(`select count(*) as total from ${TASK_FROM} where ${inColumn};`);
      doneTotals[columnId] = Number(total[0]?.total ?? 0);
      if (doneLimit > 0 && doneTotals[columnId] > 0) {
        rows.push(...await this.query<TaskRow>(`select ${TASK_SUMMARY_COLUMNS} from ${TASK_FROM} where ${inColumn} order by t.column_at desc limit ${doneLimit};`));
      }
    }
    const value: TaskListValue = { board, tasks: rows.map((row) => summaryOfTask(row, board)), doneTotals };
    if (request.filterChoices === true) {
      value.assignees = (await this.query<{ handle: string }>(listHandlesSql(filters.chatWhere))).map((row) => row.handle);
      value.chats = (await this.query<{ id: string; title: string | null }>(listChatsSql(project))).map((row) => ({ id: row.id, ...(row.title ? { title: row.title } : {}) }));
    }
    return { ok: true, value };
  }

  private async create(actor: Actor, request: Create): Promise<TaskResult<TaskRecord>> {
    if (typeof request.requestId !== "string" || !REQUEST_ID.test(request.requestId)) return invalid("A change carries a requestId of letters, digits and .:_- only.");
    const key = requestKey(actor, request.requestId);
    const hash = requestHash(request);
    // A retry of the same create: the task it made. The same requestId used
    // for something else is refused, never answered with a task.
    const again = await this.query<TaskRow>(`select ${TASK_FULL_COLUMNS}, t.create_request_hash as createRequestHash from ${TASK_FROM}
      where t.create_request_key = ${quote(key)};`);
    if (again[0]) {
      if (again[0].createRequestHash !== hash) return invalid("This requestId was already used for another task; send a new one or none.");
      const board = await this.board(again[0].project);
      // The tasks it paused whose telling a server stop cut short are told now.
      await tellPaused(this.io, again[0].id, actor, `${key}:${hash}`, this.toldMoved);
      return { ok: true, value: recordOfTask(again[0], board) };
    }
    if (typeof request.title !== "string" || !request.title.trim()) return invalid("A new task has a title.");
    if (request.id !== undefined) {
      if (typeof request.id !== "string" || !TASK_ID.test(request.id)) return invalid("A new task's id is letters, digits and - only.");
      if ((await this.query<{ id: string }>(`select id from hub_tasks where id = ${quote(request.id)} union select id from hub_task_deleted where id = ${quote(request.id)};`)).length) {
        return invalid("A task with this id exists already.");
      }
    }
    // The project and chat: a member's are its own chat's; the owner names a chat or a project.
    let project: string;
    let chat: string | undefined;
    if (actor.kind === "member") {
      project = actor.project;
      chat = actor.conversationId;
    } else if (typeof request.chat === "string" && request.chat) {
      const access = await this.storage.conversationAccess(request.chat);
      if (!access || access.kind !== "chat") return { ok: false, error: { code: "not_found", message: "The server has no such chat." } };
      project = typeof access.repoPath === "string" ? access.repoPath.trim() : "";
      chat = request.chat;
    } else {
      const named = projectOf(actor, request.project);
      if (typeof named !== "string") return { ok: false, error: named };
      project = named;
    }
    const total = await this.query<{ total: number }>("select count(*) as total from hub_tasks;");
    if (Number(total[0]?.total ?? 0) >= TASKS_MAX) return invalid(`Your server already keeps ${TASKS_MAX} tasks.`);
    const board = await this.board(project);
    const at = this.now().toISOString();
    const empty: TaskRow = {
      id: request.id ?? randomUUID(), project, title: "", type: null, priority: null, columnId: backlogColumn(board).id, columnAt: at, columnSeq: 0, movedBy: actor.by,
      fieldsJson: "{}", conversationId: chat ?? null, assigneeId: null, assigneeHandle: null, linksJson: "[]", planJson: null, liveJson: null,
      version: 0, createdAt: at, updatedAt: at, createdBy: actor.by, updatedBy: actor.by, historyJson: "[]", notes: "", checklistJson: null
    };
    // Every task has a type of its board, named by whoever makes it; its
    // priority is Major unless named (the User, 2026-12-02).
    const typeRefused = taskTypeRefusal(board, request.type, true);
    if (typeRefused) return invalid(typeRefused);
    const priority = request.priority === undefined ? defaultTaskPriority(board) : undefined;
    const applied = await this.applied(empty, priority ? { ...request, priority: priority.id } : request, board, actor, at);
    if ("code" in applied) return { ok: false, error: applied };
    const { row, history } = applied;
    const created: TaskHistoryEntry = { at, by: actor.by, text: `Created in ${board.columns.find((column) => column.id === row.columnId)?.name ?? "the board"}${row.columnNote ? `: ${row.columnNote}` : ""}` };
    const entries = withHistory([], [created, ...history.filter((entry) => !entry.text.startsWith("Moved to "))]);
    const pause = await pauseSql(this.io, undefined, row, board, at, `${key}:${hash}`);
    await this.run(`begin immediate; ${TASK_BUMP_SQL} insert into hub_tasks(id, project, title, type, priority, column_id, column_at, column_seq, moved_by, fields_json,
      conversation_id, assignee_id, assignee_handle, links_json, version, created_at, updated_at, created_by, updated_by, change_seq,
      create_request_key, create_request_hash, last_request, history_json, notes, search_text, column_note, column_note_at, members_json, checklist_json) values (
      ${quote(row.id)}, ${quote(project)}, ${quote(row.title)}, ${nullable(row.type)}, ${nullable(row.priority)}, ${quote(row.columnId)}, ${quote(at)},
      ${TASK_SEQ_SQL}, ${quote(actor.by)}, ${quote(row.fieldsJson)}, ${nullable(row.conversationId)}, ${nullable(row.assigneeId)}, ${nullable(row.assigneeHandle)},
      ${quote(row.linksJson)}, 1, ${quote(at)}, ${quote(at)}, ${quote(actor.by)}, ${quote(actor.by)}, ${TASK_SEQ_SQL},
      ${quote(key)}, ${quote(hash)}, ${quote(`${key}:${hash}`)}, ${quote(JSON.stringify(entries))}, ${quote(row.notes ?? "")},
      ${quote(taskSearchText(row.title, row.notes ?? ""))}, ${nullable(row.columnNote ?? null)}, ${row.columnNote ? quote(at) : "null"}, ${nullable(row.membersJson)}, ${nullable(row.checklistJson)});
      ${pause.sql} commit;`);
    this.log("hub.tasks.created", { taskId: row.id, deviceId: actor.deviceId, by: actor.kind, paused: pause.count });
    await tellPaused(this.io, row.id, actor, `${key}:${hash}`, this.toldMoved);
    return this.read(actor, row.id);
  }

  /** A task as the task view shows it: with its followers and newest
   *  comments, so an answer that replaces the shown record keeps them. */
  private async full(row: Parameters<typeof recordOfTask>[0], board: TaskBoard): Promise<TaskRecord> {
    return this.comments.withComments(recordOfTask(row, board));
  }

  private async update(actor: Actor, request: Change): Promise<TaskResult<TaskRecord>> {
    if (typeof request.requestId !== "string" || !REQUEST_ID.test(request.requestId)) return invalid("A change carries a requestId of letters, digits and .:_- only.");
    const found = await this.visibleRow(actor, request.taskId);
    if ("code" in found) return { ok: false, error: found };
    const key = requestKey(actor, request.requestId);
    const done = `${key}:${requestHash(request)}`;
    const board = await this.board(found.project);
    // The same change sent again (its answer was lost): it is done already. Its moves (and the pauses
    // it made) whose telling a server stop cut short are told now; a follower told already is not told twice.
    if (found.lastRequest === done) {
      const untold = await this.query<{ n: number }>(`select count(*) as n from hub_task_move_tells where task_id = ${quote(found.id)}
        and version = ${Number(found.version)} and request = ${quote(done)} and told = 0;`);
      if (Number(untold[0]?.n ?? 0) > 0) await this.tellMove(found, actor);
      await tellPaused(this.io, found.id, actor, done, this.toldMoved);
      return { ok: true, value: await this.full(found, board) };
    }
    if (found.lastRequest?.startsWith(`${key}:`)) return invalid("This requestId was already used for another change; send a new one or none.");
    if (request.baseVersion !== undefined && !Number.isSafeInteger(request.baseVersion)) return invalid("baseVersion is the version the change is based on.");
    const rewrites = request.title !== undefined || request.notes !== undefined || request.links !== undefined;
    if (rewrites && request.baseVersion === undefined) {
      return invalid("A change of the title, the notes or all links names the version it is based on (baseVersion): read the task first.");
    }
    if (request.baseVersion !== undefined && request.baseVersion !== Number(found.version)) {
      return { ok: false, error: { code: "conflict", message: `The task changed since version ${request.baseVersion}; it is at version ${found.version} now. Read it again and redo the change on top of it.`, current: await this.full(found, board) } };
    }
    const at = this.now().toISOString();
    const moved = await this.movedToChat(actor, found, request.chat, board);
    if ("code" in moved) return { ok: false, error: moved };
    const applied = await this.applied(moved.row, request, board, actor, at);
    if ("code" in applied) return { ok: false, error: applied };
    const { row, history } = applied;
    if (moved.note) history.unshift({ at, by: actor.by, text: moved.note });
    if (typeof request.historyNote === "string" && request.historyNote.trim()) history.push({ at, by: actor.by, text: oneLine(request.historyNote, 300) });
    if (!history.length) return { ok: true, value: await this.full(found, board) };
    const columnMoved = row.columnId !== found.columnId;
    // A move clears the app's note, puts a member's reason in its place (taskReasons), clears "Background stopped". A reason given on
    // a task the app put in Blocked makes the block the giver's (memberReason); over its hold for an answer, told as a move there.
    const noteChanged = (row.columnNote ?? null) !== (found.columnNote ?? null);
    const owned = !columnMoved && noteChanged && Boolean(row.columnNote) && found.movedBy === TASK_APP_ACTOR, claimed = owned && blockedForWait(found);
    const noteSql = `, column_note = ${nullable(row.columnNote ?? null)}, column_note_at = ${row.columnNote ? quote(at) : "null"}`;
    const moveSql = columnMoved ? `, column_at = ${quote(at)}, column_seq = ${TASK_SEQ_SQL}, moved_by = ${quote(actor.by)}${noteSql},
      live_json = case when json_extract(live_json, '$.state') = 'background-stopped' then null else live_json end`
      : owned ? `${claimed ? `, column_seq = ${TASK_SEQ_SQL}` : ""}, moved_by = ${quote(actor.by)}${noteSql}` : noteChanged ? noteSql : "";
    const pause = await pauseSql(this.io, found, row, board, at, done);
    await this.run(`begin immediate; ${TASK_BUMP_SQL} update hub_tasks set title = ${quote(row.title)}, type = ${nullable(row.type)}, priority = ${nullable(row.priority)},
      conversation_id = ${nullable(row.conversationId)}, column_id = ${quote(row.columnId)}${moveSql},
      fields_json = ${quote(row.fieldsJson)}, assignee_id = ${nullable(row.assigneeId)}, assignee_handle = ${nullable(row.assigneeHandle)},
      members_json = ${nullable(row.membersJson)},${row.planJson === found.planJson ? "" : ` plan_json = ${nullable(row.planJson ?? null)},`}${row.checklistJson === found.checklistJson ? "" : ` checklist_json = ${nullable(row.checklistJson)},`}
      links_json = ${quote(row.linksJson)}, notes = ${quote(row.notes ?? "")}, search_text = ${quote(taskSearchText(row.title, row.notes ?? ""))},
      history_json = ${quote(JSON.stringify(withHistory(rowHistory(found), history)))}, version = version + 1, updated_at = ${quote(at)},
      updated_by = ${quote(actor.by)}, last_request = ${quote(done)}, change_seq = ${TASK_SEQ_SQL}
      where id = ${quote(found.id)} and version = ${Number(found.version)};
      ${columnMoved || claimed ? `insert or replace into hub_task_move_tells(task_id, version, request, told) select id, version, last_request, 0 from hub_tasks
        where id = ${quote(found.id)} and last_request = ${quote(done)};` : ""} ${pause.sql} commit;`);
    const after = await this.row(found.id);
    if (!after) return { ok: false, error: { code: "not_found", message: "The task was deleted meanwhile." } };
    if (after.lastRequest !== done) {
      return { ok: false, error: { code: "conflict", message: `The task changed meanwhile; it is at version ${after.version} now. Read it again and redo the change on top of it.`, current: await this.full(after, board) } };
    }
    this.log("hub.tasks.updated", { taskId: found.id, version: after.version, moved: columnMoved, paused: pause.count, deviceId: actor.deviceId, by: actor.kind });
    await tellPaused(this.io, found.id, actor, done, this.toldMoved);
    // Its followers hear of a move; a notice that cannot be written never undoes it.
    if (columnMoved || claimed) await this.tellMove(after, actor);
    return { ok: true, value: await this.full(after, board) };
  }

  /** The followers of a column the app moved a task to hear of it (but the
   *  member whose own move made it: taskFocus). */
  private readonly toldMoved: PauseTold = (task, causedBy) => this.tellMove(task, { kind: "app", causedBy });

  /** A task's followers hear of its move to a column they follow; a notice
   *  that cannot be written never undoes the move. */
  private async tellMove(task: TaskRow, actor: Parameters<TaskComments["moved"]>[1]): Promise<void> {
    try {
      await this.comments.moved(task, actor);
    } catch (error) {
      // Left untold: the same change sent again finishes it.
      this.log("hub.tasks.move-tell-error", { taskId: task.id, message: error instanceof Error ? error.message : String(error) });
      return;
    }
    await this.run(`update hub_task_move_tells set told = 1 where task_id = ${quote(task.id)} and version = ${Number(task.version)};`);
  }

  /** Takes every chat change the server applies (HubOps): one of a chat's
   *  members or of its archive moves its tasks nobody can work on any more
   *  (chatChanged). */
  followChats(ops: { onApplied: (listener: (applied: HubOpApplied) => void) => void }): void {
    ops.onApplied(({ entry, conversation, before, previous }) => {
      const effect = entry.effect as { kind: string; metadata?: Record<string, unknown>; message?: ChatMessage };
      // A member's turn (a request's, or one of its own) was stopped or
      // failed: it cannot move its task, so the server does (turnsEnded).
      if (effect.kind === "message.update" && conversation && effect.message) {
        // An archived chat's tasks go back to the backlog (chatChanged).
        if (conversation.metadata?.archived === true) return;
        const ends = taskTurnEnds(previous, effect.message, conversation.messages);
        if (ends.length) {
          void this.serialize(() => this.turnsEnded(conversation.id, ends))
            .catch((error) => this.log("hub.tasks.turn-ended-error", { message: error instanceof Error ? error.message : String(error) }));
        }
        return;
      }
      if (effect.kind !== "conversation.update" || !conversation || !effect.metadata) return;
      // Only what this change did: an archive, or members that were in the
      // server's copy of the chat and are not now. A member the main session
      // has just added may have its task here before the chat's copy names
      // it (the task's assignee is taken on the main session's word): a
      // change that does not list it yet has not removed it.
      const archived = effect.metadata.archived === true && before?.metadata.archived !== true;
      const now = memberIds(conversation.metadata);
      const removed = effect.metadata.participants === undefined || !before ? [] : [...memberIds(before.metadata)].filter((id) => !now.has(id));
      if (!archived && !removed.length) return;
      void this.serialize(() => this.chatChanged(conversation.id, { archived, removed }))
        .catch((error) => this.log("hub.tasks.chat-changed-error", { message: error instanceof Error ? error.message : String(error) }));
    });
  }

  /** A chat's members or its archive changed (the User, 2026-12-02): its
   *  tasks in their board's work column (the first open one) whose assignee
   *  was removed from the chat, or all of them once the chat is archived, go
   *  back to the backlog, unassigned, with a line in their history; Start or
   *  a new assignee takes them on from there. Tasks in other columns stay
   *  where they are; an unarchive moves nothing back. Done here, as the
   *  server takes the chat's change, for members here and on machines alike. */
  async chatChanged(conversationId: string, change: { archived: boolean; removed: readonly string[] }): Promise<number> {
    await this.init();
    // Members removed from it do their parts no more (removedMembersSql); first, as the moves below check versions.
    for (const found of change.removed.length ? await this.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM}
      where t.conversation_id = ${quote(conversationId)} and t.members_json is not null;`) : []) {
      const sql = removedMembersSql(found, change.removed, this.now().toISOString());
      if (sql) await this.run(sql);
    }
    const rows = await this.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM}
      where t.conversation_id = ${quote(conversationId)} and t.assignee_id is not null;`);
    let moved = 0;
    for (const found of rows) {
      if (!change.archived && !change.removed.includes(found.assigneeId ?? "")) continue;
      const board = await this.board(found.project);
      const work = workColumn(board);
      if (!work || (found.columnId !== work.id && !blockedForWait(found))) continue;
      // A board with no Backlog column: it stays, unassigned, its card says why.
      const backlog = appMoveColumn(board, "backlog");
      const target = backlog ?? work;
      const at = this.now().toISOString();
      const why = change.archived ? "Chat archived" : `Assignee @${found.assigneeHandle ?? "?"} removed from the chat`;
      const parts = rowMembers(found).map((member) => `@${member.handle}`);
      const text = `${backlog ? `${why}: back in ${backlog.name}${change.archived ? ", unassigned" : ""}` : `${why}: unassigned, stays in ${work.name} (the board has no Backlog column)`}${parts.length ? `; the parts of ${parts.join(", ")} end` : ""}`;
      const history = withHistory(rowHistory(found), [{ at, by: TASK_APP_ACTOR, text }]);
      await this.run(`${TASK_BUMP_SQL} update hub_tasks set column_id = ${quote(target.id)}, column_at = ${quote(at)}, column_seq = ${TASK_SEQ_SQL},
        moved_by = ${quote(TASK_APP_ACTOR)}, column_note = ${backlog ? "null" : quote(why)}, column_note_at = ${backlog ? "null" : quote(at)}, assignee_id = null, assignee_handle = null, live_json = null,
        members_json = null, plan_json = null,
        history_json = ${quote(JSON.stringify(history))}, version = version + 1, updated_at = ${quote(at)}, updated_by = ${quote(TASK_APP_ACTOR)},
        change_seq = ${TASK_SEQ_SQL} where id = ${quote(found.id)} and version = ${Number(found.version)} and column_id = ${quote(found.columnId)};`);
      const after = await this.row(found.id);
      if (!after || after.version !== Number(found.version) + 1 || after.columnId !== target.id) continue;
      moved += 1;
      this.log("hub.tasks.unassigned", { taskId: found.id, conversationId, reason: change.archived ? "archived" : "member-removed" });
    }
    // A member out of the chat follows no task from it any more (an archived
    // chat's members keep following: it may be restored, and a comment says
    // it did not reach them meanwhile).
    if (change.removed.length) await this.comments.unfollowRemoved(conversationId, change.removed);
    return moved;
  }

  /** Tasks whose assignee's turn on them was stopped or failed (the User,
   *  2026-12-02: "stopped, error, limit" are not In progress, and the
   *  assignee, which moves its own task, cannot then): the task its request
   *  was given with, or for a turn given without one every task of that
   *  assignee in that chat, still in its board's Working column, goes to the
   *  Paused column after a Stop and to the first Blocked one after a
   *  failure, a usage limit, the turn's time limit or a quit, with why on
   *  its card (columnNote) and in its history. A board with no column of
   *  that kind keeps it where it is, its card saying why. Tasks in any other
   *  column (the project's own, Other) are never moved. Done here, as the
   *  server takes the chat's change, for members on the computer and on
   *  machines alike. */
  async turnsEnded(conversationId: string, ends: readonly TaskTurnEnd[]): Promise<number> {
    await this.init();
    let moved = 0;
    for (const end of ends) {
      const rows = end.taskId ? [await this.row(end.taskId)] : await this.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM}
        where t.conversation_id = ${quote(conversationId)} and (t.assignee_id = ${quote(end.participantId)}
        or instr(coalesce(t.members_json, ''), ${quote(`"participantId":${JSON.stringify(end.participantId)}`)}) > 0);`);
      for (const found of rows) if (found && await this.turnEndedOn(found, conversationId, end)) moved += 1;
    }
    return moved;
  }

  /** One task of an ended turn: whether it moved. */
  private async turnEndedOn(found: TaskRow, conversationId: string, end: TaskTurnEnd): Promise<boolean> {
    if (found.conversationId !== conversationId) return false;
    if (found.assigneeId !== end.participantId) return this.partTurnEnded(found, end);
    const board = await this.board(found.project);
    const work = workColumn(board);
    // In Blocked while it waited for her answer, it was at work all the same (taskWaits).
    if (!work || (found.columnId !== work.id && !blockedForWait(found))) return false;
    // A split task is its members' work, not the main session's that leads it (taskFocus): its turn ends move it not.
    if (rowMembers(found).length) return false;
    const moveTo = appMoveColumn(board, end.to);
    const target = moveTo?.id ?? found.columnId;
    const at = this.now().toISOString();
    const history = withHistory(rowHistory(found), [{ at, by: TASK_APP_ACTOR, text: moveTo
      ? `${end.note}: moved to ${moveTo.name}` : `${end.note}: stays in ${board.columns.find((column) => column.id === found.columnId)?.name ?? work.name} (the board has no ${end.to === "paused" ? "Paused" : "Blocked"} column)` }]);
    const moveSql = moveTo ? `column_id = ${quote(moveTo.id)}, column_at = ${quote(at)}, column_seq = ${TASK_SEQ_SQL}, moved_by = ${quote(TASK_APP_ACTOR)},` : "";
    await this.run(`${TASK_BUMP_SQL} update hub_tasks set ${moveSql}
      column_note = ${quote(end.note)}, column_note_at = ${quote(at)}, history_json = ${quote(JSON.stringify(history))}, version = version + 1,
      updated_at = ${quote(at)}, updated_by = ${quote(TASK_APP_ACTOR)}, change_seq = ${TASK_SEQ_SQL}
      where id = ${quote(found.id)} and version = ${Number(found.version)} and column_id = ${quote(found.columnId)};`);
    const after = await this.row(found.id);
    if (!after || after.version !== Number(found.version) + 1 || after.columnId !== target) return false;
    this.log("hub.tasks.turn-ended", { taskId: found.id, conversationId, to: target, note: end.note });
    // Its followers hear of a move to a blocked column, by AccordAgents.
    if (moveTo) await this.tellMove(after, { kind: "app" });
    return Boolean(moveTo);
  }

  /** A member's turn on its part was stopped or failed (partTurnEndSql). Whether its part moved. */
  private async partTurnEnded(found: TaskRow, end: TaskTurnEnd): Promise<boolean> {
    const change = partTurnEndSql(found, end, await this.board(found.project), this.now().toISOString());
    if (!change) return false;
    await this.run(change.sql);
    const after = await this.row(found.id);
    const moved = Boolean(after && after.version === Number(found.version) + 1);
    if (moved) this.log("hub.tasks.part-turn-ended", { taskId: found.id, to: change.to, note: end.note });
    return moved;
  }

  /** The task worked in another chat of its project: the User only (Start on
   *  the board). A chat this server has not heard of yet (just made on her
   *  computer) is taken on her word. */
  private async movedToChat(actor: Actor, found: TaskRow, chat: unknown, board: TaskBoard): Promise<{ row: TaskRow; note?: string } | TaskError> {
    if (chat === undefined || chat === found.conversationId) return { row: found };
    if (actor.kind !== "owner") return { code: "access_denied", message: "Only the User moves a task to another chat." };
    if (typeof chat !== "string" || !CHAT_ID.test(chat)) return { code: "invalid_request", message: "Name the chat by its id." };
    const access = await this.storage.conversationAccess(chat);
    if (access && access.kind !== "chat") return { code: "invalid_request", message: "That is not a chat." };
    if (access && (typeof access.repoPath === "string" ? access.repoPath.trim() : "") !== found.project) {
      return { code: "invalid_request", message: "That chat is in another project than the task." };
    }
    // Its assignee and its members (their plans too) were members of the chat it leaves: an app's hold for its assignee's answer ends (taskWaits).
    const row: TaskRow = { ...found, conversationId: chat, assigneeId: null, assigneeHandle: null, membersJson: null, planJson: null };
    const offWait = reassignedOffWait(found, row, board);
    return { row, note: `${found.conversationId ? "Moved to another chat" : "Started in a chat"}${offWait ? `; ${offWait.replace(/^Moved/, "moved")}` : ""}` };
  }

  /** A task with a create's or a change's fields applied, checked, and the
   *  history lines that say what changed. */
  private async applied(current: TaskRow, change: Create | Change, board: TaskBoard, actor: Actor, at: string): Promise<{ row: TaskRow; history: TaskHistoryEntry[] } | TaskError> {
    const row: TaskRow = { ...current };
    const history: TaskHistoryEntry[] = [];
    const note = (text: string) => history.push({ at, by: actor.by, text });
    const bad = (message: string): TaskError => ({ code: "invalid_request", message });
    if (change.title !== undefined) {
      if (typeof change.title !== "string" || !change.title.trim()) return bad("A task has a title.");
      const title = oneLine(change.title, TASK_TITLE_MAX_CHARS + 1);
      if (title.length > TASK_TITLE_MAX_CHARS) return bad(`A title is at most ${TASK_TITLE_MAX_CHARS} characters.`);
      if (title !== row.title) {
        if (row.title) note(`Renamed to “${oneLine(title, 80)}”`);
        row.title = title;
      }
    }
    if (change.notes !== undefined) {
      if (typeof change.notes !== "string") return bad("Notes are text.");
      if (change.notes.length > TASK_NOTES_MAX_CHARS) return bad(`Notes are at most ${TASK_NOTES_MAX_CHARS} characters.`);
      if (change.notes.includes("\u0000")) return bad("Notes cannot hold a NUL character.");
      if (change.notes !== (row.notes ?? "")) {
        if (current.version) note("Notes changed");
        row.notes = change.notes;
      }
    }
    let members = rowMembers(row);
    // A member doing a part of the task (not its assignee) moves its part,
    // never the task: its assignee, which leads the work, owns the task's
    // column (the User, 2026-12-03).
    const ownPart = actor.kind === "member" && row.assigneeId !== actor.participantId
      ? members.find((member) => member.participantId === actor.participantId) : undefined;
    if (change.startOpen === true) {
      // Into the Working column (the User's Start); a board without one keeps it.
      const column = workColumn(board);
      if (column && column.id !== row.columnId) {
        row.columnId = column.id;
        row.columnNote = null;
        note(`Moved to ${column.name}`);
      }
    } else if (change.column !== undefined) {
      const column = typeof change.column === "string" ? boardColumn(board.columns, change.column) : undefined;
      if (!column) return bad(`The board has no column "${oneLine(String(change.column), 60)}". Columns: ${board.columns.map((entry) => entry.name).join(", ")}.`);
      // A member says why it is blocked (taskReasons).
      const why = blockedReason(change, column, actor, Boolean(current.version) && column.id === (ownPart ? ownPart.column : row.columnId));
      if ("error" in why) return bad(why.error);
      if (ownPart) {
        const moved = partMoved(row, members, ownPart, column, board, why.reason);
        members = moved.members;
        for (const text of moved.notes) note(text);
      } else if (column.id !== row.columnId || (why.reason && why.reason !== row.columnNote)) {
        note(column.id !== row.columnId ? `Moved to ${column.name}${why.reason ? `: ${why.reason}` : ""}` : `Blocked: ${why.reason}`);
        row.columnId = column.id;
        row.columnNote = why.reason ?? null;
      }
    }
    for (const what of ["type", "priority"] as const) {
      const asked = change[what];
      if (asked === undefined) continue;
      const entries = what === "type" ? board.types : board.priorities;
      const entry = asked === null || asked === "" ? null : typeof asked === "string" ? boardEntry(entries, asked) : undefined;
      if (what === "type" && entry === null && board.types.length > 0) return bad(`A task keeps a type: one of ${board.types.map((item) => item.name).join(", ")}.`);
      if (entry === undefined) return bad(`The board has no ${what} "${oneLine(String(asked), 60)}". ${what === "type" ? "Types" : "Priorities"}: ${entries.map((item) => item.name).join(", ") || "none"}.`);
      const id = entry?.id ?? null;
      if (id !== row[what]) {
        row[what] = id;
        note(entry ? `${what === "type" ? "Type" : "Priority"}: ${entry.name}` : `${what === "type" ? "Type" : "Priority"} cleared`);
      }
    }
    if (change.fields !== undefined) {
      const before = rowFields(row);
      const fields = checkedFieldValues(board, before, change.fields);
      if (isError(fields)) return bad(fields.error);
      for (const field of board.fields) {
        if (fields[field.id] !== before[field.id]) note(fields[field.id] === undefined ? `${field.name} cleared` : `${field.name}: ${String(fields[field.id])}`);
      }
      row.fieldsJson = JSON.stringify(fields);
    }
    if (change.links !== undefined || change.addLinks !== undefined) {
      let links: TaskLink[] = rowLinks(row);
      if (change.links !== undefined) {
        const replaced = checkedLinks(change.links);
        if (isError(replaced)) return bad(replaced.error);
        if (JSON.stringify(replaced) !== JSON.stringify(links) && current.version) note("Links changed");
        links = replaced;
      }
      if (change.addLinks !== undefined) {
        const added = checkedLinks(change.addLinks);
        if (isError(added)) return bad(added.error);
        for (const link of added) {
          if (links.some((existing) => existing.url === link.url)) continue;
          links.push(link);
          if (current.version) note(`Link added: ${link.label}`);
        }
      }
      if (links.length > TASK_LINKS_MAX) return bad(`A task keeps at most ${TASK_LINKS_MAX} links.`);
      row.linksJson = JSON.stringify(links);
    }
    if (change.assignee !== undefined) {
      if (change.assignee === null || change.assignee === "") {
        if (row.assigneeId) note("Unassigned");
        row.assigneeId = null;
        row.assigneeHandle = null;
      } else {
        if (!row.conversationId) return bad("A task gets an assignee once it has a chat (Start it from the board).");
        const access = await this.storage.conversationAccess(row.conversationId);
        const participants = (access?.participants ?? []) as ChatParticipant[];
        let member: Pick<ChatParticipant, "id" | "handle"> | undefined;
        if (typeof change.assignee === "object") {
          // A member the main session has just added: the server's copy of
          // the chat may not have it yet. Only the chat's main session (or
          // the User) names one so.
          const named = change.assignee as { participantId?: unknown; handle?: unknown };
          const trusted = actor.kind === "owner" || (actor.kind === "member" && actor.conversationId === row.conversationId && access?.mainSessionParticipantId === actor.participantId);
          if (!trusted) return bad("Name the assignee by its handle.");
          if (typeof named.participantId !== "string" || !named.participantId || typeof named.handle !== "string" || !named.handle.trim()) return bad("An assignee has an id and a handle.");
          member = participants.find((item) => item?.id === named.participantId) ?? { id: named.participantId, handle: named.handle };
        } else {
          const asked = String(change.assignee).trim();
          member = asked === "self" && actor.kind === "member" ? participants.find((item) => item?.id === actor.participantId)
            : participants.find((item) => item?.id === asked) ?? participants.find((item) => normalizeHandle(item?.handle ?? "") === normalizeHandle(asked));
          if (!member) return bad(`@${normalizeHandle(asked)} is not a member of the task's chat.`);
        }
        if (member.id !== row.assigneeId) note(`Assigned to @${normalizeHandle(member.handle)}`);
        row.assigneeId = member.id;
        row.assigneeHandle = normalizeHandle(member.handle);
      }
    }
    // A split task is led by its chat's main session, given to nobody else nor left unassigned (the User, 2026-12-03).
    if (members.length && row.assigneeId !== current.assigneeId && (!row.conversationId || row.assigneeId !== (await this.storage.conversationAccess(row.conversationId))?.mainSessionParticipantId)) return bad("A task split among members is led by its chat's main session: it is given to nobody else nor left unassigned.");
    const offWait = reassignedOffWait(current, row, board);
    if (offWait) note(offWait);
    row.planJson = assigneesPlan(current.assigneeId, row);
    if (change.addMember !== undefined) {
      const added = memberAdded(row, members, change.addMember, board, actor, row.conversationId ? await this.storage.conversationAccess(row.conversationId) : undefined);
      if ("code" in added) return added;
      members = added.members;
      for (const text of added.notes) note(text);
    }
    // The assignee is not one of its own members (its part's plan goes with it).
    members = partsWithoutAssignee(row, members);
    row.membersJson = membersJson(members);
    // Its checklist as changed, and no move to Done with an item open (taskChecklist).
    return checklistApplied(row, current, change, board, actor, note) ?? { row, history };
  }

  private async updateBoard(actor: Actor, request: BoardUpdate): Promise<TaskResult<TaskBoard>> {
    if (typeof request.requestId !== "string" || !REQUEST_ID.test(request.requestId)) return invalid("A change carries a requestId of letters, digits and .:_- only.");
    const project = projectOf(actor, request.project);
    if (typeof project !== "string") return { ok: false, error: project };
    const done = `${requestKey(actor, request.requestId)}:${requestHash(request)}`;
    const last = await this.query<{ lastRequest: string | null }>(`select last_request as lastRequest from hub_task_boards where project = ${quote(project)};`);
    const board = await this.board(project);
    if (last[0]?.lastRequest === done) return { ok: true, value: board };
    if (!Number.isSafeInteger(request.baseVersion)) return invalid("A board change names the version it is based on (baseVersion; 0 for a board never changed).");
    if (request.baseVersion !== board.version) {
      return { ok: false, error: { code: "conflict", message: `The board changed since version ${request.baseVersion}; it is at version ${board.version} now. Read it again and redo the change on top of it.`, current: board } };
    }
    const next = changedBoard(board, request);
    if (isError(next)) return invalid(next.error);
    // Tasks of a removed type move to the type named for them (typeMoves).
    const removedTypes = board.types.filter((type) => !next.types.some((kept) => kept.id === type.id));
    const use = removedTypes.length ? await this.typeUse(project, removedTypes.map((type) => type.id)) : new Map<string, number>();
    const moves = typeMoves(board.types, next.types, request.typeReplacements, use);
    if (isError(moves)) return invalid(moves.error);
    const at = this.now().toISOString();
    // One write per task, however many of its column, type and priority go.
    const touched = new Map<string, { history: TaskHistoryEntry[]; sets: string[]; noted: boolean }>();
    const touch = (row: { id: string; historyJson: string }) => {
      const found = touched.get(row.id) ?? { history: rowHistory(row), sets: [], noted: false };
      touched.set(row.id, found);
      return found;
    };
    // Tasks of a removed column go to the first column of the same kind (or
    // the Backlog). Not a move anyone is told of: no new column_seq, no move
    // notice (a done task stays done, only the board changed; the User,
    // 2026-12-02; a move to the Backlog tells nobody anyway).
    const kept = new Set(next.columns.map((column) => column.id));
    for (const removed of board.columns.filter((column) => !kept.has(column.id))) {
      const target = next.columns.find((column) => column.kind === removed.kind) ?? next.columns.find((column) => column.kind === "backlog") ?? next.columns[0]!;
      const rows = await this.query<{ id: string; historyJson: string }>(`select id, history_json as historyJson from hub_tasks
        where project = ${quote(project)} and column_id = ${quote(removed.id)};`);
      for (const row of rows) {
        const task = touch(row);
        task.history.push({ at, by: actor.by, text: `Moved to ${target.name} (column ${removed.name} removed)` });
        task.sets.push(`column_id = ${quote(target.id)}, column_at = ${quote(at)}, column_note = null, column_note_at = null`);
        task.noted = true;
      }
    }
    for (const removed of removedTypes) {
      const target = moves.get(removed.id);
      if (!target || !use.get(removed.id)) continue;
      const rows = await this.query<{ id: string; historyJson: string }>(`select id, history_json as historyJson from hub_tasks
        where project = ${quote(project)} and type = ${quote(removed.id)};`);
      for (const row of rows) {
        const task = touch(row);
        task.history.push({ at, by: actor.by, text: `Type: ${target.name} (type ${removed.name} removed)` });
        task.sets.push(`type = ${quote(target.id)}`);
        task.noted = true;
      }
    }
    // A priority removed from the board is cleared on its tasks.
    const keptPriorities = new Set(next.priorities.map((entry) => entry.id));
    const removedPriorities = board.priorities.filter((entry) => !keptPriorities.has(entry.id)).map((entry) => entry.id);
    if (removedPriorities.length) {
      const rows = await this.query<{ id: string; historyJson: string }>(`select id, history_json as historyJson from hub_tasks
        where project = ${quote(project)} and priority in (${removedPriorities.map(quote).join(", ")});`);
      for (const row of rows) touch(row).sets.push("priority = null");
    }
    const statements: string[] = [];
    for (const [id, task] of touched) {
      const history = task.noted ? `history_json = ${quote(JSON.stringify(withHistory([], task.history)))}, ` : "";
      statements.push(`${TASK_BUMP_SQL} update hub_tasks set ${task.sets.join(", ")}, ${history}version = version + 1, updated_at = ${quote(at)},
        updated_by = ${quote(actor.by)}, change_seq = ${TASK_SEQ_SQL} where id = ${quote(id)};`);
    }
    const json = JSON.stringify(next);
    statements.push(`${TASK_BUMP_SQL} insert into hub_task_boards(project, board_json, version, updated_at, updated_by, change_seq, last_request) values (
      ${quote(project)}, ${quote(json)}, ${board.version + 1}, ${quote(at)}, ${quote(actor.by)}, ${TASK_SEQ_SQL}, ${quote(done)})
      on conflict(project) do update set board_json = excluded.board_json, version = excluded.version, updated_at = excluded.updated_at,
      updated_by = excluded.updated_by, change_seq = excluded.change_seq, last_request = excluded.last_request;`);
    await this.run(`begin immediate; ${statements.join("\n")} commit;`);
    this.log("hub.tasks.board-updated", { project: project ? "named" : "none", version: board.version + 1, deviceId: actor.deviceId, by: actor.kind });
    return { ok: true, value: await this.board(project) };
  }

  /** Plan and live state the computer sees in its chats: last write wins,
   *  never a new version (an edit made meanwhile is never refused for it).
   *  A turn of its assignee on it after the app wrote why it stands where it
   *  is clears that note: it no longer says how it is. Such a turn is a
   *  running state after one that was not (the computer saw the turn end),
   *  or one begun after the note; a turn's state from before it, sent late,
   *  is neither. */
  private async sync(entries: unknown): Promise<TaskResult<{ updated: number }>> {
    if (!Array.isArray(entries) || entries.length > TASK_SYNC_MAX) return invalid(`A sync gives at most ${TASK_SYNC_MAX} tasks.`);
    const ids = entries.map((entry) => (entry as { taskId?: unknown } | null)?.taskId).filter((id): id is string => typeof id === "string" && TASK_ID.test(id));
    if (!ids.length) return { ok: true, value: { updated: 0 } };
    const rows = await this.query<TaskRow & { noteAt: string | null }>(`select id, project, assignee_id as assigneeId, plan_json as planJson, live_json as liveJson, members_json as membersJson, column_id as columnId,
      column_note as columnNote, moved_by as movedBy, history_json as historyJson, column_note_at as noteAt from hub_tasks where id in (${ids.map(quote).join(", ")});`);
    const boards = await this.boards(rows.map((row) => row.project));
    const at = this.now().toISOString();
    const known = new Map(rows.map((row) => [row.id, row]));
    const statements: string[] = [];
    for (const raw of entries as Array<{ taskId?: unknown; plan?: unknown; planAt?: unknown; live?: unknown; members?: unknown }>) {
      const row = typeof raw?.taskId === "string" ? known.get(raw.taskId) : undefined;
      if (!row) continue;
      const plan = syncedPlan(row, raw.plan, raw.planAt);
      const liveValue = raw.live === undefined ? undefined : raw.live === null ? null : checkedLive(raw.live);
      const live = liveValue === undefined ? row.liveJson : liveValue === null ? null : JSON.stringify(liveValue);
      // Its assignee or a member waiting for her answer is blocked meanwhile (taskWaits).
      const synced = syncedMembers(row.membersJson ?? null, raw.members);
      const board = boards.get(row.project) ?? defaultTaskBoard(row.project);
      const waits = waitMoves(row, rowLive(row), liveValue === undefined ? rowLive(row) : liveValue ?? undefined, synced, board, at);
      const members = waits ? waits.members : synced;
      // The app's note, not a member's blocked reason (taskReasons): its next move clears that.
      const noteOver = Boolean(row.columnNote) && !memberReason(row, board) && !waits?.set && liveValue?.state === "running" &&
        (rowLive(row)?.state !== "running" || Date.parse(liveValue.since) > (Date.parse(row.noteAt ?? "") || 0));
      if (plan === row.planJson && live === row.liveJson && members === row.membersJson && !noteOver && !waits?.set) continue;
      statements.push(`${TASK_BUMP_SQL} update hub_tasks set plan_json = ${nullable(plan)}, live_json = ${nullable(live)}, members_json = ${nullable(members)},${noteOver ? " column_note = null, column_note_at = null," : ""}
        ${waits?.set ? `${waits.set},` : ""} change_seq = ${TASK_SEQ_SQL} where id = ${quote(row.id)};`);
    }
    if (statements.length) await this.run(`begin immediate; ${statements.join("\n")} commit;`);
    return { ok: true, value: { updated: statements.length } };
  }

  private async deleteTask(taskId: unknown, device: HubDevice): Promise<TaskResult<{ deleted: boolean }>> {
    if (typeof taskId !== "string" || !TASK_ID.test(taskId)) return invalid("Name the task by its id.");
    const at = this.now().toISOString();
    const found = await this.query<{ id: string }>(`select id from hub_tasks where id = ${quote(taskId)};`);
    if (!found[0]) return { ok: true, value: { deleted: false } };
    await this.run(`begin immediate; ${TASK_BUMP_SQL} delete from hub_tasks where id = ${quote(taskId)}; ${this.comments.deletionSql(taskId)}
      insert or replace into hub_task_deleted(id, change_seq, deleted_at) values (${quote(taskId)}, ${TASK_SEQ_SQL}, ${quote(at)}); commit;`);
    this.log("hub.tasks.deleted", { taskId, deviceId: device.deviceId });
    return { ok: true, value: { deleted: true } };
  }

  /** Tasks with an assignee not in a done column of their board. Done
   *  columns are left out by the query itself: closed tasks keep their
   *  assignee, and however many there are they never crowd open ones out. */
  private async openAssigned(): Promise<TaskResult<{ tasks: TaskSummary[] }>> {
    const own = (await this.query<{ project: string }>("select project from hub_task_boards;")).map((row) => row.project);
    const boards = await this.boards(own);
    const doneOf = (board: TaskBoard) => board.columns.filter((column) => column.kind === "done").map((column) => quote(column.id));
    const closed = [...boards].flatMap(([project, board]) => {
      const done = doneOf(board);
      return done.length ? [`(t.project = ${quote(project)} and t.column_id in (${done.join(", ")}))`] : [];
    });
    // A project whose board was never changed has the default one.
    const defaults = doneOf(defaultTaskBoard(""));
    const onDefaults = own.length ? `t.project not in (${own.map(quote).join(", ")})` : "1";
    const rows = await this.query<TaskRow>(`select ${TASK_SUMMARY_COLUMNS} from ${TASK_FROM} where t.assignee_id is not null
      ${closed.length ? `and not (${closed.join(" or ")})` : ""}
      ${defaults.length ? `and not (${onDefaults} and t.column_id in (${defaults.join(", ")}))` : ""}
      order by t.updated_at desc limit ${TASK_LIST_MAX};`);
    const byProject = await this.boards(rows.map((row) => row.project));
    return { ok: true, value: { tasks: rows.map((row) => summaryOfTask(row, byProject.get(row.project) ?? defaultTaskBoard(row.project))) } };
  }

  private async headSeq(): Promise<number> {
    const rows = await this.query<{ value: number }>("select value from hub_task_counter where key = 'change_seq';");
    return Number(rows[0]?.value ?? 0);
  }

  private async head(): Promise<TaskResult<TaskHeadValue>> {
    const rows = await this.query<{ project: string; columnId: string; total: number }>(`select project, column_id as columnId, count(*) as total from hub_tasks
      where json_extract(live_json, '$.state') = 'waiting' group by project, column_id;`);
    const boards = await this.boards(rows.map((row) => row.project));
    // A closed task waits for nobody (summaryOfTask).
    const waiting = rows.filter((row) => !isDoneColumn(boards.get(row.project), row.columnId)).reduce((sum, row) => sum + Number(row.total), 0);
    return { ok: true, value: { head: await this.headSeq(), waiting } };
  }

  /** What changed after a place in the order of changes, a page at a time. */
  private async changes(after: unknown): Promise<TaskResult<TaskChangesValue>> {
    if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 0) return invalid("Name the place to read changes after.");
    const head = await this.headSeq();
    const rows = await this.query<TaskRow>(`select ${TASK_SUMMARY_COLUMNS} from ${TASK_FROM} where t.change_seq > ${after}
      order by t.change_seq limit ${TASK_CHANGES_PAGE + 1};`);
    const more = rows.length > TASK_CHANGES_PAGE;
    const page = rows.slice(0, TASK_CHANGES_PAGE);
    const through = more ? Number(page[page.length - 1].changeSeq) : head;
    const deleted = await this.query<{ id: string }>(`select id from hub_task_deleted where change_seq > ${after} and change_seq <= ${through} order by change_seq;`);
    const boardRows = await this.query<{ project: string }>(`select project from hub_task_boards where change_seq > ${after} and change_seq <= ${through};`);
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

  /** Every project with a chat, tasks or a board, with its open and waiting tasks. */
  private async projects(): Promise<TaskResult<TaskProjectsValue>> {
    const rows = await this.query<{ project: string }>(`select distinct trim(coalesce(repo_path, '')) as project from conversations where kind = 'chat'
      union select project from hub_tasks union select project from hub_task_boards;`);
    const counts = await this.query<{ project: string; columnId: string; total: number; waiting: number }>(`select project, column_id as columnId, count(*) as total,
      sum(case when json_extract(live_json, '$.state') = 'waiting' then 1 else 0 end) as waiting from hub_tasks group by project, column_id;`);
    const projects = [...new Set(rows.map((row) => row.project))];
    const boards = await this.boards(projects);
    return {
      ok: true,
      value: {
        projects: projects.sort((left, right) => (left === "" ? 1 : right === "" ? -1 : left.localeCompare(right))).map((project) => {
          const done = new Set((boards.get(project) ?? defaultTaskBoard(project)).columns.filter((column) => column.kind === "done").map((column) => column.id));
          const mine = counts.filter((row) => row.project === project);
          return {
            project,
            open: mine.filter((row) => !done.has(row.columnId)).reduce((sum, row) => sum + Number(row.total), 0),
            waiting: mine.filter((row) => !done.has(row.columnId)).reduce((sum, row) => sum + Number(row.waiting ?? 0), 0)
          };
        })
      }
    };
  }
}

/** The project a request is about: a member's chat's, or the one the owner names. */
function projectOf(actor: Actor, asked: unknown): string | TaskError {
  if (actor.kind === "member") return actor.project;
  if (typeof asked !== "string" || asked.length > PROJECT_MAX_CHARS || asked.includes("\u0000")) {
    return { code: "invalid_request", message: "Name the project (its folder, or \"\" for chats without one)." };
  }
  return asked.trim();
}

/** A retry key that is the actor's own: the same requestId from another
 *  member, chat or device is another key. */
function requestKey(actor: Actor, requestId: string): string {
  const who = actor.kind === "member" ? `${actor.conversationId}\n${actor.participantId}` : "owner";
  return createHash("sha256").update(`${actor.deviceId}\n${who}\n${requestId}`).digest("hex").slice(0, 32);
}

/** What a request asked, to tell a retry from a reuse of its requestId. */
export function requestHash(request: object): string {
  const fields = request as Record<string, unknown>;
  const asked = ["action", "taskId", "baseVersion", "title", "notes", "type", "priority", "column", "fields", "links", "addLinks", "assignee",
    "project", "chat", "historyNote", "columns", "types", "priorities", "typeReplacements", "startOpen", "id"]
    .map((field) => [field, fields[field] ?? null]);
  asked.push(["boardFields", fields.action === "board-update" ? fields.fields ?? null : null]);
  // Fields added since, only when sent: a retry of a change a server before them recorded still matches it.
  for (const field of ["addMember", "reason", "checklist"]) if (fields[field] !== undefined) asked.push([field, fields[field]]);
  return createHash("sha256").update(JSON.stringify(asked)).digest("hex").slice(0, 32);
}

/** SQL: the value, or null. */
function nullable(value: string | null | undefined): string {
  return value === null || value === undefined ? "null" : quote(value);
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function invalid(message: string): { ok: false; error: TaskError } {
  return { ok: false, error: { code: "invalid_request", message } };
}

function denied(message: string): { ok: false; error: TaskError } {
  return { ok: false, error: { code: "access_denied", message } };
}

function isDoneColumn(board: TaskBoard | undefined, columnId: string): boolean {
  return board?.columns.find((column) => column.id === columnId)?.kind === "done";
}
