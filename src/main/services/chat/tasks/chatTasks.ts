import { randomUUID } from "node:crypto";
import { mainSessionParticipantId } from "../../../../shared/mainSession";
import {
  firstOpenColumn, taskTypeRefusal, type TaskAssignee, type TaskBoard, type TaskChangesValue, type TaskListValue, type TaskRecord, type TaskResult, type TaskSummary
} from "../../../../shared/tasks";

/** How long a resume waits for the board's word on its tasks. */
const STILL_IN_WORK_WAIT_MS = 3000;
import type { ChatMessage, ChatParticipant, ChatParticipantRequestBatch, ChatParticipantRequestItem, Conversation } from "../../../../shared/types";
import type { TaskServerAccess } from "../../taskTools";
import { chatParticipants } from "../members/identity";
import { createChatMessage } from "../store/messages";
import { emitChatRunFailure } from "../turns/replyMessages";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** Request statuses whose requester is still to be resumed. */
const RESUME_DUE = new Set<ChatParticipantRequestItem["status"]>(["pending_approval", "running", "answered", "resuming_requester"]);

export interface DelegatedTask {
  conversationId: string;
  /** The main session, which gives the task. */
  mainId: string;
  /** The task's id; its member request names it once the server has it. */
  taskId: string;
  /** Rework: the task exists already and is given again. */
  rework: boolean;
  title: string;
  brief: string;
  type?: string;
  priority?: string;
  assignee: TaskAssignee;
  requestId: string;
}

/**
 * Tasks on the board as the chats see them (shared/tasks.ts): the task a
 * delegation makes, and the main session told when someone else blocks or
 * closes one of its chat's tasks (once per move, folded into a resume of
 * that task's request that is due anyway).
 */
export class ChatTasks {
  private access?: () => TaskServerAccess | undefined;
  private onChanged?: () => void;
  /** Moves this run of the app is telling the main session about. */
  private readonly waking = new Set<string>();

  constructor(
    private readonly chat: Pick<ChatModules, "activeRuns" | "appQuit" | "participantRequests" | "pendingReplies" | "store" | "turnQueue">,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "onReviewProgress">
  ) {}

  /** `onChanged`: told after a task was made or given again here. */
  setAccess(access: () => TaskServerAccess | undefined, onChanged?: () => void): void {
    this.access = access;
    this.onChanged = onChanged;
  }

  private server(): TaskServerAccess | undefined {
    try {
      return this.access?.();
    } catch {
      return undefined;
    }
  }

  /** Why a delegation's type cannot be taken (a new task needs one of its
   *  board's), read before anything is done; nothing when the server cannot
   *  say (it checks the type itself as the task is made). */
  async typeRefusal(task: { conversationId: string; mainId: string; type?: string; rework: boolean }): Promise<string | undefined> {
    if (task.rework && !task.type) return undefined;
    const server = this.server();
    if (!server) return undefined;
    const read = await server.tasks<TaskBoard>({ action: "board", conversationId: task.conversationId, participantId: task.mainId }).catch(() => undefined);
    return read?.ok && Array.isArray(read.value.types) ? taskTypeRefusal(read.value, task.type, !task.rework) : undefined;
  }

  /** Of these tasks of a chat, those still in their board's work column,
   *  with its name: a request answered while its task stands there is
   *  finished work nobody moved (the User, 2026-12-02), and the main
   *  session's resume asks it to move the task. Nothing when the server
   *  does not answer at once: the app does not guess. */
  async stillInWork(conversationId: string, mainId: string, taskIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const server = this.server();
    if (!server || taskIds.length === 0) return new Map();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), STILL_IN_WORK_WAIT_MS);
      timer.unref?.();
    });
    const read = await Promise.race([
      server.tasks<TaskListValue>({ action: "list", conversationId, participantId: mainId, chat: conversationId, doneLimit: 0 }).catch(() => undefined),
      timeout
    ]).finally(() => clearTimeout(timer));
    if (!read?.ok || !read.value.board?.columns?.length || !Array.isArray(read.value.tasks)) return new Map();
    const work = firstOpenColumn(read.value.board);
    return new Map(read.value.tasks.filter((task) => taskIds.includes(task.id) && task.column === work.id && work.kind === "open")
      .map((task) => [task.id, task.labels?.column ?? work.name]));
  }

  /** The task of a delegation, made (or given again for rework) on the
   *  User's server. A server that cannot take it leaves the delegation as
   *  it is: the answer says so. */
  async delegated(task: DelegatedTask): Promise<Record<string, unknown>> {
    const server = this.server();
    if (!server) return { taskError: "This device is not linked to your server, so no task was put on the board." };
    const member = { conversationId: task.conversationId, participantId: task.mainId };
    // The type was checked before (typeRefusal); a priority the board does
    // not have is left out on a second try.
    const send = (withPriority: boolean): Promise<TaskResult<TaskRecord>> => task.rework
      ? server.tasks<TaskRecord>({
        action: "update", ...member, requestId: task.requestId, taskId: task.taskId, startOpen: true, assignee: task.assignee,
        historyNote: `Given again to @${task.assignee.handle}: ${task.title}`,
        ...(task.type ? { type: task.type } : {}), ...(withPriority && task.priority ? { priority: task.priority } : {})
      })
      : server.tasks<TaskRecord>({
        action: "create", ...member, requestId: task.requestId, id: task.taskId, title: task.title, notes: task.brief, startOpen: true,
        assignee: task.assignee, ...(task.type ? { type: task.type } : {}), ...(withPriority && task.priority ? { priority: task.priority } : {})
      });
    let result = await send(true);
    // A new task the server did not confirm may be there all the same: read
    // before it is taken for one that was not made.
    if (!result.ok && result.error.code === "server_unavailable" && !task.rework) {
      const read = await server.tasks<TaskRecord>({ action: "read", ...member, taskId: task.taskId });
      if (read.ok) result = read;
    }
    let note: string | undefined;
    // A priority the board does not have: the task is made without it.
    if (!result.ok && result.error.code === "invalid_request" && task.priority && /no priority/.test(result.error.message)) {
      note = `${result.error.message} The task was put on the board without it; set it with app_tasks_update.`;
      result = await send(false);
    }
    if (!result.ok) {
      void this.deps.debugLogs.write("chat.tasks.delegated-failed", { conversationId: task.conversationId, code: result.error.code });
      // A task given again is on the board all the same, unless the server
      // said it has none: its member is still told of it (taskOnBoard).
      return task.rework
        ? { taskError: `${result.error.message} The task was not given again on the board.`, ...(result.error.code !== "not_found" ? { taskOnBoard: true } : {}) }
        : { taskError: `${result.error.message} The member got its task; the board does not show it.` };
    }
    try {
      this.onChanged?.();
    } catch {
      // An observer never changes the delegation's answer.
    }
    return {
      taskId: result.value.id,
      task: { column: result.value.labels.column, ...(result.value.labels.type ? { type: result.value.labels.type } : {}), version: result.value.version },
      ...(note ? { taskNote: note } : {})
    };
  }

  /** Tasks the User's server reports changed after a place (the computer
   *  only reads them): each that got to a blocked or done column after it,
   *  moved by someone other than its chat's main session, is told to it. */
  async tasksChanged(changes: TaskChangesValue, after: number): Promise<void> {
    for (const task of changes.tasks) {
      if (task.columnSeq <= after || !task.conversationId) continue;
      if (task.labels.columnKind !== "blocked" && task.labels.columnKind !== "done") continue;
      await this.taskReached(task).catch((error: unknown) => {
        void this.deps.debugLogs.write("chat.tasks.wake-error", { taskId: task.id, message: error instanceof Error ? error.message.slice(0, 200) : String(error) });
      });
    }
  }

  private async taskReached(task: TaskSummary): Promise<void> {
    const key = `${task.id}:${task.columnSeq}`;
    if (this.waking.has(key) || this.chat.appQuit.quitting) return;
    const conversation = await this.chat.store.requireChat(task.conversationId as string).catch(() => undefined);
    if (!conversation || conversation.kind !== "chat" || conversation.metadata.archived === true) return;
    const mainId = mainSessionParticipantId(conversation.metadata);
    const main = mainId ? chatParticipants(conversation).find((participant) => participant.id === mainId) : undefined;
    if (!main || task.movedBy === `@${main.handle.toLowerCase()}`) return;
    this.waking.add(key);
    const column = task.labels.column ?? "a closed column";
    const trigger = await this.chat.store.withChatMutation(conversation, async () => {
      if (conversation.messages.some((message) => message.metadata?.taskWake?.taskId === task.id && message.metadata.taskWake.columnSeq === task.columnSeq)) return undefined;
      const line = createChatMessage("system", taskWakeText(task, column), undefined, {
        taskWake: { taskId: task.id, columnSeq: task.columnSeq, column, movedBy: task.movedBy }
      });
      conversation.messages.push(line);
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
      return line;
    });
    if (!trigger) return;
    // A resume of the task's request is still due (its member is still at
    // it): it carries the line (delegationGroupResumeText); the main session
    // is not woken twice for one move.
    const resume = taskResume(conversation, main.id, task);
    void this.deps.debugLogs.write("chat.tasks.reached", { conversationId: conversation.id, taskId: task.id, columnKind: task.labels.columnKind, resume });
    if (resume !== "none") return;
    void this.runMainTurn(conversation, main, trigger).catch(() => undefined);
  }

  private async runMainTurn(conversation: Conversation, main: ChatParticipant, trigger: ChatMessage): Promise<void> {
    const runId = randomUUID();
    const controller = new AbortController();
    this.chat.activeRuns.registerTargetRun(runId, controller, { conversationId: conversation.id, participantId: main.id, participantHandle: main.handle });
    let begun = false;
    try {
      await this.chat.activeRuns.beginChatRun(conversation, runId, [main.id]);
      begun = true;
      const replies = await this.chat.turnQueue.runParticipantTurnSerialized(conversation, main, trigger, runId, controller.signal, this.deps.onReviewProgress, {
        continuation: true,
        warnings: []
      });
      if (replies.length === 0) return;
      const toRun = await this.chat.store.withChatMutation(conversation, async () => {
        const deferred = await this.chat.pendingReplies.appendParticipantTurnMessages(conversation, main, replies);
        conversation.updatedAt = new Date().toISOString();
        this.chat.store.queueSnapshot(conversation);
        return deferred;
      });
      this.chat.participantRequests.startDeferredParticipantRequestRunners(conversation.id, toRun);
    } catch (error) {
      if (!controller.signal.aborted && !this.chat.appQuit.quitting) emitChatRunFailure(runId, this.deps.onReviewProgress, error);
      throw error;
    } finally {
      if (begun) await this.chat.activeRuns.endChatRun(conversation, runId);
      this.chat.activeRuns.unregisterTargetRun(runId, controller);
    }
  }
}

/** What the main session reads when a task got to a blocked or done column. */
export function taskWakeText(task: Pick<TaskSummary, "id" | "title" | "movedBy">, column: string): string {
  return [
    `Task "${task.title}" is now in ${column}, moved by ${task.movedBy}.`,
    `Read it with app_tasks_read (taskId ${task.id}) if it changes anything for you; otherwise there is nothing to do.`
  ].join("\n");
}

/** Whether the main session's resume for a task's latest request is still
 *  due (it will carry the move's line, taskMoveNote) or not. A resume that
 *  already went out was written before this move's line existed, so it told
 *  nothing of it: an item still "answered" after its batch resumed the main
 *  session (QA 2026-12-02) is not due. */
export function taskResume(conversation: Conversation, mainId: string, task: Pick<TaskSummary, "id">): "due" | "none" {
  let latest: { batch: ChatParticipantRequestBatch; item: ChatParticipantRequestItem } | undefined;
  for (const message of conversation.messages) {
    const batch = message.metadata?.participantRequest;
    if (!batch || batch.requesterParticipantId !== mainId) continue;
    const item = batch.items.find((candidate) => candidate.taskId === task.id);
    if (item) latest = { batch, item };
  }
  if (!latest) return "none";
  const { batch, item } = latest;
  const resumes = batch.resumeRequester && !batch.completedInToolCall && !batch.requesterResumeEnded && !batch.autoResumeMessageId;
  return resumes && RESUME_DUE.has(item.status) ? "due" : "none";
}

/** Where a request's task went while its member worked on it, for the
 *  resume line: the latest move told to the main session after the request. */
export function taskMoveNote(conversation: Conversation, requestMessage: ChatMessage, item: ChatParticipantRequestItem): string {
  if (!item.taskId) return "";
  const at = conversation.messages.indexOf(requestMessage);
  let wake: NonNullable<ChatMessage["metadata"]>["taskWake"];
  for (const message of conversation.messages.slice(Math.max(0, at))) {
    if (message.metadata?.taskWake?.taskId === item.taskId) wake = message.metadata.taskWake;
  }
  return wake ? `; its task is now in ${wake.column} (moved by ${wake.movedBy})` : "";
}
