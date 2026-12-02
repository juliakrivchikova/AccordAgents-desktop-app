import { buildChatParticipantStatusMap } from "./chatRosterStatus";
import { isWaitingChoice } from "./chatActiveRuns";
import { approvalHoldsTurn, isWaitingMentionApproval, sessionsMemberActivity, type SessionsMemberActivity } from "./mainSessionView";
import type { TaskLive, TaskLiveState } from "./tasks";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, Conversation } from "./types";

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
}

type WorkMessage = Pick<ChatMessage, "id" | "role" | "status" | "participantId" | "metadata">;

/** How many requests up a member's own request is followed to the task it
 *  served (its question to another member, while it worked on the task). */
const MAX_REQUEST_STEPS = 4;

/** Requests by message id and batch id, and members' turns by run, to find
 *  what a turn or a card answers. */
class RequestIndex {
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
    const requests = [reply.metadata?.parentMessageId, reply.metadata?.sourceMessageId, ...(reply.metadata?.combinedRequestMessageIds ?? [])]
      .map((id) => typeof id === "string" ? this.byMessage.get(id) : undefined);
    const batchId = reply.metadata?.participantRequestBatchId;
    if (typeof batchId === "string") requests.push(this.byBatch.get(batchId));
    return unique(requests.flatMap((request) => this.tasksIn(request, reply.participantId)));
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
    if (!wentOn) note(message.participantId, message.createdAt, taskIds);
  }
  for (const approval of pendingApprovals(conversation) ?? []) {
    if (approval?.status === "pending" && typeof approval.requesterParticipantId === "string" && approvalHoldsTurn(approval)) {
      note(approval.requesterParticipantId, approval.createdAt, requests.ofApproval(approval));
    }
  }
  return { working, waiting };
}

/** Since when a member waits for the User on one of its tasks: a card of
 *  that task, or of no task. */
export function waitingOnTask(work: ChatTaskWork, participantId: string, taskId: string): string | undefined {
  let since: string | undefined;
  for (const card of work.waiting.get(participantId) ?? []) {
    if (card.taskIds.length && !card.taskIds.includes(taskId)) continue;
    if (since === undefined || (card.at && (!since || card.at < since))) since = card.at;
  }
  return since;
}

/** Whether a member's turn in progress belongs to other tasks than this one. */
export function worksOnAnother(work: ChatTaskWork, participantId: string, taskId: string): boolean {
  const working = work.working.get(participantId);
  return Boolean(working && !working.includes(taskId));
}

/** Which of a member's cards one task's view shows: a card of another of
 *  its tasks is not shown there. */
export function cardTaskFilter(conversation: Pick<Conversation, "messages">): {
  message: (message: Pick<ChatMessage, "participantId" | "metadata">, taskId: string) => boolean;
  approval: (approval: Partial<Pick<ChatAppToolApproval, "requesterParticipantId" | "resumeContext">>, taskId: string) => boolean;
} {
  const requests = new RequestIndex(conversation.messages);
  const mine = (owners: readonly string[], taskId: string): boolean => owners.length === 0 || owners.includes(taskId);
  return {
    message: (message, taskId) => mine(requests.ofReply(message), taskId),
    approval: (approval, taskId) => mine(requests.ofApproval(approval), taskId)
  };
}

/**
 * How a task's assignee is doing on it, from its chat as the app has it:
 * the same data the side panel's member rows use (running, waiting for the
 * User's answer on a card), narrowed to this task (ChatTaskWork), or that
 * it left the chat, or that the chat went to the archive.
 */
export function taskLiveFor(
  conversation: Pick<Conversation, "metadata" | "messages">,
  work: ChatTaskWork,
  task: { taskId: string; participantId: string },
  previous: TaskLive | undefined,
  /** The live step line its CLI shows now, while it runs. */
  step: string | undefined,
  now: string
): TaskLive {
  const { participantId, taskId } = task;
  const since = (state: TaskLiveState, at = now): string => previous?.state === state ? previous.since : at;
  if (conversation.metadata.archived === true) return { state: "archived", since: since("archived") };
  const participants = (conversation.metadata.participants ?? []) as ChatParticipant[];
  if (!participants.some((participant) => participant.id === participantId)) return { state: "removed", since: since("removed") };
  const waitingSince = waitingOnTask(work, participantId, taskId);
  if (waitingSince !== undefined) return { state: "waiting", since: since("waiting", waitingSince || now) };
  const status = buildChatParticipantStatusMap(conversation as Conversation).get(participantId);
  const running = status === "running" || status === "compacting" || status === "background" || status === "pending";
  if (running && !worksOnAnother(work, participantId, taskId)) return { state: "running", ...(step ? { step } : {}), since: since("running") };
  return { state: "idle", since: since("idle") };
}

/** Whether two live states read the same on a card. */
export function sameTaskLive(left: TaskLive | undefined, right: TaskLive | undefined): boolean {
  return left?.state === right?.state && left?.step === right?.step && left?.since === right?.since;
}
