import { createHash, randomUUID } from "node:crypto";
import type { Attached, ChatParticipant, ChatMessage } from "../shared/types";
import {
  TASK_COMMENTS_MAX, TASK_COMMENTS_PAGE_MAX, TASK_COMMENTS_SERVER_MAX, TASK_COMMENTS_SHOWN, TASK_COMMENT_CHAIN_WAKES, TASK_COMMENT_MAX_CHARS,
  TASK_SUBSCRIBERS_MAX, TASK_WAKES_PER_HOUR, taskNoticeWhy,
  type HubTasksRequest, type TaskBoard, type TaskComment, type TaskDelivery, type TaskError, type TaskNotice, type TaskProjectMember, type TaskRecord,
  type TaskResult, type TaskSubscriber
} from "../shared/tasks";
import { NOTICE_EXISTS, NOTICE_REMOVED } from "./hubOps/constants";
import { quote } from "./memoryRows";
import { seededId } from "./seededId";
import { COMMENTER_FOLLOW, chosenFollowEvents, commentWakes, followedColumnNames, followedTogether, memberFollowDefault, ownerFollowDefault, storedFollowEvents,
  type TaskFollowEvents } from "./taskFollows";
import { commentFiles, filesAsked } from "./taskFiles";
import { TASK_BUMP_SQL, TASK_SEQ_SQL, rowFiles, rowMembers, type TaskRow } from "./taskRows";
import { blockedForWait } from "./taskWaits";

/** Who asks: the User (her computer) or a member in a chat (HubTasks). */
export type TaskCommentActor =
  | { kind: "owner"; deviceId: string; by: "User" }
  | { kind: "member"; deviceId: string; by: string; conversationId: string; participantId: string; handle: string; project: string };

/** Where the server writes a task's notice into a member's chat, with the
 *  turn that wakes the member there (HubOps.writeServerNotice). */
export interface TaskNoticeWriter {
  writeServerNotice(conversationId: string, message: ChatMessage, participantId: string): Promise<{ seq: number } | { refused: string }>;
}

/** What the comments need of the tasks' store (HubTasks). */
export interface TaskCommentsStore {
  query<T>(sql: string): Promise<T[]>;
  run(sql: string): Promise<void>;
  row(taskId: string): Promise<TaskRow | undefined>;
  board(project: string): Promise<TaskBoard>;
  now(): Date;
  log(event: string, payload: Record<string, unknown>): void;
  requestKey(actor: TaskCommentActor, requestId: string): string;
}

type Comment = Extract<HubTasksRequest, { action: "comment" }>;
type Comments = Extract<HubTasksRequest, { action: "comments" }>;
type Subscribe = Extract<HubTasksRequest, { action: "subscribe" }>;

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const COMMENT_ID = /^[A-Za-z0-9-]{8,64}$/;
const CHAT_ID = /^[A-Za-z0-9-]{8,64}$/;
const HOUR_MS = 60 * 60_000;
/** Why a member was not told: it left the chat it followed the task from. */
const LEFT_CHAT = "it is no longer in its chat";

interface CommentRow {
  id: string;
  taskId: string;
  seq: number;
  at: string;
  by: string;
  conversationId: string | null;
  participantId: string | null;
  chatTitle: string | null;
  body: string;
  replyTo: string | null;
  chain: number;
  deliveriesJson: string | null;
  quiet: string | null;
  filesJson?: string | null;
  requestHash?: string | null;
}

interface SubscriptionRow {
  conversationId: string;
  participantId: string;
  handle: string;
  at: string;
  by: string;
  chatTitle: string | null;
  eventsJson: string | null;
}

interface Recipient {
  conversationId: string;
  participantId: string;
  handle: string;
  chatTitle?: string;
  reason: TaskNotice["reason"];
}

const COMMENT_COLUMNS = `k.id, k.task_id as taskId, k.seq, k.at, k.by, k.conversation_id as conversationId, k.participant_id as participantId,
  k.chat_title as chatTitle, k.body, k.reply_to as replyTo, k.chain, k.deliveries_json as deliveriesJson, k.quiet, k.files_json as filesJson`;

/**
 * Comments under a task and the members that follow it, on the User's
 * server beside the tasks (shared/tasks.ts). A comment, and a task's move to
 * a blocked or done column, is told to the members it concerns as a notice
 * the server writes into each one's chat with the turn that wakes it there
 * (TaskNoticeWriter), so a member on the computer and one on a cloud machine
 * are told the same way. The author is never told of its own comment, nor a
 * mover of its own move; a chain of replies stops waking after
 * TASK_COMMENT_CHAIN_WAKES, and a task wakes at most TASK_WAKES_PER_HOUR an
 * hour. Run inside HubTasks' queue of changes.
 */
export class TaskComments {
  private notices?: TaskNoticeWriter;

  constructor(private readonly store: TaskCommentsStore) {}

  /** Where notices are written (set once the server's chats run). */
  useNotices(notices: TaskNoticeWriter): void {
    this.notices = notices;
  }

  /** A task as its reader gets it: with its followers and newest comments. */
  async withComments(record: TaskRecord): Promise<TaskRecord> {
    const rows = await this.store.query<CommentRow>(`select ${COMMENT_COLUMNS} from hub_task_comments k where k.task_id = ${quote(record.id)}
      order by k.seq desc limit ${TASK_COMMENTS_SHOWN + 1};`);
    const older = rows.length > TASK_COMMENTS_SHOWN;
    return {
      ...record,
      subscribers: await this.subscribers(record),
      comments: rows.slice(0, TASK_COMMENTS_SHOWN).reverse().map(commentOf),
      ...(older ? { olderComments: true } : {})
    };
  }

  async subscribers(task: { id: string; project: string }): Promise<TaskSubscriber[]> {
    return (await this.followers(task)).map((follower) => follower.subscriber);
  }

  /** A task's followers with what wakes each (taskFollows). */
  private async followers(task: { id: string; project: string }): Promise<Array<{ subscriber: TaskSubscriber; events: TaskFollowEvents }>> {
    const rows = await this.store.query<SubscriptionRow>(`select s.conversation_id as conversationId, s.participant_id as participantId, s.handle, s.at, s.by,
      s.events_json as eventsJson, c.title as chatTitle from hub_task_subscriptions s left join conversations c on c.id = s.conversation_id
      where s.task_id = ${quote(task.id)} order by s.at, s.handle;`);
    if (!rows.length) return [];
    const board = await this.store.board(task.project);
    return rows.map((row) => {
      const events = storedFollowEvents(row.eventsJson, board);
      return {
        events,
        subscriber: {
          conversationId: row.conversationId, participantId: row.participantId, handle: row.handle, at: row.at, by: row.by,
          ...(row.chatTitle ? { chatTitle: row.chatTitle } : {}), columns: followedColumnNames(events, board), comments: events.comments
        }
      };
    });
  }

  /** A task's comments before one (its seq), oldest first. */
  async comments(task: TaskRow, request: Comments): Promise<TaskResult<{ comments: TaskComment[]; older: boolean }>> {
    // Older than a comment's number: a number that is none is refused, never
    // read as "the newest" (which would be taken for older history).
    const given: unknown = (request.before as unknown) === null ? undefined : request.before;
    if (given !== undefined && !(typeof given === "number" && Number.isSafeInteger(given) && given > 0)) {
      return invalid("before is the number of a comment (seq): the comments older than it are read.");
    }
    const before = given;
    const limit = typeof request.limit === "number" && Number.isFinite(request.limit) ? Math.max(1, Math.min(TASK_COMMENTS_PAGE_MAX, Math.floor(request.limit))) : TASK_COMMENTS_PAGE_MAX;
    const rows = await this.store.query<CommentRow>(`select ${COMMENT_COLUMNS} from hub_task_comments k where k.task_id = ${quote(task.id)}
      ${before !== undefined ? `and k.seq < ${before}` : ""} order by k.seq desc limit ${limit + 1};`);
    return { ok: true, value: { comments: rows.slice(0, limit).reverse().map(commentOf), older: rows.length > limit } };
  }

  /** A comment under a task, told to its assignee and followers. */
  async comment(actor: TaskCommentActor, task: TaskRow, request: Comment): Promise<TaskResult<TaskComment>> {
    const started = Date.now();
    if (typeof request.requestId !== "string" || !REQUEST_ID.test(request.requestId)) return invalid("A comment carries a requestId of letters, digits and .:_- only.");
    const files = commentFiles(actor, request.attached);
    if ("refused" in files) return invalid(files.refused);
    const { attached } = files;
    if (typeof request.body !== "string" || !(request.body.trim() || attached)) return invalid("A comment has text.");
    const body = request.body.trim();
    if (body.length > TASK_COMMENT_MAX_CHARS) return invalid(`A comment is at most ${TASK_COMMENT_MAX_CHARS} characters; this one has ${body.length}.`);
    if (request.replyTo !== undefined && (typeof request.replyTo !== "string" || !COMMENT_ID.test(request.replyTo))) return invalid("replyTo names a comment by its id.");
    const key = this.store.requestKey(actor, request.requestId);
    const hash = createHash("sha256").update(JSON.stringify([task.id, body, request.replyTo ?? null, ...(attached ? [filesAsked(attached)] : [])])).digest("hex").slice(0, 32);
    // The same comment sent again (its answer was lost): it is there already.
    const earlier = (await this.store.query<CommentRow>(`select ${COMMENT_COLUMNS}, k.request_hash as requestHash from hub_task_comments k
      where k.request_key = ${quote(key)};`))[0];
    if (earlier) {
      if (earlier.requestHash !== hash || earlier.taskId !== task.id) return invalid("This requestId was already used for another comment; send a new one or none.");
      // Its telling was cut short (the server stopped in the middle of it):
      // finished now, each member told once (its notice keeps its id). Told
      // to the task's assignee and followers as they are now, as a comment
      // written now would be.
      if (earlier.deliveriesJson === null || earlier.deliveriesJson === undefined) {
        const told = await this.tellComment(task, actor, { id: earlier.id, body: earlier.body, replyTo: earlier.replyTo ?? undefined, chain: Number(earlier.chain),
          chatTitle: earlier.chatTitle ?? undefined, attached: rowFiles(earlier) });
        this.store.log("hub.tasks.comment-told-again", { taskId: task.id, by: actor.kind, told: told.deliveries.filter((item) => item.outcome === "delivered").length,
          notTold: told.deliveries.filter((item) => item.outcome !== "delivered").length, ...(told.quiet ? { quiet: true } : {}) });
        return { ok: true, value: { ...commentOf({ ...earlier, deliveriesJson: JSON.stringify(told.deliveries), quiet: told.quiet ?? "" }), ...(await this.authorFollows(task, actor)) } };
      }
      return { ok: true, value: { ...commentOf(earlier), ...(await this.authorFollows(task, actor)) } };
    }
    if (request.replyTo !== undefined) {
      const answered = await this.store.query<{ id: string }>(`select id from hub_task_comments where id = ${quote(request.replyTo)} and task_id = ${quote(task.id)};`);
      if (!answered[0]) return { ok: false, error: { code: "not_found", message: "There is no such comment under this task." } };
    }
    const counts = (await this.store.query<{ onTask: number; all: number }>(`select
      (select count(*) from hub_task_comments where task_id = ${quote(task.id)}) as onTask, (select count(*) from hub_task_comments) as "all";`))[0];
    if (Number(counts?.onTask ?? 0) >= TASK_COMMENTS_MAX) return invalid(`This task has ${TASK_COMMENTS_MAX} comments, as many as a task keeps.`);
    if (Number(counts?.all ?? 0) >= TASK_COMMENTS_SERVER_MAX) return invalid(`Your server keeps ${TASK_COMMENTS_SERVER_MAX} comments, as many as it keeps; none was added.`);

    const at = this.store.now().toISOString();
    const chain = actor.kind === "member" ? await this.chainOf(task.id, actor) : 0;
    const seq = Number((await this.store.query<{ seq: number | null }>(`select max(seq) as seq from hub_task_comments where task_id = ${quote(task.id)};`))[0]?.seq ?? 0) + 1;
    const id = randomUUID();
    const chatTitle = actor.kind === "member" ? await this.chatTitle(actor.conversationId) : undefined;
    // Kept before anyone is told: a comment whose telling is cut short is
    // never told twice (its retry finds it).
    await this.store.run(`begin immediate; insert into hub_task_comments(id, task_id, project, seq, at, by, conversation_id, participant_id, chat_title, body,
      reply_to, chain, deliveries_json, quiet, files_json, request_key, request_hash) values (${quote(id)}, ${quote(task.id)}, ${quote(task.project)}, ${seq}, ${quote(at)},
      ${quote(actor.by)}, ${actor.kind === "member" ? quote(actor.conversationId) : "null"}, ${actor.kind === "member" ? quote(actor.participantId) : "null"},
      ${chatTitle ? quote(chatTitle) : "null"}, ${quote(body)}, ${request.replyTo ? quote(request.replyTo) : "null"}, ${chain}, null, null, ${attached ? quote(JSON.stringify(attached)) : "null"}, ${quote(key)}, ${quote(hash)});
      ${actor.kind === "member" && !worksOn(task, actor) ? this.subscribeSql(task.id, { conversationId: actor.conversationId, participantId: actor.participantId, handle: actor.handle }, actor.by, at, COMMENTER_FOLLOW) : ""}
      ${TASK_BUMP_SQL} update hub_tasks set change_seq = ${TASK_SEQ_SQL} where id = ${quote(task.id)}; commit;`);

    let told: { deliveries: TaskDelivery[]; quiet?: string };
    try {
      told = await this.tellComment(task, actor, { id, body, replyTo: request.replyTo, chain, chatTitle, attached });
    } catch (error) {
      // Kept, not told: the same comment sent again (its requestId) tells its
      // members, never a second comment.
      this.store.log("hub.tasks.comment-tell-error", { taskId: task.id, message: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200) });
      return { ok: false, error: { code: "server_unavailable", message: "Your server kept the comment but could not tell its members yet. Send it again with the same requestId: it is not added twice, and they are told." } };
    }
    const { deliveries, quiet } = told;
    this.store.log("hub.tasks.commented", { taskId: task.id, by: actor.kind, chain, told: deliveries.filter((item) => item.outcome === "delivered").length,
      notTold: deliveries.filter((item) => item.outcome !== "delivered").length, ...(quiet ? { quiet: true } : {}), ms: Date.now() - started });
    return {
      ok: true,
      value: {
        id, taskId: task.id, seq, at, by: actor.by, ...(actor.kind === "member" ? { chat: { id: actor.conversationId, ...(chatTitle ? { title: chatTitle } : {}) } } : {}),
        body, ...(attached ? { attached } : {}), ...(request.replyTo ? { replyTo: request.replyTo } : {}), chain, deliveries, ...(quiet ? { quiet } : {}),
        ...(await this.authorFollows(task, actor))
      }
    };
  }

  /** Tells a kept comment to the task's assignee and followers (but its
   *  author) and records whom it reached. Told again (its first telling was
   *  cut short), a member that has its notice already is not told twice. */
  private async tellComment(task: TaskRow, actor: TaskCommentActor, comment: { id: string; body: string; replyTo?: string; chain: number; chatTitle?: string; attached?: Attached }):
    Promise<{ deliveries: TaskDelivery[]; quiet?: string }> {
    // A follower that asked only for the answers to its comments: this one answers one of them.
    const answers = comment.replyTo ? (await this.store.query<{ conversationId: string | null; participantId: string | null }>(`select conversation_id as conversationId,
      participant_id as participantId from hub_task_comments where id = ${quote(comment.replyTo)};`))[0] : undefined;
    const recipients = (await this.recipients(task, { kind: "comment", answers })).filter((recipient) => !isActor(actor, recipient));
    const board = await this.store.board(task.project);
    const column = board.columns.find((item) => item.id === task.columnId);
    let quiet: string | undefined;
    let deliveries: TaskDelivery[] = [];
    if (recipients.length && comment.chain >= TASK_COMMENT_CHAIN_WAKES) {
      quiet = `It woke nobody: replies in a row wake at most ${TASK_COMMENT_CHAIN_WAKES} times.`;
    } else if (recipients.length) {
      const told = await this.tell(task, recipients, (recipient) => ({
        kind: "comment", taskId: task.id, project: task.project, taskTitle: task.title, column: column?.name ?? task.columnId, ...(column ? { columnKind: column.kind } : {}),
        participantId: recipient.participantId, reason: recipient.reason, by: actor.by,
        ...(actor.kind === "member" && actor.conversationId === recipient.conversationId ? { byThisChat: true } : {}),
        ...(actor.kind === "member" && actor.conversationId !== recipient.conversationId && comment.chatTitle ? { byChatTitle: comment.chatTitle } : {}),
        commentId: comment.id, body: comment.body, ...(comment.replyTo ? { replyTo: comment.replyTo } : {})
      }), (recipient) => `comment\n${comment.id}\n${recipient.conversationId}\n${recipient.participantId}`, actor, comment.attached);
      deliveries = told.deliveries;
      quiet = told.quiet;
    }
    await this.store.run(`update hub_task_comments set deliveries_json = ${quote(JSON.stringify(deliveries))}, quiet = ${quote(quiet ?? "")}
      where id = ${quote(comment.id)};`);
    return { deliveries, ...(quiet ? { quiet } : {}) };
  }

  /** Whether the answers to a member's comment reach it: as the task's
   *  assignee or member, or following it (it is subscribed for them with
   *  its comment unless the task has as many followers as it keeps). */
  private async authorFollows(task: TaskRow, actor: TaskCommentActor): Promise<{ following?: boolean }> {
    if (actor.kind !== "member") return {};
    if (worksOn(task, actor)) return { following: true };
    const taskId = task.id;
    const rows = await this.store.query<{ n: number }>(`select count(*) as n from hub_task_subscriptions where task_id = ${quote(taskId)}
      and conversation_id = ${quote(actor.conversationId)} and participant_id = ${quote(actor.participantId)};`);
    return { following: Number(rows[0]?.n ?? 0) > 0 };
  }

  /** A task moved: the followers that named its column are told, not
   *  whoever moved it. Its move to Blocked while its member waits for an
   *  answer, and back, tells nobody (taskWaits): the card itself wakes the
   *  main session, and the wait is over soon. */
  async moved(task: TaskRow, mover: TaskCommentActor | { kind: "app"; causedBy?: { conversationId: string | null; participantId: string } }): Promise<void> {
    const started = Date.now();
    const board = await this.store.board(task.project);
    const column = board.columns.find((item) => item.id === task.columnId);
    if (!column || blockedForWait(task)) return;
    // The main session of the task's chat hears of a move to a blocked or
    // done column from its own chat (ChatTasks.taskReached): not told twice.
    const main = task.conversationId && (column.kind === "blocked" || column.kind === "done") ? await this.mainSessionOf(task.conversationId) : undefined;
    // Nor is the member whose own move made the app's (its chat, or this task's).
    const caused = mover.kind === "app" ? mover.causedBy : undefined;
    const recipients = (await this.recipients(task, { kind: "moved" })).filter((recipient) => (mover.kind === "app" || !isActor(mover, recipient)) &&
      !(recipient.conversationId === task.conversationId && recipient.participantId === main) &&
      !(caused && recipient.participantId === caused.participantId && (recipient.conversationId === caused.conversationId || recipient.conversationId === task.conversationId)));
    if (!recipients.length) return;
    const by = mover.kind === "app" ? "AccordAgents" : mover.by;
    const moverChat = mover.kind === "member" ? mover.conversationId : undefined;
    const moverTitle = moverChat ? await this.chatTitle(moverChat) : undefined;
    const told = await this.tell(task, recipients, (recipient) => ({
      kind: "moved", taskId: task.id, project: task.project, taskTitle: task.title, column: column.name, columnKind: column.kind,
      participantId: recipient.participantId, reason: recipient.reason, by,
      ...(moverChat && moverChat === recipient.conversationId ? { byThisChat: true } : {}),
      ...(moverChat && moverChat !== recipient.conversationId && moverTitle ? { byChatTitle: moverTitle } : {})
    }), (recipient) => `moved\n${task.id}\n${task.version}\n${recipient.conversationId}\n${recipient.participantId}`, mover);
    this.store.log("hub.tasks.move-told", { taskId: task.id, column: column.kind, told: told.deliveries.filter((item) => item.outcome === "delivered").length,
      notTold: told.deliveries.filter((item) => item.outcome !== "delivered").length, ...(told.quiet ? { quiet: true } : {}), ms: Date.now() - started });
  }

  /** Follow a task or stop: a member for itself, the User for any member
   *  of a chat of the task's project. */
  async subscribe(actor: TaskCommentActor, task: TaskRow, request: Subscribe): Promise<TaskResult<{ subscribers: TaskSubscriber[] }>> {
    if (typeof request.on !== "boolean") return invalid("Say on: true to follow the task, false to stop.");
    let target: { conversationId: string; participantId: string; handle: string };
    if (actor.kind === "member") {
      if (request.member && (request.member.conversationId !== actor.conversationId || request.member.participantId !== actor.participantId)) {
        return { ok: false, error: { code: "access_denied", message: "A member follows a task only for itself; ask the member, or the User subscribes it in the task." } };
      }
      target = { conversationId: actor.conversationId, participantId: actor.participantId, handle: actor.handle };
    } else {
      const member = request.member;
      if (!member || typeof member.conversationId !== "string" || !CHAT_ID.test(member.conversationId) || typeof member.participantId !== "string" || !member.participantId) {
        return invalid("Name the member to subscribe: its chat and its id.");
      }
      if (request.on) {
        const chat = await this.chatOf(member.conversationId);
        if (!chat) return { ok: false, error: { code: "not_found", message: "The server has no such chat." } };
        if (chat.project !== task.project) return invalid("That chat is in another project than the task.");
        if (chat.archived) return invalid("That chat is archived: its members are told nothing until it is restored.");
        const participant = chat.participants.find((item) => item?.id === member.participantId);
        if (!participant) return { ok: false, error: { code: "not_found", message: "This member is not in that chat." } };
        target = { conversationId: member.conversationId, participantId: participant.id, handle: normalizeHandle(participant.handle) };
      } else {
        target = { conversationId: member.conversationId, participantId: member.participantId, handle: "" };
      }
    }
    const at = this.store.now().toISOString();
    if (request.on) {
      // What wakes it: what it names, else a member's own following its done
      // columns, the User's subscribing them and every comment.
      const board = await this.store.board(task.project);
      const had = (await this.store.query<{ eventsJson: string | null }>(`select events_json as eventsJson from hub_task_subscriptions where task_id = ${quote(task.id)}
        and conversation_id = ${quote(target.conversationId)} and participant_id = ${quote(target.participantId)};`))[0];
      const fallback = actor.kind === "member" ? memberFollowDefault(board) : ownerFollowDefault(board);
      const chosen = chosenFollowEvents(request, board, had ? followedTogether(storedFollowEvents(had.eventsJson, board), fallback, board) : fallback);
      if (!chosen.ok) return invalid(chosen.message);
      const present = await this.store.query<{ n: number }>(`select count(*) as n from hub_task_subscriptions where task_id = ${quote(task.id)}
        and not (conversation_id = ${quote(target.conversationId)} and participant_id = ${quote(target.participantId)});`);
      if (Number(present[0]?.n ?? 0) >= TASK_SUBSCRIBERS_MAX) return invalid(`A task has at most ${TASK_SUBSCRIBERS_MAX} subscribers.`);
      await this.store.run(`begin immediate; ${this.subscribeSql(task.id, target, actor.by, at, chosen.events, true)}
        ${TASK_BUMP_SQL} update hub_tasks set change_seq = ${TASK_SEQ_SQL} where id = ${quote(task.id)}; commit;`);
    } else {
      await this.store.run(`begin immediate; delete from hub_task_subscriptions where task_id = ${quote(task.id)}
        and conversation_id = ${quote(target.conversationId)} and participant_id = ${quote(target.participantId)};
        ${TASK_BUMP_SQL} update hub_tasks set change_seq = ${TASK_SEQ_SQL} where id = ${quote(task.id)}; commit;`);
    }
    this.store.log("hub.tasks.subscribed", { taskId: task.id, on: request.on, by: actor.kind });
    return { ok: true, value: { subscribers: await this.subscribers(task) } };
  }

  /** What goes with a task's deletion (in the same batch). */
  deletionSql(taskId: string): string {
    return `delete from hub_task_comments where task_id = ${quote(taskId)}; delete from hub_task_subscriptions where task_id = ${quote(taskId)};
      delete from hub_task_wakes where task_id = ${quote(taskId)}; delete from hub_task_move_tells where task_id = ${quote(taskId)};`;
  }

  /** Follows the task with these events; `replace` puts them in place of
   *  what an existing follower chose (a subscribe sent again), else one
   *  that follows already keeps its own (a comment's author). */
  private subscribeSql(taskId: string, member: { conversationId: string; participantId: string; handle: string }, by: string, at: string,
    events: TaskFollowEvents, replace = false): string {
    const insert = `insert into hub_task_subscriptions(task_id, conversation_id, participant_id, handle, at, by, events_json)
      select ${quote(taskId)}, ${quote(member.conversationId)}, ${quote(member.participantId)}, ${quote(member.handle)}, ${quote(at)}, ${quote(by)},
      ${quote(JSON.stringify(events))} where (select count(*) from hub_task_subscriptions where task_id = ${quote(taskId)}) < ${TASK_SUBSCRIBERS_MAX}`;
    const kept = `update hub_task_subscriptions set events_json = ${quote(JSON.stringify(events))}, by = ${quote(by)} where task_id = ${quote(taskId)}
      and conversation_id = ${quote(member.conversationId)} and participant_id = ${quote(member.participantId)};`;
    // A comment's author that followed for no comments: the answers to its comment reach it now.
    const answers = `update hub_task_subscriptions set events_json = json_set(events_json, '$.comments', 'replies') where task_id = ${quote(taskId)}
      and conversation_id = ${quote(member.conversationId)} and participant_id = ${quote(member.participantId)} and json_extract(events_json, '$.comments') = 'none';`;
    return `${replace ? kept : events.comments === "replies" ? answers : ""} ${insert} and not exists (select 1 from hub_task_subscriptions where task_id = ${quote(taskId)}
      and conversation_id = ${quote(member.conversationId)} and participant_id = ${quote(member.participantId)});`;
  }

  /** Replies in a row before a member's comment: one more than the comment
   *  that last woke it about this task since its own last comment, none when
   *  nothing did (it writes on its own, or the User asked it). Read from the
   *  server's own records, never from what the member says. */
  private async chainOf(taskId: string, actor: Extract<TaskCommentActor, { kind: "member" }>): Promise<number> {
    const own = await this.store.query<{ seq: number | null }>(`select max(seq) as seq from hub_task_comments where task_id = ${quote(taskId)}
      and conversation_id = ${quote(actor.conversationId)} and participant_id = ${quote(actor.participantId)};`);
    const after = Number(own[0]?.seq ?? 0);
    const since = await this.store.query<Pick<CommentRow, "chain" | "deliveriesJson">>(`select chain, deliveries_json as deliveriesJson from hub_task_comments
      where task_id = ${quote(taskId)} and seq > ${after} order by seq desc limit 100;`);
    for (const row of since) {
      const woke = deliveriesOf(row.deliveriesJson).some((item) => item.outcome === "delivered" && item.conversationId === actor.conversationId &&
        item.participantId === actor.participantId);
      if (woke) return Number(row.chain) + 1;
    }
    return 0;
  }

  /** Who a comment (its assignee, its members and the followers that asked
   *  for it) or a move (the followers that named its column) is told to,
   *  each once. */
  private async recipients(task: TaskRow, event: { kind: "comment"; answers?: { conversationId: string | null; participantId: string | null } } | { kind: "moved" }):
    Promise<Recipient[]> {
    const kind = event.kind;
    const recipients: Recipient[] = [];
    const seen = new Set<string>();
    if (kind === "comment" && task.conversationId && task.assigneeId) {
      seen.add(`${task.conversationId}\n${task.assigneeId}`);
      recipients.push({ conversationId: task.conversationId, participantId: task.assigneeId, handle: task.assigneeHandle ?? "?",
        ...(task.chatTitle ? { chatTitle: task.chatTitle } : {}), reason: "assignee" });
    }
    // The members doing its parts, as its assignee is.
    if (kind === "comment" && task.conversationId) {
      for (const member of rowMembers(task)) {
        const key = `${task.conversationId}\n${member.participantId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        recipients.push({ conversationId: task.conversationId, participantId: member.participantId, handle: member.handle,
          ...(task.chatTitle ? { chatTitle: task.chatTitle } : {}), reason: "member" });
      }
    }
    for (const { subscriber, events } of await this.followers(task)) {
      const wakes = event.kind === "moved" ? events.columns.includes(task.columnId) : commentWakes(events, event.answers, subscriber);
      if (!wakes) continue;
      const key = `${subscriber.conversationId}\n${subscriber.participantId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      recipients.push({ conversationId: subscriber.conversationId, participantId: subscriber.participantId, handle: subscriber.handle,
        ...(subscriber.chatTitle ? { chatTitle: subscriber.chatTitle } : {}), reason: "subscriber" });
    }
    return recipients;
  }

  /** Writes a notice for each member into its chat, within the task's
   *  hourly limit of wakes. `by`: a member of that chat is named on it
   *  (ChatMessageMetadata.fromMemberIds). */
  private async tell(task: TaskRow, recipients: Recipient[], noticeFor: (recipient: Recipient) => TaskNotice, seedFor: (recipient: Recipient) => string,
    by: TaskCommentActor | { kind: "app" }, attached?: Attached): Promise<{ deliveries: TaskDelivery[]; quiet?: string }> {
    const now = this.store.now();
    const hourAgo = new Date(now.getTime() - HOUR_MS).toISOString();
    await this.store.run(`delete from hub_task_wakes where at <= ${quote(hourAgo)};`);
    const woken = Number((await this.store.query<{ n: number }>(`select count(*) as n from hub_task_wakes where task_id = ${quote(task.id)};`))[0]?.n ?? 0);
    const limitNote = `It woke nobody: the task already woke members ${TASK_WAKES_PER_HOUR} times in the last hour.`;
    // Each member's notice of this comment or move has one id: told again
    // (the first telling was cut short), a member that has it is not told
    // twice, and it counts as told.
    const ids = new Map(recipients.map((recipient) => [recipient, seededId(`task-notice\n${seedFor(recipient)}`)]));
    const already = await this.noticesWritten(recipients.map((recipient) => ({ conversationId: recipient.conversationId, id: ids.get(recipient)! })));
    if (woken >= TASK_WAKES_PER_HOUR && already.size === 0) return { deliveries: [], quiet: limitNote };
    const deliveries: TaskDelivery[] = [];
    let left = TASK_WAKES_PER_HOUR - woken;
    for (const recipient of recipients) {
      const base = { handle: recipient.handle, conversationId: recipient.conversationId, participantId: recipient.participantId,
        ...(recipient.chatTitle ? { chatTitle: recipient.chatTitle } : {}) };
      const id = ids.get(recipient)!;
      if (already.has(`${recipient.conversationId}\n${id}`)) {
        deliveries.push({ ...base, outcome: "delivered" });
        continue;
      }
      if (left <= 0) {
        deliveries.push({ ...base, outcome: "not-delivered", reason: `the task already woke members ${TASK_WAKES_PER_HOUR} times in the last hour` });
        continue;
      }
      const notice = noticeFor(recipient);
      const message: ChatMessage = {
        id,
        role: "system",
        content: noticeText(notice, task.id),
        createdAt: now.toISOString(),
        status: "done",
        metadata: { taskNotice: notice, askedParticipantIds: [recipient.participantId],
          ...(by.kind === "member" && by.conversationId === recipient.conversationId ? { fromMemberIds: [by.participantId] } : {}), ...attached }
      };
      const outcome = this.notices
        ? await this.notices.writeServerNotice(recipient.conversationId, message, recipient.participantId).catch((error: unknown) => ({
          refused: `your server could not write it (${error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200)})`
        }))
        : { refused: "your server does not deliver task notices yet" };
      // Written meanwhile by the same comment's other telling, or written and
      // removed by the User since: told once.
      if ("refused" in outcome && (outcome.refused === NOTICE_EXISTS || outcome.refused === NOTICE_REMOVED)) {
        deliveries.push({ ...base, outcome: "delivered" });
        continue;
      }
      if ("refused" in outcome) {
        deliveries.push({ ...base, outcome: "not-delivered", reason: outcome.refused });
        // A follower that left its chat follows the task no more.
        if (recipient.reason === "subscriber" && (outcome.refused === LEFT_CHAT || outcome.refused === "its chat was deleted")) {
          // Devices that follow the task's changes see it leave its followers.
          await this.store.run(`begin immediate; delete from hub_task_subscriptions where task_id = ${quote(task.id)} and conversation_id = ${quote(recipient.conversationId)}
            and participant_id = ${quote(recipient.participantId)}; ${TASK_BUMP_SQL} update hub_tasks set change_seq = ${TASK_SEQ_SQL} where id = ${quote(task.id)}; commit;`);
        }
        continue;
      }
      left -= 1;
      deliveries.push({ ...base, outcome: "delivered" });
      await this.store.run(`insert into hub_task_wakes(task_id, at) values (${quote(task.id)}, ${quote(now.toISOString())});`);
    }
    const limitReason = `the task already woke members ${TASK_WAKES_PER_HOUR} times in the last hour`;
    const quiet = deliveries.length > 0 && deliveries.every((item) => item.outcome !== "delivered" && item.reason === limitReason) ? limitNote : undefined;
    return { deliveries, ...(quiet ? { quiet } : {}) };
  }

  /** Members taken out of a chat follow none of its tasks any more; the
   *  devices that follow the tasks' changes see them leave. */
  async unfollowRemoved(conversationId: string, participantIds: readonly string[]): Promise<void> {
    const who = participantIds.map((id) => quote(id)).join(", ");
    const tasks = await this.store.query<{ taskId: string }>(`select distinct task_id as taskId from hub_task_subscriptions
      where conversation_id = ${quote(conversationId)} and participant_id in (${who});`);
    if (!tasks.length) return;
    await this.store.run(`begin immediate; delete from hub_task_subscriptions where conversation_id = ${quote(conversationId)} and participant_id in (${who});
      ${tasks.map((task) => `${TASK_BUMP_SQL} update hub_tasks set change_seq = ${TASK_SEQ_SQL} where id = ${quote(task.taskId)};`).join("\n")} commit;`);
    this.store.log("hub.tasks.unfollowed", { conversationId, members: participantIds.length, tasks: tasks.length });
  }

  /** Which of these notices are in their chats already, as
   *  `conversationId\nid`. */
  private async noticesWritten(notices: Array<{ conversationId: string; id: string }>): Promise<Set<string>> {
    if (!notices.length) return new Set();
    const rows = await this.store.query<{ conversationId: string; id: string }>(`select conversation_id as conversationId, message_id as id
      from conversation_messages where ${notices.map((notice) => `(conversation_id = ${quote(notice.conversationId)} and message_id = ${quote(notice.id)})`).join(" or ")};`);
    return new Set(rows.map((row) => `${row.conversationId}\n${row.id}`));
  }

  /** The members of a project's chats not archived, by chat (newest chat
   *  first): who the User may subscribe to its tasks. */
  async projectMembers(project: string): Promise<TaskProjectMember[]> {
    const rows = await this.store.query<{ id: string; title: string | null; participantsJson: string | null }>(`select id, title,
      json_extract(coalesce(nullif(body_json, ''), payload_json), '$.metadata.participants') as participantsJson from conversations
      where kind = 'chat' and trim(coalesce(repo_path, '')) = ${quote(project)}
      and coalesce(json_extract(coalesce(nullif(body_json, ''), payload_json), '$.metadata.archived'), 0) != 1
      order by updated_at desc limit 200;`);
    const members: TaskProjectMember[] = [];
    for (const row of rows) {
      let participants: unknown[] = [];
      try {
        const parsed = row.participantsJson ? JSON.parse(row.participantsJson) as unknown : [];
        if (Array.isArray(parsed)) participants = parsed;
      } catch {
        participants = [];
      }
      for (const participant of participants as Array<{ id?: unknown; handle?: unknown }>) {
        if (typeof participant?.id !== "string" || typeof participant.handle !== "string") continue;
        members.push({ conversationId: row.id, chatTitle: row.title ?? "", participantId: participant.id, handle: normalizeHandle(participant.handle) });
      }
    }
    return members.slice(0, 1_000);
  }

  /** The main session of a chat, if it has one (shared mainSessionParticipantId). */
  private async mainSessionOf(conversationId: string): Promise<string | undefined> {
    const chat = await this.chatOf(conversationId);
    const rows = await this.store.query<{ mainId: string | null }>(`select json_extract(coalesce(nullif(body_json, ''), payload_json), '$.metadata.mainSessionParticipantId')
      as mainId from conversations where id = ${quote(conversationId)};`);
    const id = rows[0]?.mainId ?? undefined;
    return id && chat?.participants.some((participant) => participant.id === id) ? id : undefined;
  }

  private async chatTitle(conversationId: string): Promise<string | undefined> {
    const rows = await this.store.query<{ title: string | null }>(`select title from conversations where id = ${quote(conversationId)};`);
    return rows[0]?.title ?? undefined;
  }

  private async chatOf(conversationId: string): Promise<{ project: string; participants: ChatParticipant[]; archived: boolean } | undefined> {
    const rows = await this.store.query<{ kind: string; repoPath: string | null; participantsJson: string | null; archived: number | null }>(`select kind,
      repo_path as repoPath, json_extract(coalesce(nullif(body_json, ''), payload_json), '$.metadata.participants') as participantsJson,
      json_extract(coalesce(nullif(body_json, ''), payload_json), '$.metadata.archived') as archived from conversations where id = ${quote(conversationId)};`);
    const row = rows[0];
    if (!row || row.kind !== "chat") return undefined;
    let participants: ChatParticipant[] = [];
    try {
      const parsed = row.participantsJson ? JSON.parse(row.participantsJson) as unknown : [];
      if (Array.isArray(parsed)) participants = parsed as ChatParticipant[];
    } catch {
      participants = [];
    }
    return { project: (row.repoPath ?? "").trim(), participants, archived: Number(row.archived ?? 0) === 1 };
  }
}

/** The notice's words in the member's chat (and its prompt on a program from
 *  before notices, which gives it as an app event). */
export function noticeText(notice: TaskNotice, taskId: string): string {
  // A follower is told how to stop (the User, 2026-12-03).
  const why = notice.reason === "subscriber" ? `${taskNoticeWhy(notice.reason)} (app_tasks_subscribe with on: false stops it, or names other columns and comments)`
    : taskNoticeWhy(notice.reason);
  const where = notice.byThisChat ? " in this chat" : notice.byChatTitle ? ` in chat "${notice.byChatTitle}"` : "";
  if (notice.kind === "moved") {
    return `Task "${notice.taskTitle}" (${taskId}) is now in ${notice.column}, moved by ${notice.by}${where}; ${why}. Read it with app_tasks_read (taskId ${taskId}) if it changes anything for you.`;
  }
  return [
    `${notice.by}${where} commented on task "${notice.taskTitle}" (${taskId}, ${notice.column}); ${why}:`,
    "",
    ...(notice.body ? [notice.body, ""] : []),
    `If it needs an answer from you, answer under the task with app_tasks_comment (taskId ${taskId}); do not comment only to acknowledge. Your reply in this chat reaches nobody else.`
  ].join("\n");
}

function commentOf(row: CommentRow): TaskComment {
  const attached = rowFiles(row);
  return {
    id: row.id,
    taskId: row.taskId,
    seq: Number(row.seq),
    at: row.at,
    by: row.by,
    ...(row.conversationId ? { chat: { id: row.conversationId, ...(row.chatTitle ? { title: row.chatTitle } : {}) } } : {}),
    body: row.body,
    ...(attached ? { attached } : {}),
    ...(row.replyTo ? { replyTo: row.replyTo } : {}),
    chain: Number(row.chain),
    deliveries: deliveriesOf(row.deliveriesJson),
    ...(row.quiet ? { quiet: row.quiet } : {})
  };
}

function deliveriesOf(json: string | null | undefined): TaskDelivery[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed as TaskDelivery[] : [];
  } catch {
    return [];
  }
}

/** Whether a member is the task's assignee or does a part of it: told of
 *  every comment, it needs no following for the answers to its own. */
function worksOn(task: TaskRow, actor: Extract<TaskCommentActor, { kind: "member" }>): boolean {
  if (task.conversationId !== actor.conversationId) return false;
  return task.assigneeId === actor.participantId || rowMembers(task).some((member) => member.participantId === actor.participantId);
}

function isActor(actor: TaskCommentActor, recipient: { conversationId: string; participantId: string }): boolean {
  return actor.kind === "member" && actor.conversationId === recipient.conversationId && actor.participantId === recipient.participantId;
}

function normalizeHandle(handle: unknown): string {
  return typeof handle === "string" ? handle.trim().replace(/^@+/, "").toLowerCase() : "";
}

function invalid(message: string): { ok: false; error: TaskError } {
  return { ok: false, error: { code: "invalid_request", message } };
}
