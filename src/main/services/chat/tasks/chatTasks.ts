import { mainSessionParticipantId } from "../../../../shared/mainSession";
import { CHECKLIST_NOT_KEPT_NOTE } from "../../../../shared/taskChecklist";
import { openTaskCards } from "../../../../shared/taskCards";
import { PAPERS_ASK_NOTE, PAPERS_NOT_KEPT_NOTE } from "../../../../shared/taskPapers";
import { TASK_WAITS_NOTE, backgroundOnTask, chatTaskWork, turnTaskIds } from "../../../../shared/taskLive";
import {
  TASK_APP_ACTOR, taskTypeRefusal, workColumn, type HubTasksRequest, type TaskAssignee, type TaskBoard, type TaskChangesValue, type TaskListValue, type TaskRecord, type TaskResult, type TaskSummary
} from "../../../../shared/tasks";

/** How long a resume waits for the board's word on its tasks. */
const STILL_IN_WORK_WAIT_MS = 3000;
/** How long a member's turn waits for the board's word on the tasks it left
 *  In progress (its turn is not held up longer for a reminder). */
const LEFT_IN_WORK_WAIT_MS = 1500;
/** How long a Done move by the member that owns the running request is left
 *  to that member's own resume before the main session is told (the User's
 *  decision through @main, 2026-12-13: about 2-3 minutes; a member that goes
 *  on working must not hide a Done move). */
export const TASK_MOVE_GRACE_MS = 150_000;
/** Tasks named in one reminder, at most. */
const LEFT_IN_WORK_SHOWN = 5;
import type { ChatMessage, ChatParticipant, ChatParticipantRequestBatch, ChatParticipantRequestItem, Conversation } from "../../../../shared/types";
import type { TaskServerAccess } from "../../taskTools";
import { chatParticipants } from "../members/identity";
import { delegationTurnGroup } from "../requests/delegationGroups";
import { createChatMessage } from "../store/messages";
import { runMemberWake } from "../turns/memberWakes";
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
  /** A new task's description: what and why in a few lines, the main
   *  session's own (the brief stays in the member's chat; the User,
   *  2026-12-03). */
  description: string;
  type?: string;
  priority?: string;
  /** Its checklist's items: a new task's, or those a rework adds. */
  checklist?: string[];
  /** Papers to attach to it (artifactId). */
  papers?: string[];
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
  private onCards?: () => void;
  /** Moves this run of the app is telling the main session about. */
  private readonly waking = new Set<string>();
  /** A Done move left to its resume for a while: the timer per move
   *  (`taskId:columnSeq`), cancelled when the resume carries the line. */
  private readonly graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** TASK_MOVE_GRACE_MS; a test shortens it. */
  moveGraceMs = TASK_MOVE_GRACE_MS;

  constructor(
    private readonly chat: Pick<ChatModules, "activeRuns" | "appQuit" | "backgroundTasks" | "participantRequests" | "pendingReplies" | "store" | "turnQueue">,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "onReviewProgress">
  ) {}

  /** `onChanged`: told after a task was made or given again here. `onCards`:
   *  a card that blocks a task was raised, answered or closed on the User's
   *  server, by any device. */
  setAccess(access: () => TaskServerAccess | undefined, onChanged?: () => void, onCards?: () => void): void {
    this.access = access;
    this.onChanged = onChanged;
    this.onCards = onCards;
  }

  cardsMoved(): void {
    this.onCards?.();
  }

  /** One request to the server's tasks; none while there is no way to them. */
  async request<T>(request: HubTasksRequest): Promise<TaskResult<T> | undefined> {
    return this.server()?.tasks<T>(request);
  }

  private server(): TaskServerAccess | undefined {
    try {
      return this.access?.();
    } catch {
      return undefined;
    }
  }

  /** Why a delegation cannot be taken as a task: a new task needs a
   *  description and one of its board's types. Read before anything is done;
   *  nothing with no server linked (no task is made), and no type refused
   *  when the server cannot say (it checks the type itself as the task is made). */
  async typeRefusal(task: { conversationId: string; mainId: string; type?: string; rework: boolean; description?: string }): Promise<string | undefined> {
    if (task.rework && !task.type) return undefined;
    const server = this.server();
    if (!server) return undefined;
    // A new task's description is the main session's few lines (the User,
    // 2026-12-03): asked for wherever a task will be made.
    if (!task.rework && !task.description) {
      return "A new task on the board needs a description: what and why in 2 to 3 lines (the full brief goes in task). For a question or a one-off check, pass onBoard false.";
    }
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
    const work = workColumn(read.value.board);
    if (!work) return new Map();
    // A task split among members stays at work while one of them works on
    // its part (or waits for an answer on it): the main session leading it
    // moves it once none does.
    return new Map(read.value.tasks.filter((task) => taskIds.includes(task.id) && task.column === work.id &&
      !(task.members ?? []).some((member) => member.column === work.id || member.heldForAnswer === true))
      .map((task) => [task.id, task.labels?.column ?? work.name]));
  }

  /** Whether background work its member's turn on this request started
   *  still runs (one of an older runtime, which does not say which turn
   *  started it, too): its task is being worked on (the User, 2026-12-02:
   *  background work alone keeps it In progress), so nobody is asked to
   *  move it. */
  backgroundWorkOn(conversationId: string, item: Pick<ChatParticipantRequestItem, "targetParticipantId" | "replyMessageId" | "earlierReplyMessageIds" | "followUpReplyMessageIds">): boolean {
    const running = this.chat.backgroundTasks.backgroundTasksForConversation(conversationId)[item.targetParticipantId] ?? [];
    if (!running.length) return false;
    const replies = new Set([item.replyMessageId, ...(item.earlierReplyMessageIds ?? []), ...(item.followUpReplyMessageIds ?? [])]);
    return running.some((task) => !task.messageId || replies.has(task.messageId));
  }

  /** The tasks of a member still in its board's work column (In progress)
   *  though its turns on them ended, for the app's note on its next turn
   *  (the User, 2026-12-02: the main session is reminded, and so is the
   *  assignee): not the tasks the turn takes up now. Read only for a member
   *  that has had a task in this chat; nothing when the server does not
   *  answer at once. */
  async leftInWork(conversation: Pick<Conversation, "id" | "metadata" | "messages">, participantId: string, triggerMessageId: string,
    turn: { combinedTriggers?: readonly Pick<ChatMessage, "id">[]; participantRequestBatchId?: string } = {}): Promise<string | undefined> {
    // A reminder never holds up or fails the turn.
    try {
      return await this.readLeftInWork(conversation, participantId, turnTaskIds(conversation, participantId, {
        triggerMessageId,
        ...(turn.combinedTriggers?.length ? { combinedRequestMessageIds: turn.combinedTriggers.map((message) => message.id) } : {}),
        ...(turn.participantRequestBatchId ? { participantRequestBatchId: turn.participantRequestBatchId } : {})
      }));
    } catch {
      return undefined;
    }
  }

  private async readLeftInWork(conversation: Pick<Conversation, "id" | "metadata" | "messages">, participantId: string, currentTaskIds: readonly string[]): Promise<string | undefined> {
    const hadTask = conversation.messages.some((message) => message.metadata?.participantRequest?.items.some((item) =>
      item.taskId && item.targetParticipantId === participantId && !currentTaskIds.includes(item.taskId)));
    if (!hadTask) return undefined;
    const server = this.server();
    if (!server) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), LEFT_IN_WORK_WAIT_MS);
      timer.unref?.();
    });
    const read = await Promise.race([
      server.tasks<TaskListValue>({ action: "list", conversationId: conversation.id, participantId, chat: conversation.id, assignee: participantId, doneLimit: 0 })
        .catch(() => undefined),
      timeout
    ]).finally(() => clearTimeout(timer));
    if (!read?.ok || !read.value.board?.columns?.length || !Array.isArray(read.value.tasks)) return undefined;
    const work = workColumn(read.value.board);
    if (!work) return undefined;
    // Not one its background work still runs on: that is work going on.
    const background = this.chat.backgroundTasks.backgroundTasksForConversation(conversation.id)[participantId] ?? [];
    const taskWork = background.length ? chatTaskWork(conversation) : undefined;
    const idle = (task: TaskSummary, live: TaskSummary["live"]): boolean => !currentTaskIds.includes(task.id) && live?.state !== "background" &&
      !(taskWork && backgroundOnTask(taskWork, background, task.id).length);
    // Its own tasks, not those whose members still work on their parts (it
    // leads them), and its parts of tasks others lead.
    const left = read.value.tasks.filter((task) => task.column === work.id && task.assignee?.participantId === participantId && idle(task, task.live) &&
      !(task.members ?? []).some((member) => member.column === work.id || member.heldForAnswer === true));
    const parts = read.value.tasks.filter((task) => task.assignee?.participantId !== participantId && (task.members ?? []).some((member) =>
      member.participantId === participantId && member.column === work.id && idle(task, member.live)));
    if (!left.length && !parts.length) return undefined;
    return [
      left.length ? leftInWorkNote(left.slice(0, LEFT_IN_WORK_SHOWN), work.name) : "",
      parts.length ? partsLeftInWorkNote(parts.slice(0, LEFT_IN_WORK_SHOWN), work.name) : ""
    ].filter(Boolean).join("\n");
  }

  /** The task of a delegation, made (or given again for rework) on the
   *  User's server: a new one in the backlog, a task given again where it
   *  stands; its assignee moves it to In progress as it takes it up (the
   *  User, 2026-12-02: "the member takes the task and moves it to In
   *  progress itself"). A task given again to another member than its
   *  assignee is split: the main session leads it as its assignee, each
   *  member does its part (addMember; the User, 2026-12-03). A server that
   *  cannot take it leaves the delegation as it is: the answer says so. */
  async delegated(task: DelegatedTask): Promise<Record<string, unknown>> {
    const server = this.server();
    if (!server) return { taskError: "This device is not linked to your server, so no task was put on the board." };
    const member = { conversationId: task.conversationId, participantId: task.mainId };
    // The type was checked before (typeRefusal); a priority the board does
    // not have, items the task's checklist cannot take (a rework's past its
    // limit) or papers it cannot, are left out on a next try. A rework adds
    // only the items and papers the task does not have yet (the server's add).
    const take = { priority: Boolean(task.priority), checklist: Boolean(task.checklist?.length), papers: Boolean(task.papers?.length) };
    const send = (): Promise<TaskResult<TaskRecord>> => {
      const asked = {
        ...(task.type ? { type: task.type } : {}), ...(take.priority ? { priority: task.priority } : {}),
        ...(take.checklist ? { checklist: { add: task.checklist } } : {}), ...(take.papers ? { addPapers: task.papers } : {})
      };
      return task.rework
        ? server.tasks<TaskRecord>({
          action: "update", ...member, requestId: task.requestId, taskId: task.taskId, addMember: task.assignee,
          historyNote: `Given to @${task.assignee.handle}: ${task.title}`, ...asked
        })
        : server.tasks<TaskRecord>({
          action: "create", ...member, requestId: task.requestId, id: task.taskId, title: task.title, notes: task.description, assignee: task.assignee, ...asked
        });
    };
    let result = await send();
    // A new task the server did not confirm may be there all the same: read
    // before it is taken for one that was not made.
    if (!result.ok && result.error.code === "server_unavailable" && !task.rework) {
      const read = await server.tasks<TaskRecord>({ action: "read", ...member, taskId: task.taskId });
      if (read.ok) result = read;
    }
    const notes: string[] = [];
    while (!result.ok && result.error.code === "invalid_request") {
      if (take.priority && /no priority/.test(result.error.message)) {
        // A priority the board does not have: the task is made without it.
        notes.push(`${result.error.message} The task was put on the board without it; set it with app_tasks_update.`);
        take.priority = false;
      } else if (take.papers && /\bpapers?\b/i.test(result.error.message)) {
        // Before the checklist: a refused paper may be called one.
        notes.push(`${result.error.message} The task was ${task.rework ? "given again" : "put on the board"} without these papers; attach them with app_tasks_update (addPapers).`);
        take.papers = false;
      } else if (take.checklist && /checklist/i.test(result.error.message)) {
        // A rework's items the task cannot take: it is given again without them.
        notes.push(task.rework
          ? `${result.error.message} The task was given again without these checklist items: it keeps the ones it has.`
          : `${result.error.message} The task was put on the board without these checklist items; add them with app_tasks_update.`);
        take.checklist = false;
      } else break;
      result = await send();
    }
    // A server from before checklists or papers takes the task and leaves them out.
    if (result.ok && take.checklist && result.value.checklist === undefined) notes.push(CHECKLIST_NOT_KEPT_NOTE);
    if (result.ok && take.papers && result.value.papers === undefined) notes.push(PAPERS_NOT_KEPT_NOTE);
    if (result.ok && take.papers && openTaskCards(result.value).some((card) => card.paper)) notes.push(PAPERS_ASK_NOTE);
    const note = notes.join(" ") || undefined;
    if (!result.ok) {
      void this.deps.debugLogs.write("chat.tasks.delegated-failed", { conversationId: task.conversationId, code: result.error.code });
      // A task given again is on the board all the same, unless the server
      // said it has none: its member is still told of it (taskOnBoard).
      return task.rework
        ? { taskError: `${result.error.message} The task was not given again on the board.`, ...(result.error.code !== "not_found" ? { taskOnBoard: true } : {}) }
        : { taskError: `${result.error.message} The member got its task; the board does not show it.` };
    }
    // A server from before split tasks ignores addMember: the task is given
    // again as it was then, to the member as its assignee.
    const takes = (value: TaskRecord): boolean => value.assignee?.participantId === task.assignee.participantId
      || Boolean(value.members?.some((item) => item.participantId === task.assignee.participantId));
    if (task.rework && !takes(result.value)) {
      const again = await server.tasks<TaskRecord>({ action: "update", ...member, requestId: `${task.requestId}:assignee`, taskId: task.taskId,
        assignee: task.assignee, historyNote: `Given again to @${task.assignee.handle}: ${task.title}` });
      if (!again.ok) return { taskError: `${again.error.message} The task was not given again on the board.`, taskOnBoard: true };
      result = again;
    }
    try {
      this.onChanged?.();
    } catch {
      // An observer never changes the delegation's answer.
    }
    // Given to a member while someone else is its assignee: the task is
    // split, and that member works on its part (the server decides).
    const part = result.value.assignee?.participantId !== task.assignee.participantId
      && Boolean(result.value.members?.some((member) => member.participantId === task.assignee.participantId));
    return {
      taskId: result.value.id,
      task: {
        column: result.value.labels.column, ...(result.value.labels.type ? { type: result.value.labels.type } : {}), version: result.value.version,
        ...(part ? { members: result.value.members?.length } : {}),
        ...(result.value.checklistProgress ? { checklist: `${result.value.checklistProgress.done}/${result.value.checklistProgress.total} done` } : {})
      },
      ...(part ? { taskPart: true } : {}),
      ...(note ? { taskNote: note } : {})
    };
  }

  /** Tasks the User's server reports changed after a place (the computer
   *  only reads them): each that got to a blocked or done column after it,
   *  moved by someone other than its chat's main session, is told to it;
   *  not one the app put in Blocked while its member waits for an answer
   *  (taskWaits): the member's card wakes the main session itself; nor one
   *  blocked with cards, which the server tells it of (hub/taskCards). A
   *  failure's card wakes it as the move always did. */
  async tasksChanged(changes: TaskChangesValue, after: number): Promise<void> {
    for (const task of changes.tasks) {
      if (task.columnSeq <= after || !task.conversationId) continue;
      if (task.labels.columnKind !== "blocked" && task.labels.columnKind !== "done") continue;
      if (task.columnNote === TASK_WAITS_NOTE && task.movedBy === TASK_APP_ACTOR) continue;
      if (openTaskCards(task).some((card) => card.kind !== "failure")) continue;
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
    // A handle names a member of this chat only where the move came from it;
    // a server that does not say so is taken at its word for the main session.
    const movedBy = (participant: ChatParticipant) => task.movedBy === `@${participant.handle.toLowerCase()}`;
    if (!main || (movedBy(main) && (task.movedIn ?? conversation.id) === conversation.id)) return;
    const mover = task.movedIn === conversation.id ? chatParticipants(conversation).find(movedBy) : undefined;
    this.waking.add(key);
    const column = task.labels.column ?? "a closed column";
    const trigger = await this.chat.store.withChatMutation(conversation, async () => {
      if (conversation.messages.some((message) => message.metadata?.taskWake?.taskId === task.id && message.metadata.taskWake.columnSeq === task.columnSeq)) return undefined;
      const line = createChatMessage("system", taskWakeText(task, column), undefined, {
        taskWake: { taskId: task.id, columnSeq: task.columnSeq, column, movedBy: task.movedBy }, ...(mover ? { fromMemberIds: [mover.id] } : {})
      });
      conversation.messages.push(line);
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
      return line;
    });
    if (!trigger) return;
    // A resume of the task's request that is about to go out carries the
    // line (delegationGroupResumeText), and so does one a Done move by the
    // request's own member waits for a while: the main session is not woken
    // twice for one move. A member still at work whose task is Blocked, or
    // that another one moved, is not waited for: its resume comes when its
    // whole turn ends, which may be hours (the User, 2026-12-13).
    const resume = taskResume(conversation, main.id, task);
    void this.deps.debugLogs.write("chat.tasks.reached", { conversationId: conversation.id, taskId: task.id, columnKind: task.labels.columnKind, resume });
    if (resume === "due") return;
    if (resume === "late") {
      this.holdForResume(key, conversation.id, main.id, task, trigger.id);
      return;
    }
    void runMemberWake(this.chat, this.deps, conversation, main, trigger).catch(() => undefined);
  }

  /** The resume of a task's request carried its move's line: the main
   *  session needs no wake of its own for it. */
  resumeCarried(taskIds: readonly string[]): void {
    for (const [key, timer] of this.graceTimers) {
      if (!taskIds.some((id) => key.startsWith(`${id}:`))) continue;
      clearTimeout(timer);
      this.graceTimers.delete(key);
    }
  }

  private holdForResume(key: string, conversationId: string, mainId: string, task: TaskSummary, triggerId: string): void {
    const timer = setTimeout(() => {
      this.graceTimers.delete(key);
      void this.graceEnded(conversationId, mainId, task, triggerId).catch((error: unknown) => {
        void this.deps.debugLogs.write("chat.tasks.wake-error", { taskId: task.id, message: error instanceof Error ? error.message.slice(0, 200) : String(error) });
      });
    }, this.moveGraceMs);
    timer.unref?.();
    this.graceTimers.set(key, timer);
  }

  /** The member did not answer within the grace: the main session is told
   *  now, unless its resume is about to go out after all. */
  private async graceEnded(conversationId: string, mainId: string, task: TaskSummary, triggerId: string): Promise<void> {
    if (this.chat.appQuit.quitting) return;
    const conversation = await this.chat.store.requireChat(conversationId).catch(() => undefined);
    if (!conversation || conversation.kind !== "chat" || conversation.metadata.archived === true) return;
    const main = chatParticipants(conversation).find((participant) => participant.id === mainId);
    const trigger = conversation.messages.find((message) => message.id === triggerId);
    if (!main || !trigger) return;
    const resume = taskResume(conversation, mainId, task);
    void this.deps.debugLogs.write("chat.tasks.grace-ended", { conversationId, taskId: task.id, resume });
    if (resume === "due") return;
    await runMemberWake(this.chat, this.deps, conversation, main, trigger);
  }
}

/** The app's note to an assignee whose tasks still stand in the work column
 *  though its turns on them ended. */
export function leftInWorkNote(tasks: ReadonlyArray<Pick<TaskSummary, "id" | "title">>, column: string): string {
  const named = tasks.map((task) => `${task.id} "${task.title}"`).join(", ");
  const one = tasks.length === 1;
  return `${one ? "Your task" : "Your tasks"} ${named} ${one ? "is" : "are"} still in ${column} on the board, though your turn on ${one ? "it" : "them"} ended. ${column} means you are working on it right now: unless this message is about ${one ? "it" : "them"}, move ${one ? "it" : "each"} with app_tasks_update to where the work stands (In review when you handed it back, Paused when you switched to other work, Done when nothing is left), or block it with app_tasks_block when it waits for an answer.`;
}

/** The app's note to a member whose parts of tasks others lead still stand
 *  in the work column though its turns on them ended. */
export function partsLeftInWorkNote(tasks: ReadonlyArray<Pick<TaskSummary, "id" | "title">>, column: string): string {
  const named = tasks.map((task) => `${task.id} "${task.title}"`).join(", ");
  const one = tasks.length === 1;
  return `Your ${one ? "part" : "parts"} of ${one ? "task" : "tasks"} ${named} ${one ? "is" : "are"} still in ${column}, though your turn on ${one ? "it" : "them"} ended. Unless this message is about ${one ? "it" : "them"}, move ${one ? "it" : "each"} with app_tasks_update (column moves your part, not the task) to where your part stands: Done when nothing is left of it, Paused when you switched to other work; or block it with app_tasks_block when it waits for an answer.`;
}

/** What the main session reads when a task got to a blocked or done column. */
export function taskWakeText(task: Pick<TaskSummary, "id" | "title" | "movedBy"> & Partial<Pick<TaskSummary, "columnNote" | "cards" | "conversationId" | "movedIn">>, column: string): string {
  // Another chat's main session is "@main" too.
  const mover = `${task.movedBy}${task.movedIn && task.movedIn !== task.conversationId ? " of another chat" : ""}`;
  if (task.cards?.some((card) => card.kind === "failure" && card.state === "open")) {
    return `Task "${task.title}" (${task.id}) is now in ${column}, moved by ${mover}: User has a card with the reason and Continue. There is nothing to do, and nothing to ask her.`;
  }
  return [
    // The app moved it (its assignee could not): why.
    `Task "${task.title}" is now in ${column}, moved by ${mover}${task.columnNote ? ` (${task.columnNote})` : ""}.`,
    `Read it with app_tasks_read (taskId ${task.id}) if it changes anything for you; otherwise there is nothing to do.`
  ].join("\n");
}

/** Whether the main session's resume for a task's latest request carries
 *  the move's line (taskMoveNote), so no wake of its own is needed:
 *  - "due": the member's reply is in and the resume is about to go out;
 *  - "late": the member is still at work, and a Done move by the member
 *    itself (it is finishing) is left to its resume for a grace period;
 *  - "none": no resume to wait for, or it comes when the member's whole turn
 *    ends, which may be hours, so a Blocked move (the member waits for
 *    someone) or another one's move wakes the main session at once (the
 *    User, 2026-12-13: a Blocked move sat unseen for eight minutes behind a
 *    request still running).
 *  A resume that already went out was written before this move's line
 *  existed, so it told nothing of it: an item still "answered" after its
 *  batch resumed the main session (QA 2026-12-02) is "none". */
export function taskResume(conversation: Conversation, mainId: string, task: Pick<TaskSummary, "id"> & Partial<Pick<TaskSummary, "movedBy" | "labels">>): "due" | "late" | "none" {
  let latest: { message: ChatMessage; batch: ChatParticipantRequestBatch; item: ChatParticipantRequestItem } | undefined;
  for (const message of conversation.messages) {
    const batch = message.metadata?.participantRequest;
    if (!batch || batch.requesterParticipantId !== mainId) continue;
    const item = batch.items.find((candidate) => candidate.taskId === task.id);
    if (item) latest = { message, batch, item };
  }
  if (!latest) return "none";
  const { message: requestMessage, batch, item } = latest;
  const resumes = batch.resumeRequester && !batch.completedInToolCall && !batch.requesterResumeEnded && !batch.autoResumeMessageId;
  if (!resumes || !RESUME_DUE.has(item.status)) return "none";
  // Its reply is in and no other task of its turn is still at work: the
  // resume goes out now. One that is waits for all of them (hours maybe),
  // so this one is judged as if its own turn went on.
  const othersAtWork = delegationTurnGroup(conversation, requestMessage, batch).some((entry) => entry.batch.items
    .some((other) => other !== item && (other.status === "running" || other.status === "pending_approval")));
  if ((item.status === "answered" || item.status === "resuming_requester") && !othersAtWork) return "due";
  // Its turn goes on.
  return task.labels?.columnKind === "done" && task.movedBy?.toLowerCase() === `@${item.targetHandle.toLowerCase()}` ? "late" : "none";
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
