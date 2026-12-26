import { buildChatParticipantStatusMap } from "./chatRosterStatus";
import { isWaitingChoice } from "./chatActiveRuns";
import { approvalHoldsTurn, isWaitingMentionApproval, sessionsMemberActivity, sessionsTaskWaitsOn, type SessionsMemberActivity } from "./mainSessionView";
import { TASK_APP_ACTOR, type TaskColumnKind, type TaskLive, type TaskLiveState, type TaskMember, type TaskSummary } from "./tasks";
import { taskBlockOf, goesOnFrom, taskCardNoticeOf } from "./taskCards";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, Conversation } from "./types";
import { chatUserQuestionSet } from "./userQuestions";

/**
 * Which of its tasks a member's work belongs to, read from its chat: a turn
 * and the cards raised in it belong to the task of the member request the
 * turn answers. Work no request with a task asked for (a message from the
 * User) belongs to none, and shows on each of the member's tasks.
 */
export interface ChatTaskWork {
  /** The tasks each member's turn in progress works on (more than one when
   *  requests went out together in one turn), when its requests name any. */
  working: ReadonlyMap<string, readonly string[]>;
  /** Each member's cards waiting for the User: since when, and their tasks. */
  waiting: ReadonlyMap<string, ReadonlyArray<{ at: string; taskIds: readonly string[] }>>;
  /** Whom each member waits for on each of its tasks: its turn on the task's
   *  latest request ended waiting on requests it made (handles, no @). */
  waitsFor?: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
  /** The tasks of a member's reply (the one whose turn started a background
   *  task), by its id; none for a reply no request with a task asked for. */
  replyTasks?: (messageId: string) => readonly string[];
}

type WorkMessage = Pick<ChatMessage, "id" | "role" | "status" | "participantId" | "metadata">;

/** A member whose request another member's card was raised on, and the tasks
 *  it asked on: its work there waits on that card as well (the User,
 *  2026-12-07: a member waited for the main session's answer while the main
 *  session asked her, and the task showed no card to answer). */
interface TaskAsker {
  participantId: string;
  taskIds: string[];
}

/** A member's turn in progress, as its agent row reads it: its run id (""
 *  when it has none); undefined when no turn of its runs. */
type TurnOf = (participantId: string) => string | undefined;

/** How many requests up a member's own request is followed to the task it
 *  served (its question to another member, while it worked on the task). */
const MAX_REQUEST_STEPS = 4;

/** Requests by message id and batch id, and members' turns by run, to find
 *  what a turn or a card answers. */
export class RequestIndex {
  private readonly byMessage = new Map<string, WorkMessage>();
  private readonly byBatch = new Map<string, WorkMessage>();
  private readonly byRun = new Map<string, WorkMessage>();

  constructor(messages: readonly WorkMessage[]) {
    for (const message of messages) {
      const batch = message.metadata?.participantRequest;
      if (batch) {
        this.byMessage.set(message.id, message);
        this.byBatch.set(batch.id, message);
      }
      // The answer to a card that blocks a member's task starts it on that task (tasksIn).
      // So does the line that has it go on after a compaction of its own.
      if (taskCardNoticeOf(message)?.kind === "answer" || goesOnFrom(message)) this.byMessage.set(message.id, message);
      // A run's reply in progress (its posts and earlier parts share its id),
      // else its last part that says what it answers.
      const runId = message.role === "participant" ? message.metadata?.runId : undefined;
      if (typeof runId !== "string" || !runId) continue;
      const answers = Boolean(message.metadata?.parentMessageId || message.metadata?.sourceMessageId || message.metadata?.participantRequestBatchId ||
        message.metadata?.combinedRequestMessageIds?.length);
      const stored = this.byRun.get(runId);
      const storedAnswers = Boolean(stored?.metadata?.parentMessageId || stored?.metadata?.sourceMessageId || stored?.metadata?.participantRequestBatchId ||
        stored?.metadata?.combinedRequestMessageIds?.length);
      // The pending part that says what it answers wins; then any pending
      // part; then the last part that says what it answers.
      const rank = (pending: boolean, says: boolean): number => (pending ? 2 : 0) + (says ? 1 : 0);
      if (!stored || rank(message.status === "pending", answers) >= rank(stored.status === "pending", storedAnswers)) this.byRun.set(runId, message);
    }
  }

  /** The tasks a request gave a member; for the member's own request (it
   *  asked another member while at work), the tasks of what it served. */
  private tasksIn(request: WorkMessage | undefined, participantId: string | undefined, steps = 0): string[] {
    const answer = request && taskCardNoticeOf(request);
    if (answer) return answer.participantId === participantId ? [answer.taskId] : [];
    const from = request && goesOnFrom(request);
    if (from) return steps >= MAX_REQUEST_STEPS ? [] : this.tasksIn(this.byMessage.get(from), participantId, steps + 1);
    const batch = request?.metadata?.participantRequest;
    if (!batch || !participantId) return [];
    const own = batch.items.filter((item) => item.targetParticipantId === participantId && item.taskId).map((item) => item.taskId as string);
    if (own.length || batch.requesterParticipantId !== participantId || steps >= MAX_REQUEST_STEPS) return own;
    const served = [batch.servesRequestId, request?.metadata?.parentMessageId, request?.metadata?.sourceMessageId];
    return unique(served.flatMap((id) => typeof id === "string" ? this.tasksIn(this.byMessage.get(id), participantId, steps + 1) : []));
  }

  /** The tasks of a member's reply: those of the requests it answers (its
   *  trigger, the requests that went out with it, or, for a turn that goes
   *  on from one, such as after a compaction or a member's answer, the
   *  batch it carries). */
  ofReply(reply: Pick<ChatMessage, "participantId" | "metadata">): string[] {
    return unique(this.requestsOf(reply).flatMap((request) => this.tasksIn(request, reply.participantId)));
  }

  /** The requests a member's reply answers (ofReply). */
  private requestsOf(reply: Pick<ChatMessage, "metadata">): Array<WorkMessage | undefined> {
    const requests = [reply.metadata?.parentMessageId, reply.metadata?.sourceMessageId, ...(reply.metadata?.combinedRequestMessageIds ?? [])]
      .map((id) => typeof id === "string" ? this.byMessage.get(id) : undefined);
    const batchId = reply.metadata?.participantRequestBatchId;
    if (typeof batchId === "string") requests.push(this.byBatch.get(batchId));
    return requests;
  }

  /** For a member's card (a choice or a mention question) raised in its turn
   *  on other members' requests: those who wait on it (askers). */
  askersOfReply(reply: Pick<ChatMessage, "participantId" | "metadata">, turnOf: TurnOf): TaskAsker[] {
    return this.askers(this.requestsOf(reply), reply.participantId, turnOf);
  }

  /** For a card raised in a turn on other members' requests (askersOfReply):
   *  the requests of the turn it holds, and the one it names. */
  askersOfApproval(approval: Partial<Pick<ChatAppToolApproval, "requesterParticipantId" | "resumeContext">>, turnOf: TurnOf): TaskAsker[] {
    const turn = approval.resumeContext?.runId ? this.byRun.get(approval.resumeContext.runId) : undefined;
    const requests = turn && turn.participantId === approval.requesterParticipantId ? this.requestsOf(turn) : [];
    const batchId = approval.resumeContext?.participantRequestBatchId;
    const triggerId = approval.resumeContext?.triggerMessageId;
    requests.push(batchId ? this.byBatch.get(batchId) : undefined, triggerId ? this.byMessage.get(triggerId) : undefined);
    return this.askers(requests, approval.requesterParticipantId, turnOf);
  }

  /** The members waiting on these requests of a member, other than itself,
   *  with the tasks they asked on (the tasks of what they served): the
   *  request still at the member, its asker not resumed elsewhere, and its
   *  asker either held in the call that asked (resumeRequester false), as
   *  chatWorkWaitsForUser holds it, or with its turn over and the answers to
   *  resume it (an inline request's answers never do:
   *  autoResumeParticipantRequest). Followed up to those who asked them, in
   *  the turn that asked. */
  private askers(requests: ReadonlyArray<WorkMessage | undefined>, participantId: string | undefined, turnOf: TurnOf): TaskAsker[] {
    const byAsker = new Map<string, Set<string>>();
    const seen = new Set<string>();
    const visit = (asked: ReadonlyArray<WorkMessage | undefined>, target: string | undefined, steps: number): void => {
      for (const request of asked) {
        const batch = request?.metadata?.participantRequest;
        if (!batch || !target || seen.has(batch.id)) continue;
        const asker = batch.requesterParticipantId;
        if (!asker || asker === target || batch.requesterResumeEnded || !batch.items.some((item) => item.targetParticipantId === target && item.status === "running")) continue;
        const turn = turnOf(asker);
        const inCall = batch.resumeRequester === false && !batch.completedInToolCall && !batch.inlineWaitEndedAt && Boolean(batch.requesterRunId) && batch.requesterRunId === turn;
        if (turn === undefined ? batch.resumeRequester === false : !inCall) continue;
        seen.add(batch.id);
        const taskIds = this.tasksIn(request, asker);
        if (taskIds.length) byAsker.set(asker, new Set([...(byAsker.get(asker) ?? []), ...taskIds]));
        const askingTurn = batch.requesterRunId ? this.byRun.get(batch.requesterRunId) : undefined;
        if (askingTurn && askingTurn.participantId === asker && steps + 1 < MAX_REQUEST_STEPS) visit(this.requestsOf(askingTurn), asker, steps + 1);
      }
    };
    visit(requests, participantId, 0);
    return [...byAsker].map(([asker, taskIds]) => ({ participantId: asker, taskIds: [...taskIds] }));
  }

  /** The tasks of a card a member raised: those of the turn it holds, else
   *  of the request its turn answers. */
  ofApproval(approval: Partial<Pick<ChatAppToolApproval, "requesterParticipantId" | "resumeContext">>): string[] {
    const turn = approval.resumeContext?.runId ? this.byRun.get(approval.resumeContext.runId) : undefined;
    const ofTurn = turn && turn.participantId === approval.requesterParticipantId ? this.ofReply(turn) : [];
    if (ofTurn.length) return ofTurn;
    const batchId = approval.resumeContext?.participantRequestBatchId;
    const triggerId = approval.resumeContext?.triggerMessageId;
    const request = (batchId ? this.byBatch.get(batchId) : undefined) ?? (triggerId ? this.byMessage.get(triggerId) : undefined);
    return this.tasksIn(request, approval.requesterParticipantId);
  }
}

/** Each member's turn in progress (TurnOf), as its agent row reads it. */
function turnsOf(activity: Pick<SessionsMemberActivity, "runningReply">): TurnOf {
  return (participantId) => {
    const reply = activity.runningReply.get(participantId);
    return reply ? (typeof reply.metadata?.runId === "string" ? reply.metadata.runId : "") : undefined;
  };
}

function unique(ids: Array<string | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

function pendingApprovals(conversation: Pick<Conversation, "metadata">): ChatAppToolApproval[] | undefined {
  const approvals = conversation.metadata?.pendingAppToolApprovals;
  return Array.isArray(approvals) ? approvals as ChatAppToolApproval[] : undefined;
}

/** What each member of a chat works on now and waits on, by task
 *  (ChatTaskWork). The side panel passes what its agent rows read (the live
 *  runs and the members' turns in progress), so both say the same. */
export function chatTaskWork(conversation: Pick<Conversation, "metadata" | "messages">, read: {
  liveRunIds?: ReadonlySet<string>;
  activity?: Pick<SessionsMemberActivity, "runningReply" | "runningSince">;
} = {}): ChatTaskWork {
  const requests = new RequestIndex(conversation.messages);
  const activity = read.activity ?? sessionsMemberActivity(conversation.messages, read.liveRunIds);
  const working = new Map<string, string[]>();
  for (const [participantId, reply] of activity.runningReply) {
    const taskIds = requests.ofReply(reply);
    if (taskIds.length) working.set(participantId, taskIds);
  }
  const turnOf = turnsOf(activity);
  const waiting = new Map<string, Array<{ at: string; taskIds: string[] }>>();
  const note = (participantId: string, at: unknown, taskIds: string[]): void => {
    waiting.set(participantId, [...(waiting.get(participantId) ?? []), { at: typeof at === "string" ? at : "", taskIds }]);
  };
  for (const message of conversation.messages) {
    if (message.role !== "participant" || !message.participantId || !(isWaitingChoice(message) || isWaitingMentionApproval(message))) continue;
    const taskIds = requests.ofReply(message);
    // As its agent row reads it, a member went on from a card older than its
    // turn in progress; on a task, only a turn on that task (or on none) did.
    const started = activity.runningSince.get(message.participantId);
    const turnTasks = working.get(message.participantId);
    const wentOn = started !== undefined && started > message.createdAt && (!taskIds.length || !turnTasks || turnTasks.some((id) => taskIds.includes(id)));
    if (wentOn) continue;
    note(message.participantId, message.createdAt, taskIds);
    for (const asker of requests.askersOfReply(message, turnOf)) note(asker.participantId, message.createdAt, asker.taskIds);
  }
  for (const approval of pendingApprovals(conversation) ?? []) {
    // A card that blocks a task is the task's own (TaskSummary.cards), and a proposal holds nothing.
    if (taskBlockOf(approval) || chatUserQuestionSet(approval?.request)?.proposal) continue;
    if (approval?.status === "pending" && typeof approval.requesterParticipantId === "string" && approvalHoldsTurn(approval)) {
      note(approval.requesterParticipantId, approval.createdAt, requests.ofApproval(approval));
      for (const asker of requests.askersOfApproval(approval, turnOf)) note(asker.participantId, approval.createdAt, asker.taskIds);
    }
  }
  let byId: Map<string, WorkMessage> | undefined;
  const replyTasks = (messageId: string): readonly string[] => {
    byId ??= new Map(conversation.messages.map((message) => [message.id, message] as const));
    const reply = byId.get(messageId);
    return reply ? requests.ofReply(reply) : [];
  };
  return { working, waiting, waitsFor: taskWaits(conversation.messages), replyTasks };
}

/** Labels kept of a member's background tasks on a task, and how long each. */
const BACKGROUND_LABELS_MAX = 10;
const BACKGROUND_LABEL_MAX_CHARS = 200;

/** A member's background tasks that belong to one of its tasks: those its
 *  turn on the task started, and those of a turn no task asked for (they
 *  show on each of its tasks). */
export function backgroundOnTask<T extends { messageId?: string }>(work: ChatTaskWork | undefined, tasks: readonly T[], taskId: string): T[] {
  return tasks.filter((task) => {
    if (!task.messageId || !work?.replyTasks) return true;
    const owners = work.replyTasks(task.messageId);
    return owners.length === 0 || owners.includes(taskId);
  });
}

/** What a live state keeps of background tasks: how many, and their labels. */
export function backgroundLive(tasks: ReadonlyArray<{ label: string }>): Pick<TaskLive, "backgroundTasks" | "backgroundLabels"> {
  if (!tasks.length) return {};
  const labels = tasks.slice(0, BACKGROUND_LABELS_MAX).map((task) => task.label.replace(/\s+/g, " ").trim().slice(0, BACKGROUND_LABEL_MAX_CHARS)).filter(Boolean);
  return { backgroundTasks: tasks.length, ...(labels.length ? { backgroundLabels: labels } : {}) };
}

/** Whom each member waits for on each of its tasks, from the task's latest
 *  request to it (sessionsTaskWaitsOn): a later request of the same task
 *  that does not wait clears an earlier one's. */
function taskWaits(messages: readonly ChatMessage[]): Map<string, Map<string, readonly string[]>> {
  const byId = new Map(messages.map((message) => [message.id, message] as const));
  const waits = new Map<string, Map<string, readonly string[]>>();
  for (const message of messages) {
    for (const item of message.metadata?.participantRequest?.items ?? []) {
      if (!item.taskId) continue;
      const tasks = waits.get(item.targetParticipantId) ?? new Map<string, readonly string[]>();
      tasks.set(item.taskId, sessionsTaskWaitsOn(item, byId)?.handles ?? []);
      waits.set(item.targetParticipantId, tasks);
    }
  }
  return waits;
}

/** Whom a member waits for on one of its tasks (handles, no @). */
export function waitsForOnTask(work: ChatTaskWork, participantId: string, taskId: string): readonly string[] {
  return work.waitsFor?.get(participantId)?.get(taskId) ?? [];
}

/** Since when a member waits for the User on one of its tasks: a card of
 *  that task, or of no task while the task is the one it has at work
 *  (atWork, as turnOnTask). */
export function waitingOnTask(work: ChatTaskWork, participantId: string, taskId: string, atWork: boolean): string | undefined {
  let since: string | undefined;
  for (const card of work.waiting.get(participantId) ?? []) {
    if (card.taskIds.length ? !card.taskIds.includes(taskId) : !atWork) continue;
    if (since === undefined || (card.at && (!since || card.at < since))) since = card.at;
  }
  return since;
}

/** The tasks a member's turn takes up: those of the requests it answers
 *  (its trigger, requests that go out with it, the batch a resumed turn
 *  carries), as its reply will say. */
export function turnTaskIds(conversation: Pick<Conversation, "messages">, participantId: string, turn: {
  triggerMessageId: string;
  combinedRequestMessageIds?: readonly string[];
  participantRequestBatchId?: string;
}): string[] {
  return new RequestIndex(conversation.messages).ofReply({
    participantId,
    metadata: {
      parentMessageId: turn.triggerMessageId,
      ...(turn.combinedRequestMessageIds?.length ? { combinedRequestMessageIds: [...turn.combinedRequestMessageIds] } : {}),
      ...(turn.participantRequestBatchId ? { participantRequestBatchId: turn.participantRequestBatchId } : {})
    }
  });
}

/** Whether a member's turn in progress (or the plan it makes) is work on
 *  this task: a turn answering a request of the task is; a turn of no task
 *  (the User's message, one of its own) is work on the task it has at work,
 *  in the board's working column, and on no other (the User, 2026-12-03: one
 *  task at work at a time, the rest is paused). */
export function turnOnTask(work: ChatTaskWork | undefined, participantId: string, taskId: string, atWork: boolean): boolean {
  const working = work?.working.get(participantId);
  return working ? working.includes(taskId) : atWork;
}

/** The note on a task the app put in Blocked while its assignee waits for
 *  the User's answer (hub/taskWaits): its work goes on there. */
export const TASK_WAITS_NOTE = "Waits for answer";

/** Whether a task's assignee has it at work: in the working column, or in
 *  Blocked only while it waits for the User's answer (turnOnTask): the app
 *  moved it there, not a member giving the same words as its reason. */
export function taskAtWork(task: Pick<TaskSummary, "labels" | "columnNote" | "movedBy">): boolean {
  return atWorkColumn(task.labels.columnKind) || (task.columnNote === TASK_WAITS_NOTE && task.movedBy === TASK_APP_ACTOR);
}

/** Whether a member has its part of a split task at work, the same way:
 *  in the working column, or held in Blocked by the app for its answer
 *  (not one its member blocked itself, giving a reason). */
export function partAtWork(member: Pick<TaskMember, "columnKind" | "heldForAnswer">): boolean {
  return atWorkColumn(member.columnKind) || member.heldForAnswer === true;
}

/** Whether a task, or a member's part of one, stands in its board's working
 *  column (turnOnTask). A summary from a server of before column kinds says
 *  no kind: its tasks count as at work, as they all did then. */
export function atWorkColumn(kind: TaskColumnKind | undefined): boolean {
  return kind === undefined || kind === "working";
}

/** Which cards hold a member on one of its tasks, as its task's view shows
 *  them: its own cards, but those of another of its tasks, and the cards
 *  another member raised on its request on that task while it waits on them
 *  (TaskAsker, as chatTaskWork reads its turn). */
export function cardTaskFilter(conversation: Pick<Conversation, "messages">): {
  message: (message: Pick<ChatMessage, "participantId" | "metadata">, participantId: string, taskId: string) => boolean;
  approval: (approval: Partial<Pick<ChatAppToolApproval, "requesterParticipantId" | "resumeContext">> & { request?: unknown }, participantId: string, taskId: string) => boolean;
} {
  const requests = new RequestIndex(conversation.messages);
  // Whether a member waits on another's card, as chatTaskWork reads it.
  let turnOf: TurnOf | undefined;
  const turns = (): TurnOf => turnOf ??= turnsOf(sessionsMemberActivity(conversation.messages));
  const mine = (owners: readonly string[], taskId: string): boolean => owners.length === 0 || owners.includes(taskId);
  const asked = (askers: readonly TaskAsker[], participantId: string, taskId: string): boolean =>
    askers.some((asker) => asker.participantId === participantId && asker.taskIds.includes(taskId));
  return {
    message: (message, participantId, taskId) => message.participantId === participantId
      ? mine(requests.ofReply(message), taskId)
      : asked(requests.askersOfReply(message, turns()), participantId, taskId),
    approval: (approval, participantId, taskId) => {
      const block = taskBlockOf(approval);
      if (block) return block.participantId === participantId && block.taskId === taskId;
      return approval.requesterParticipantId === participantId
        ? mine(requests.ofApproval(approval), taskId)
        : asked(requests.askersOfApproval(approval, turns()), participantId, taskId);
    }
  };
}

/**
 * How a task's assignee is doing on it, from its chat as the app has it:
 * the same data the side panel's member rows use (running, waiting for the
 * User's answer on a card), narrowed to this task (ChatTaskWork), or that
 * it left the chat, or that the chat went to the archive. Background tasks
 * of its CLI with no turn running are their own state (the User,
 * 2026-12-02: "background tasks (only)" are not Running), and a turn that
 * ended waiting on members it asked says whom it waits for.
 */
export function taskLiveFor(
  conversation: Pick<Conversation, "metadata" | "messages">,
  work: ChatTaskWork,
  /** atWork: the member holds the task (or its part of it) in the board's working column. */
  task: { taskId: string; participantId: string; atWork: boolean },
  previous: TaskLive | undefined,
  /** The live step line its CLI shows now, while it runs. */
  step: string | undefined,
  now: string,
  /** Its CLI's background tasks on this task running now (backgroundOnTask). */
  backgroundTasks: ReadonlyArray<{ label: string }> = []
): TaskLive {
  const { participantId, taskId, atWork } = task;
  const since = (state: TaskLiveState, at = now): string => previous?.state === state ? previous.since : at;
  if (conversation.metadata.archived === true) return { state: "archived", since: since("archived") };
  const participants = (conversation.metadata.participants ?? []) as ChatParticipant[];
  if (!participants.some((participant) => participant.id === participantId)) return { state: "removed", since: since("removed") };
  const waitingSince = waitingOnTask(work, participantId, taskId, atWork);
  if (waitingSince !== undefined) return { state: "waiting", since: since("waiting", waitingSince || now) };
  const status = buildChatParticipantStatusMap(conversation as Conversation).get(participantId);
  const turn = status === "running" || status === "compacting" || status === "pending";
  const background = backgroundLive(backgroundTasks);
  if (turn && turnOnTask(work, participantId, taskId, atWork)) return { state: "running", ...(step ? { step } : {}), ...background, since: since("running") };
  const waitsFor = waitsForOnTask(work, participantId, taskId);
  if (waitsFor.length) return { state: "idle", waitsFor: [...waitsFor], since: since("idle") };
  // Its CLI's background tasks on this task, its turn (if any) on another.
  if (backgroundTasks.length > 0) return { state: "background", ...background, since: since("background") };
  return { state: "idle", since: since("idle") };
}

/** Whether two live states read the same on a card. */
export function sameTaskLive(left: TaskLive | undefined, right: TaskLive | undefined): boolean {
  return left?.state === right?.state && left?.step === right?.step && left?.since === right?.since &&
    left?.backgroundTasks === right?.backgroundTasks && (left?.waitsFor ?? []).join(",") === (right?.waitsFor ?? []).join(",") &&
    (left?.backgroundLabels ?? []).join("\n") === (right?.backgroundLabels ?? []).join("\n");
}

/**
 * How a task split among members reads as one (its card's line, the
 * server's count of tasks waiting for the User): from its members' states,
 * not its assignee's (the main session leading it talks with the User all
 * the time; its turns are not work on the task). A member waiting for her
 * answer first, then one at work ("Running", no step: each member's step is
 * in its own row), then whom they wait for, background work, background
 * work that stopped; nothing when no member has a state.
 */
export function teamTaskLive(members: ReadonlyArray<TaskLive | undefined>): TaskLive | undefined {
  const lives = members.filter((live): live is TaskLive => Boolean(live) && live!.state !== "removed");
  if (!lives.length) return undefined;
  const earliest = (states: TaskLive[]): string => states.map((live) => live.since).sort()[0]!;
  const latest = (states: TaskLive[]): string => states.map((live) => live.since).sort().at(-1)!;
  const of = (state: TaskLiveState): TaskLive[] => lives.filter((live) => live.state === state);
  if (of("waiting").length) return { state: "waiting", since: earliest(of("waiting")) };
  if (of("running").length) return { state: "running", since: earliest(of("running")) };
  const waiting = lives.filter((live) => live.state === "idle" && live.waitsFor?.length);
  if (waiting.length) return { state: "idle", waitsFor: [...new Set(waiting.flatMap((live) => live.waitsFor ?? []))], since: latest(waiting) };
  const background = of("background");
  if (background.length) {
    const count = background.reduce((sum, live) => sum + (live.backgroundTasks ?? 0), 0);
    return { state: "background", ...(count ? { backgroundTasks: count } : {}), since: earliest(background) };
  }
  if (of("background-stopped").length) return { state: "background-stopped", since: latest(of("background-stopped")) };
  if (lives.every((live) => live.state === "archived")) return { state: "archived", since: latest(lives) };
  return { state: "idle", since: latest(lives) };
}

/** A member's live state on a task, keyed in maps of task lives. */
export function memberLiveKey(taskId: string, participantId: string): string {
  return `${taskId}\u0000${participantId}`;
}
