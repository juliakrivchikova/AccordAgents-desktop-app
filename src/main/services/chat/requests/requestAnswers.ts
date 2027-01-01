import type {
  ChatAppToolApproval, ChatMessage, ChatParticipantRequestBatch, ChatParticipantRequestItem, ChatRequestAnswer, Conversation
} from "../../../../shared/types";
import {
  CHAT_ARCHIVED_INTERRUPTION, PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION, PARTICIPANT_REQUEST_STOPPED_BY_USER, PARTICIPANT_REQUEST_WITHDRAWN,
  PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW
} from "../constants";
import { chatParticipants } from "../members/identity";
import { INTERRUPTED_REPLY_TEXT } from "../runs/interruptions";
import { repliesOfRun } from "../compaction/compactionText";
import { runIdBase, selfCompactionResumeRunId } from "../compaction/selfCompactionMarks";
import { chatAppToolApprovals, isParticipantRequestApprovalRequest, upsertAppToolApproval } from "../approvals/approvalRecords";
import { continuesTurn, turnContinuationOf } from "./joinedTurns";
import { goesOnWithTaskCards, replyToCardAnswer, startOfTaskCard, taskCardAnsweredBy } from "./taskCardRequests";
import { isOpenParticipantRequestStatus, participantRequestHasUnfinishedItems, rollupParticipantRequestStatus, updateParticipantRequestBatch } from "./requestRecords";

/**
 * A member's result for the request it answers (docs/main-session.md, "A
 * member's final result"), as three records with one writer each:
 *
 * - The member's device marks each reply that answers a request
 *   (`requestAnswer`): interim while requests it made answering that one
 *   will resume it, or cards that block its task wait for answers that will
 *   (taskCardRequests), final, ended without an answer, or a follow-up it wrote
 *   on its own afterwards. A request it makes notes the request it serves.
 * - The device that wrote the request alone ends its item, by those marks
 *   (settleWaitingItems), and wakes the requester.
 * - The member's device alone closes its own requests (closeQuestion) once
 *   the request they serve ended without an answer, the run that asked was
 *   stopped, or the chat was archived.
 *
 * A wait is no run: nothing is held between those records.
 */

/** The abort reason of runs the archiving of their chat stopped. */
export const ARCHIVE_STOP = "chat-archived";

/** The abort reason of a Stop of a member (or Stop all), as opposed to taking
 *  one waiting message back by its ×: waiting runs are cancelled so they do
 *  not start next, without marking the User's messages taken back. */
export const MEMBER_STOP = "member-stop";

/** The abort reasons of a request's waiting run its requester withdrew
 *  (app_chat_change_request): withdrawn, or withdrawn to be delivered now. */
export const REQUEST_WITHDRAWN = "request-withdrawn";
export const REQUEST_WITHDRAWN_FOR_NOW = "request-withdrawn-for-now";

export function isRequestWithdrawal(reason: unknown): boolean {
  return reason === REQUEST_WITHDRAWN || reason === REQUEST_WITHDRAWN_FOR_NOW;
}

/** What a stop says: the archiving of the chat, its requester's withdrawal
 *  of the request, or the User's Stop. */
export function requestStopText(conversation: Pick<Conversation, "metadata">, reason?: unknown): string {
  if (reason === ARCHIVE_STOP || conversation.metadata.archived === true) return CHAT_ARCHIVED_INTERRUPTION;
  if (reason === REQUEST_WITHDRAWN) return PARTICIPANT_REQUEST_WITHDRAWN;
  if (reason === REQUEST_WITHDRAWN_FOR_NOW) return PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW;
  return PARTICIPANT_REQUEST_STOPPED_BY_USER;
}

/** An item its requester withdrew before its member started on it. */
export function isWithdrawnItem(item: Pick<ChatParticipantRequestItem, "status" | "error">): boolean {
  return item.status === "interrupted" && (item.error === PARTICIPANT_REQUEST_WITHDRAWN || item.error === PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW);
}

function messageById(conversation: Pick<Conversation, "messages">, id: string | undefined): ChatMessage | undefined {
  return id ? conversation.messages.find((message) => message.id === id) : undefined;
}

/**
 * What a look at a chat's requests reads, gathered in one pass over its
 * messages: RequestSettling.chatSaved looks after every save, and the User's
 * chats hold thousands of messages and hundreds of requests. It reads the
 * messages as they were when it was made: after a function changed the chat
 * (settleWaitingItems, closeEndedQuestions), what reads next makes its own.
 */
export interface RequestView {
  /** The messages that carry a request, in the chat's order. */
  requests: readonly ChatMessage[];
  /** The marked replies (requestAnswer) of each request, in the chat's order. */
  answers: ReadonlyMap<string, readonly ChatMessage[]>;
  /** The lines that woke a requester with a follow-up. */
  wakeLines: readonly ChatMessage[];
  /** The lines that had members go on after a restart of the app (CutMembers). */
  restartLines: readonly ChatMessage[];
  /** A message by its id. */
  message(id: string | undefined): ChatMessage | undefined;
}

export function requestView(conversation: Conversation): RequestView {
  const messages = conversation.messages;
  const requests: ChatMessage[] = [];
  const answers = new Map<string, ChatMessage[]>();
  const wakeLines: ChatMessage[] = [];
  const restartLines: ChatMessage[] = [];
  // What the looks ask for by id: requests and the replies that answer them.
  const known = new Map<string, ChatMessage>();
  for (const message of messages) {
    const metadata = message.metadata;
    if (!metadata) continue;
    if (metadata.participantRequest) {
      requests.push(message);
      known.set(message.id, message);
    }
    const answer = metadata.requestAnswer;
    if (answer) {
      known.set(message.id, message);
      if (message.role === "participant" && message.status !== "pending") {
        const list = answers.get(answer.requestMessageId);
        if (list) list.push(message); else answers.set(answer.requestMessageId, [message]);
      }
    }
    if (metadata.followUpWake && message.role === "system") wakeLines.push(message);
    if (metadata.goesOnAfterRestart) restartLines.push(message);
  }
  // Any other message only if asked for (an item's reply without its mark).
  let all: Map<string, ChatMessage> | undefined;
  return {
    requests,
    answers,
    wakeLines,
    restartLines,
    message: (id) => {
      if (id === undefined) return undefined;
      const found = known.get(id);
      if (found) return found;
      all ??= new Map(messages.map((message) => [message.id, message]));
      return all.get(id);
    }
  };
}

/** The request a turn's start leads back to: the request itself, or, through
 *  the lines that resumed or continued the member, the request it made.
 *  None through a line that woke the member with a follow-up to a request it
 *  made (followUpWake): its own task was answered already, and what it does
 *  with the follow-up answers nothing (it does not climb to its requester,
 *  and on to every requester above it). An answer to a card that blocks a
 *  task, the User's own message with one in a paper too, leads to what the
 *  card holds (startOfTaskCard). */
function requestBehind(conversation: Pick<Conversation, "messages" | "metadata">, trigger: ChatMessage | undefined, participantId: string): ChatMessage | undefined {
  let message = trigger;
  for (let hops = 0; message && hops < 8; hops += 1) {
    if (message.metadata?.participantRequest) return message;
    const card = taskCardAnsweredBy(conversation, message, participantId);
    if (!card && (message.role !== "system" || message.metadata?.followUpWake)) return undefined;
    message = card ? startOfTaskCard(conversation, card) : messageById(conversation, message.metadata?.sourceMessageId);
  }
  return undefined;
}

/** The request a member's turn answers: the one asked of it, or the one it
 *  was answering when it made the request whose answers resume it. */
export function servedRequestId(conversation: Pick<Conversation, "messages" | "metadata">, trigger: ChatMessage | undefined, participantId: string): string | undefined {
  const request = requestBehind(conversation, trigger, participantId);
  const batch = request?.metadata?.participantRequest;
  if (!request || !batch) return undefined;
  if (batch.items.some((item) => item.targetParticipantId === participantId)) return request.id;
  return batch.requesterParticipantId === participantId ? batch.servesRequestId : undefined;
}

/** Whether a member's reply to a request ended the work it went on with
 *  after a restart of the app (CutMembers), in however many turns. */
function goneOnAfterRestart(conversation: Conversation, view: RequestView, requestMessageId: string, reply: ChatMessage): boolean {
  return view.restartLines.some((line) => line.metadata?.goesOnAfterRestart?.participantId === reply.participantId && line.createdAt <= reply.createdAt &&
    servedRequestId(conversation, line, reply.participantId!) === requestMessageId);
}

/** The request a turn that answers none adds to (the User, 2026-12-01: a
 *  scheduled task is background work of the request it was made for): its
 *  start leads, through the lines that resumed or continued the member and
 *  the requests it made itself, to a scheduled task's message that woke the
 *  member which created the task answering that request
 *  (ScriptRecord.createdForRequestMessageId), or to the member's own reply
 *  to it, whose background work its CLI went on with. None through a line
 *  that woke a requester with a follow-up, a request asked of the member
 *  (servedRequestId reads those), another member's reply or task. Of posts
 *  that reached the member together (TurnQueue otherPosts), the first that
 *  has such a request, the turn's own first; `reply`: the turn's, when the
 *  chat may not have it yet. */
function requestAddedTo(conversation: Pick<Conversation, "messages">, trigger: ChatMessage | undefined, participantId: string, reply?: ChatMessage): string | undefined {
  // Each round of asking and being resumed adds two lines to the walk.
  const seen = new Set<string>();
  let message = trigger;
  for (let hops = 0; message && hops < ADDED_TO_MAX_HOPS && !seen.has(message.id); hops += 1) {
    seen.add(message.id);
    const metadata = message.metadata;
    if (message.role === "script") {
      return [message, ...postsTakenAlong(conversation, message, participantId, reply)].map((post) => post.metadata?.scriptFollowUpOf)
        .find((link) => link?.participantId === participantId)?.requestMessageId;
    }
    if (metadata?.participantRequest) {
      // A request it made: on to the start of the turn that made it.
      if (metadata.participantRequest.requesterParticipantId !== participantId) return undefined;
    } else if (message.role === "participant") {
      const answer = message.participantId === participantId ? metadata?.requestAnswer : undefined;
      return answer && answer.state !== "ended" ? answer.requestMessageId : undefined;
    } else if (message.role !== "system" || metadata?.followUpWake) {
      return undefined;
    }
    message = messageById(conversation, metadata?.sourceMessageId);
  }
  return undefined;
}

/** The posts a member took in one turn with `post`, as that turn's reply names them. */
function postsTakenAlong(conversation: Pick<Conversation, "messages">, post: ChatMessage, participantId: string, reply?: ChatMessage): ChatMessage[] {
  const turn = [...(reply ? [reply] : []), ...conversation.messages].find((message) =>
    message.role === "participant" && message.participantId === participantId && message.metadata?.sourceMessageId === post.id && message.metadata.combinedRequestMessageIds?.length);
  const taken = new Set(turn?.metadata?.combinedRequestMessageIds);
  return taken.size > 0 ? conversation.messages.filter((message) => taken.has(message.id)) : [];
}

/** How far back requestAddedTo looks: some thirty rounds of asking. */
const ADDED_TO_MAX_HOPS = 64;

/** Whether this turn adds to a request's answer (requestAddedTo). */
export function addsToAnswer(conversation: Pick<Conversation, "messages">, trigger: ChatMessage | undefined, participantId: string): boolean {
  return Boolean(requestAddedTo(conversation, trigger, participantId));
}

/** The request a member works for in a turn, kept by a scheduled task it
 *  creates there: the request the turn answers, or the one whose answer the
 *  turn adds to (requestAddedTo). None in a turn that works for no request. */
export function requestWorkedFor(conversation: Pick<Conversation, "messages" | "metadata">, triggerMessageId: string | undefined, participantId: string): string | undefined {
  const trigger = messageById(conversation, triggerMessageId);
  return servedRequestId(conversation, trigger, participantId) ?? requestAddedTo(conversation, trigger, participantId);
}

/** How many of its own compactions in a row a turn is followed through. */
const MAX_COMPACTIONS_GONE_ON = 32;

/** Whether the member asked someone in the run `runId`, or in a run it went
 *  on from in `runId` after its own compaction, and those answers are still
 *  to resume it: the turn they resume says what it adds. */
function asksInRun(conversation: Pick<Conversation, "messages">, participantId: string, runId: string | undefined): boolean {
  if (!runId) return false;
  return conversation.messages.some((message) => {
    const batch = message.metadata?.participantRequest;
    if (!batch || batch.requesterParticipantId !== participantId || !batch.requesterRunId || !resumesItsRequester(batch)) return false;
    // One run is named `turn-X` and `X` on different devices (runIdBase).
    const target = runIdBase(runId);
    let run = batch.requesterRunId;
    for (let compactions = 0; compactions <= MAX_COMPACTIONS_GONE_ON; compactions += 1) {
      if (runIdBase(run) === target) return true;
      run = selfCompactionResumeRunId(run);
    }
    return false;
  });
}

/** Whether the requester of `batch` is still to be resumed with its answers. */
function resumesItsRequester(batch: ChatParticipantRequestBatch): boolean {
  return batch.resumeRequester && !batch.completedInToolCall && !batch.requesterResumeEnded && !batch.autoResumeMessageId;
}

/** The requests a member made answering `servedId` that will resume it, but
 *  not the ones whose answers started this turn: the first of them, and the
 *  others of its turn that ended with it (they resume the member together,
 *  delegationTurnGroup); one of that turn still open is still waited on. */
export function openOwnQuestions(conversation: Pick<Conversation, "messages" | "metadata">, participantId: string, servedId: string, trigger: ChatMessage | undefined): string[] {
  const resumed = requestBehind(conversation, trigger, participantId);
  const resumedBatch = resumed?.metadata?.participantRequest?.requesterParticipantId === participantId ? resumed.metadata.participantRequest : undefined;
  const resumedTurn = resumedBatch?.delegation?.turnId;
  const resumedWith = (batch: ChatParticipantRequestBatch): boolean => batch.id === resumedBatch?.id ||
    (Boolean(resumedTurn) && batch.delegation?.turnId === resumedTurn && !participantRequestHasUnfinishedItems(batch));
  return conversation.messages.filter((message) => {
    const batch = message.metadata?.participantRequest;
    return Boolean(batch) && !resumedWith(batch!) &&
      batch!.requesterParticipantId === participantId && batch!.servesRequestId === servedId && resumesItsRequester(batch!);
  }).map((message) => message.id);
}

/** Whether the member's work on this request goes on with an answer to a
 *  card that blocks its task (goesOnWithTaskCards). */
function waitsOnTaskCards(conversation: Conversation, participantId: string, requestMessageId: string, since: string, ending?: ChatMessage): boolean {
  return goesOnWithTaskCards(conversation, participantId, holds(conversation, participantId, requestMessageId), since, ending);
}

/** Whether a card holds this request of its member. */
function holds(conversation: Conversation, participantId: string, requestMessageId: string): (card: Parameters<typeof startOfTaskCard>[1]) => boolean {
  return (card) => servedRequestId(conversation, startOfTaskCard(conversation, card), participantId) === requestMessageId;
}

/** The mark a member's device writes on its reply as its turn ends. None for
 *  a turn that answers no request, nor one that goes on (after a compaction of
 *  its own, or in the next message's reply). */
export function requestAnswerFor(conversation: Conversation, participantId: string, trigger: ChatMessage | undefined, reply: ChatMessage): ChatRequestAnswer | undefined {
  const requestMessageId = servedRequestId(conversation, trigger, participantId);
  if (!requestMessageId) return undefined;
  const metadata = reply.metadata;
  if (metadata?.turnContinues) return undefined;
  if (metadata?.terminalReason === "user-stopped") return { requestMessageId, state: "ended", reason: "stopped" };
  if (metadata?.selfCompaction && metadata.selfCompaction.state !== "ended") return undefined;
  if (reply.status === "error") return { requestMessageId, state: "ended", reason: "failed" };
  // A request answered inside its call (resumeRequester false) does not wait:
  // its call returns this reply, and a later answer comes as a follow-up. A
  // record without the field waits, as the timeline and the phone read it.
  if (messageById(conversation, requestMessageId)?.metadata?.participantRequest?.resumeRequester === false) return { requestMessageId, state: "final" };
  const waitingOn = openOwnQuestions(conversation, participantId, requestMessageId, trigger);
  if (waitingOn.length > 0) return { requestMessageId, state: "interim", waitingOn };
  return waitsOnTaskCards(conversation, participantId, requestMessageId, reply.createdAt, reply)
    ? { requestMessageId, state: "interim", onTaskCards: true } : { requestMessageId, state: "final" };
}

/** What a request's item ends with when its member failed to go on after a
 *  compaction of its own (SelfCompaction.settleSelfCompactedItem says the same). */
export const NOT_GONE_ON_AFTER_COMPACTION = "It could not go on after its compaction.";

/**
 * The mark of a reply that ended for its member's own compaction, once
 * nobody goes on from it (its compaction mark ended, or the turn it was to
 * go on in never began): that reply is the member's answer, as a first
 * turn's is (SelfCompaction.settleSelfCompactedItem). Written by the
 * member's device, which writes those marks. None while it may still go on,
 * nor for a reply already marked.
 */
export function requestAnswerNotContinued(conversation: Conversation, reply: ChatMessage): ChatRequestAnswer | undefined {
  const mark = reply.metadata?.selfCompaction;
  if (!mark || reply.metadata?.requestAnswer || reply.role !== "participant" || !reply.participantId || reply.status === "pending") return undefined;
  if (mark.state !== "ended" && !(mark.state === "resumed" && mark.reason)) return undefined;
  const trigger = messageById(conversation, reply.metadata?.sourceMessageId);
  const requestMessageId = servedRequestId(conversation, trigger, reply.participantId);
  const stopped = mark.reason === "stopped" || mark.reason === "failed" || mark.reason === "interrupted";
  const { selfCompaction: _ended, ...metadata } = reply.metadata!;
  // A turn that adds to an answer (its own scheduled task woke it): what it
  // wrote follows that request up.
  if (!requestMessageId) return stopped ? undefined : addedAnswerFor(conversation, reply.participantId, trigger, { ...reply, metadata });
  if (stopped) return { requestMessageId, state: "ended", reason: mark.reason as "stopped" | "failed" | "interrupted" };
  return requestAnswerFor(conversation, reply.participantId, trigger, { ...reply, metadata });
}

/** The mark of a reply in a turn that adds to a request's answer
 *  (requestAddedTo: its own scheduled task woke it, or the answers to what
 *  it asked in such a turn resumed it): a follow-up of that request, as a
 *  background command's result is, whatever the member works on by then.
 *  None for a reply that failed, was stopped or goes on (in the next
 *  message's reply, or after its own compaction: the reply it goes on in is
 *  marked); none while the member's answer to that request is still to come
 *  (the answer that comes is), nor while what it asked in this run is still
 *  to resume it (the turn that resumes is marked). `conversation` is the
 *  chat as saved now. */
export function addedAnswerFor(conversation: Pick<Conversation, "messages">, participantId: string, trigger: ChatMessage | undefined, reply: ChatMessage): ChatRequestAnswer | undefined {
  const requestMessageId = requestAddedTo(conversation, trigger, participantId, reply);
  const metadata = reply.metadata;
  if (!requestMessageId || reply.status !== "done" || metadata?.turnContinues || metadata?.terminalReason) return undefined;
  if (metadata?.selfCompaction && metadata.selfCompaction.state !== "ended") return undefined;
  if (!answeredBy(conversation, participantId, requestMessageId) || asksInRun(conversation, participantId, metadata?.runId)) return undefined;
  return { requestMessageId, state: "follow-up" };
}

/** Whether `participantId` gave its answer to the request (a `final` reply). */
function answeredBy(conversation: Pick<Conversation, "messages">, participantId: string, requestMessageId: string): boolean {
  return conversation.messages.some((message) => message.role === "participant" && message.participantId === participantId &&
    message.metadata?.requestAnswer?.state === "final" && message.metadata.requestAnswer.requestMessageId === requestMessageId);
}

/** A reply its member wrote on its own after this one (a background command
 *  finished): a follow-up of the request this one answered, or added to as a
 *  follow-up itself (a turn its scheduled task woke started the work). Also
 *  of the one this one was an interim line of, once the member's answer to
 *  it came: the work was started while the member waited on its own
 *  questions and finished after it answered (as a watch started before
 *  asking someone does). Not while that answer is still to come: the answer
 *  that comes is; nor while what the member asked in this reply's run is
 *  still to resume it (the turn that resumes is marked, requestAddedTo).
 *  `conversation` is the chat as saved now, where that answer and those
 *  requests are. */
export function followUpAnswerFor(conversation: Pick<Conversation, "messages"> | undefined, origin: ChatMessage | undefined, reply: ChatMessage): ChatRequestAnswer | undefined {
  const answered = origin?.metadata?.requestAnswer;
  if (!origin || !answered || reply.status !== "done" || reply.metadata?.turnContinues || reply.metadata?.terminalReason) return undefined;
  const requestMessageId = answered.requestMessageId;
  const counts = answered.state === "final" || answered.state === "follow-up" ||
    (answered.state === "interim" && Boolean(conversation) && answeredAfter(conversation!, origin, requestMessageId));
  if (!counts) return undefined;
  const participantId = reply.participantId ?? origin.participantId;
  if (conversation && participantId && asksInRun(conversation, participantId, reply.metadata?.runId)) return undefined;
  return { requestMessageId, state: "follow-up" };
}

/** Whether the member that wrote `interim` answered its request after it. */
function answeredAfter(conversation: Pick<Conversation, "messages">, interim: ChatMessage, requestMessageId: string): boolean {
  const messages = conversation.messages;
  const at = messages.findIndex((message) => message.id === interim.id);
  if (at < 0) return false;
  for (let index = at + 1; index < messages.length; index += 1) {
    const message = messages[index]!;
    const answer = message.metadata?.requestAnswer;
    if (answer?.state === "final" && answer.requestMessageId === requestMessageId && message.participantId === interim.participantId && message.role === "participant") return true;
  }
  return false;
}

/** Whether a request's item waits, its member's turn over, for requests the
 *  member made answering it, or for answers to cards that block its task. */
export function itemWaitsOnOwnQuestions(conversation: Conversation, item: ChatParticipantRequestItem, view?: Pick<RequestView, "message">): boolean {
  if (item.status !== "running" || !item.replyMessageId) return false;
  const reply = view ? view.message(item.replyMessageId) : messageById(conversation, item.replyMessageId);
  return reply?.metadata?.requestAnswer?.state === "interim";
}

/** When a member's reply ended (it may have waited in its member's queue);
 *  now for one that ended with its compaction, which may come days later. */
function replyEndedAt(reply: ChatMessage): number {
  if (reply.metadata?.selfCompaction) return Date.now();
  const ended = Date.parse(reply.metadata?.turnStartedAt ?? reply.createdAt) + (reply.metadata?.workedMs ?? 0);
  return Math.min(Date.now(), Number.isFinite(ended) ? ended : Date.now());
}

/**
 * How a request whose member's interim reply (`waiting`) holds it ended with
 * no reply marked for it. Its turn went on in the reply of a message the
 * member took meanwhile (the User's, a request delivered now), which is
 * marked for that message: read here, as a request still held by its runner
 * does (answerThroughJoinedTurn, answerThroughSelfCompactions). Or one
 * message of the User answered cards of this request and of another one of
 * the member, and the reply to it is marked for that one. Or the
 * interim reply is itself another request's, which the turn that took this
 * one went on in: that one waits, and this one is answered with the reply so
 * far (settleJoinedTurnItem).
 * Undefined while its turn goes on (in a reply still written, after its own
 * compaction, or in the turn its other questions are to resume) and when no
 * turn for it since `waiting` went on elsewhere.
 */
function unmarkedAnswer(conversation: Conversation, participantId: string, requestMessageId: string, waiting: ChatMessage): { reply: ChatMessage; parts: ChatMessage[]; answer: ChatRequestAnswer } | undefined {
  if (waiting.metadata?.requestAnswer?.requestMessageId !== requestMessageId) return { reply: waiting, parts: [], answer: { requestMessageId, state: "final" } };
  const triggerOf = (message: ChatMessage) => messageById(conversation, message.metadata?.sourceMessageId);
  const part = conversation.messages.slice(conversation.messages.indexOf(waiting) + 1).filter((message) => message.participantId === participantId && continuesTurn(message) &&
    !message.metadata?.requestAnswer && servedRequestId(conversation, triggerOf(message), participantId) === requestMessageId).at(-1) ??
    replyToCardAnswer(conversation, participantId, holds(conversation, participantId, requestMessageId), waiting);
  if (!part || openOwnQuestions(conversation, participantId, requestMessageId, triggerOf(part)).length > 0 ||
    waitsOnTaskCards(conversation, participantId, requestMessageId, part.createdAt)) return undefined;
  const ended = (reason: ChatRequestAnswer["reason"]) => ({ reply, parts, answer: { requestMessageId, state: "ended" as const, reason } });
  const parts: ChatMessage[] = [];
  let reply = part;
  for (;;) {
    const { runId, selfCompaction: compaction, terminalReason, endedByQuit, staleRunRecovery, requestAnswer: own } = reply.metadata ?? {};
    const joined = continuesTurn(reply);
    if (!joined) {
      if (own?.state === "ended") return ended(own.reason);
      // A quit's or a crash's end is an interruption, no Stop and no failure.
      if (endedByQuit || (reply.status === "error" && (staleRunRecovery || reply.content === INTERRUPTED_REPLY_TEXT))) return ended("interrupted");
      if (terminalReason === "user-stopped") return ended("stopped");
      if (reply.status === "error") return ended("failed");
      // Its compaction's end says why nobody went on from it, if nobody did.
      const why = compaction?.reason;
      if (why === "stopped" || why === "failed" || why === "interrupted") return ended(why);
      if (!compaction || compaction.state === "ended" || why) return { reply, parts, answer: { requestMessageId, state: "final" } };
    }
    const next = !runId ? undefined : joined ? turnContinuationOf(conversation, participantId, runId) : repliesOfRun(conversation, participantId, selfCompactionResumeRunId(runId)).at(-1);
    if (!next || next === reply || parts.includes(next) || next.status === "pending" || next.metadata?.serverPlaceholder) return undefined;
    parts.push(reply);
    reply = next;
  }
}

export interface FollowUp { requestMessageId: string; participantId: string; replyMessageId: string }

export interface SettleOutcome {
  changed: boolean;
  /** Requests an item of which ended: their requesters are resumed. */
  ended: string[];
  followUps: FollowUp[];
}

/**
 * Ends, by its member's marks, each item of a request this device wrote that
 * waits on the member's own requests, and records each follow-up of an
 * answered one. Changes `conversation` only by replacing its messages, so a
 * shallow copy of a saved chat can be probed.
 */
export function settleWaitingItems(conversation: Conversation, writtenHere: (message: ChatMessage) => boolean, view: RequestView = requestView(conversation)): SettleOutcome {
  const outcome: SettleOutcome = { changed: false, ended: [], followUps: [] };
  const answers = view.answers;
  if (answers.size === 0) return outcome;
  // Where each message is, read once and only when an answer may be new: a
  // chat with thousands of messages and answered requests is settled after
  // every save (RequestSettling.chatSaved).
  let positions: Map<string, number> | undefined;
  const position = (id: string | undefined): number => {
    positions ??= new Map(conversation.messages.map((message, index) => [message.id, index]));
    return id === undefined ? -1 : positions.get(id) ?? -1;
  };
  const members = new Set(chatParticipants(conversation).map((member) => member.id));
  const now = new Date().toISOString();
  for (const requestMessage of view.requests) {
    const batch = requestMessage.metadata?.participantRequest;
    const replies = answers.get(requestMessage.id) ?? [];
    if (!batch || (replies.length === 0 && !isOpenParticipantRequestStatus(batch.status)) || !writtenHere(requestMessage)) continue;
    let ended = false;
    let touched = false;
    const items = batch.items.map((item): ChatParticipantRequestItem => {
      const own = replies.filter((reply) => reply.participantId === item.targetParticipantId);
      if (own.length === 0 && !itemWaitsOnOwnQuestions(conversation, item, view)) return item;
      // It failed or was stopped, and an answer to a card of its task (or
      // Continue on the one its failure left), or the app's restart, started
      // it again.
      const cut = item.status === "failed" || item.status === "interrupted";
      const afterRestart = (reply: ChatMessage): boolean => cut && goneOnAfterRestart(conversation, view, requestMessage.id, reply);
      // Its requester waits for what the restart had it go on with
      // (CutMembers.notesFor), so it is told of an end without an answer too.
      const toldAfterRestart = (reply: ChatMessage): boolean => {
        const { state, reason } = reply.metadata!.requestAnswer!;
        return (state === "final" || (state === "ended" && reason !== "interrupted")) && afterRestart(reply);
      };
      const goneOn = cut && own.some((reply) => toldAfterRestart(reply) ||
        (reply.metadata!.requestAnswer!.state === "final" && taskCardAnsweredBy(conversation, view.message(reply.metadata!.sourceMessageId), item.targetParticipantId)));
      if (item.status === "answered" || item.status === "completed" || goneOn) {
        // Its follow-ups, and an answer it gave after the one the item holds
        // (to a request answered inside its call, or resumed once more).
        const known = new Set([item.replyMessageId, ...(item.followUpReplyMessageIds ?? []), ...(item.earlierReplyMessageIds ?? [])]);
        const unseen = own.filter((reply) => !known.has(reply.id));
        if (unseen.length === 0) return item;
        const answeredAt = position(item.replyMessageId);
        const fresh = unseen.filter((reply) => reply.metadata!.requestAnswer!.state === "follow-up" || toldAfterRestart(reply) ||
          (reply.metadata!.requestAnswer!.state === "final" && answeredAt >= 0 && position(reply.id) > answeredAt));
        if (fresh.length === 0) return item;
        touched = true;
        for (const reply of fresh) outcome.followUps.push({ requestMessageId: requestMessage.id, participantId: item.targetParticipantId, replyMessageId: reply.id });
        return { ...item, followUpReplyMessageIds: [...(item.followUpReplyMessageIds ?? []), ...fresh.map((reply) => reply.id)], updatedAt: now };
      }
      if (!itemWaitsOnOwnQuestions(conversation, item, view)) return item;
      const answering = own.filter((reply) => reply.metadata!.requestAnswer!.state !== "follow-up");
      const marked = answering.at(-1) ?? view.message(item.replyMessageId)!;
      const joined = marked.metadata!.requestAnswer!.state === "interim" ? unmarkedAnswer(conversation, item.targetParticipantId, requestMessage.id, marked) : undefined;
      const latest = joined?.reply ?? marked;
      const answer = joined?.answer ?? marked.metadata!.requestAnswer!;
      const earlier = [...new Set([...(item.earlierReplyMessageIds ?? []), ...[...answering, ...(joined?.parts ?? [])].filter((reply) => reply.id !== latest.id).map((reply) => reply.id)])];
      const withReply = { ...item, replyMessageId: latest.id, ...(earlier.length > 0 ? { earlierReplyMessageIds: earlier } : {}), updatedAt: joined ? new Date(replyEndedAt(latest)).toISOString() : now };
      const end = (status: "answered" | "failed" | "interrupted", error?: string): ChatParticipantRequestItem => {
        ended = true;
        touched = true;
        return { ...withReply, status, error };
      };
      if (answer.state === "final") return end("answered");
      if (answer.state === "ended") {
        // A reply that ended for its own compaction says why it went no further.
        const compacted = latest.metadata?.selfCompaction;
        if (answer.reason === "failed") return end("failed", compacted?.reason === "failed" ? compacted.error || NOT_GONE_ON_AFTER_COMPACTION : latest.content);
        return end("interrupted", answer.reason === "interrupted" ? PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION : requestStopText(conversation));
      }
      if (conversation.metadata.archived === true) return end("interrupted", CHAT_ARCHIVED_INTERRUPTION);
      if (!members.has(item.targetParticipantId)) return end("failed", "Target member is no longer in this chat.");
      // Its cards closed without an answer (the User moved the task): nothing
      // starts it again, so what it wrote so far is its answer.
      if (answer.onTaskCards && !waitsOnTaskCards(conversation, item.targetParticipantId, requestMessage.id, latest.createdAt)) return end("answered");
      const waits = (answer.waitingOn ?? []).map((id) => view.message(id)?.metadata?.participantRequest);
      const resumes = waits.filter((wait): wait is ChatParticipantRequestBatch => Boolean(wait)).map((wait) => wait.requesterResumeEnded);
      if (resumes.length > 0 && resumes.every(Boolean)) {
        const reasons = new Set(resumes.map((resume) => resume!.reason));
        if (reasons.has("failed")) return end("failed", `@${item.targetHandle} could not go on with the answers to its own request.`);
        if (reasons.has("archived")) return end("interrupted", CHAT_ARCHIVED_INTERRUPTION);
        return end("interrupted", reasons.has("stopped") ? PARTICIPANT_REQUEST_STOPPED_BY_USER : PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION);
      }
      if (latest.id === item.replyMessageId) return item;
      touched = true;
      return withReply;
    });
    if (!touched) continue;
    outcome.changed = true;
    if (ended) outcome.ended.push(requestMessage.id);
    updateParticipantRequestBatch(conversation, requestMessage.id, (current) => current.id !== batch.id ? current : {
      ...current,
      items,
      ...(ended ? { status: rollupParticipantRequestStatus(items) } : {}),
      updatedAt: now
    });
  }
  return outcome;
}

/**
 * The follow-ups recorded on requests this device wrote whose requester was
 * not woken with them: no line woke it yet, or its line's turn did not run to
 * its end (a quit or a crash cut it, or it did not start). Each is woken once
 * (RequestSettling). Not one whose line says its turn ran (`ran`, written
 * with that turn's replies) or that a Stop ended it before it began
 * (`notRun`), nor one nobody could be woken with (unwokenFollowUpIds).
 */
export function followUpsNotWoken(conversation: Conversation, writtenHere: (message: ChatMessage) => boolean, view: RequestView = requestView(conversation)): FollowUp[] {
  const recorded: FollowUp[] = [];
  for (const message of view.requests) {
    const batch = message.metadata?.participantRequest;
    if (!batch || !batch.items.some((item) => item.followUpReplyMessageIds?.length) || !writtenHere(message)) continue;
    for (const item of batch.items) {
      const unwoken = new Set(item.unwokenFollowUpIds ?? []);
      for (const replyMessageId of item.followUpReplyMessageIds ?? []) {
        if (!unwoken.has(replyMessageId)) recorded.push({ requestMessageId: message.id, participantId: item.targetParticipantId, replyMessageId });
      }
    }
  }
  if (recorded.length === 0) return recorded;
  const wakes = new Map<string, NonNullable<NonNullable<ChatMessage["metadata"]>["followUpWake"]>>();
  for (const message of view.wakeLines) {
    const wake = message.metadata!.followUpWake!;
    wakes.set(wake.replyMessageId, wake);
  }
  return recorded.filter((followUp) => {
    const wake = wakes.get(followUp.replyMessageId);
    return !wake || (!wake.ran && !wake.notRun);
  });
}

/** Records on its request a follow-up nobody can be woken with here: no
 *  later start (after an unarchive) wakes it. True when it changed. */
export function markFollowUpUnwoken(conversation: Conversation, followUp: FollowUp): boolean {
  let changed = false;
  const now = new Date().toISOString();
  updateParticipantRequestBatch(conversation, followUp.requestMessageId, (current) => {
    const items = current.items.map((item) => {
      if (item.targetParticipantId !== followUp.participantId || item.unwokenFollowUpIds?.includes(followUp.replyMessageId)) return item;
      changed = true;
      return { ...item, unwokenFollowUpIds: [...(item.unwokenFollowUpIds ?? []), followUp.replyMessageId], updatedAt: now };
    });
    return changed ? { ...current, items, updatedAt: now } : current;
  });
  return changed;
}

export type QuestionCloseReason = "stopped" | "archived";

export interface ClosedQuestion { requestMessageId: string; reason: QuestionCloseReason }

/** Why a member's own request is to close now: the chat was archived, or the
 *  request it serves ended without an answer. */
export function questionCloseReason(conversation: Conversation, batch: ChatParticipantRequestBatch, view?: Pick<RequestView, "message">): QuestionCloseReason | undefined {
  if (conversation.metadata.archived === true) return "archived";
  const servedMessage = !batch.servesRequestId ? undefined : view ? view.message(batch.servesRequestId) : messageById(conversation, batch.servesRequestId);
  const served = servedMessage?.metadata?.participantRequest;
  const item = served?.items.find((candidate) => candidate.targetParticipantId === batch.requesterParticipantId);
  return item && !isOpenParticipantRequestStatus(item.status) && item.status !== "answered" && item.status !== "completed" ? "stopped" : undefined;
}

/**
 * Closes a member's own request that is not to resume it any more: its card
 * closes as one a stopped turn leaves, its targets not started yet end, and
 * its requester is not resumed (requesterResumeEnded). False when it is past
 * that (resumed or resuming, or answered inside its call). The targets that
 * run are stopped by the caller.
 */
export function closeQuestion(conversation: Conversation, requestMessageId: string, reason: QuestionCloseReason): boolean {
  const message = messageById(conversation, requestMessageId);
  const batch = message?.metadata?.participantRequest;
  if (!batch || !resumesItsRequester(batch) || batch.status === "resuming_requester") return false;
  const now = new Date().toISOString();
  const text = reason === "archived" ? CHAT_ARCHIVED_INTERRUPTION : PARTICIPANT_REQUEST_STOPPED_BY_USER;
  const open = batch.items.some((item) => item.status === "pending_approval");
  const items = batch.items.map((item) => item.status === "pending_approval" ? { ...item, status: "interrupted" as const, error: text, updatedAt: now } : item);
  // Its status changes only with its items: one its resume set (failed) stays.
  updateParticipantRequestBatch(conversation, requestMessageId, (current) => ({
    ...current,
    ...(open ? { items, status: rollupParticipantRequestStatus(items) } : {}),
    requesterResumeEnded: { reason, at: now },
    updatedAt: now
  }));
  for (const approval of chatAppToolApprovals(conversation)) {
    if (approval.status === "pending" && isParticipantRequestApprovalRequest(approval.request) && approval.request.requestMessageId === requestMessageId) {
      upsertAppToolApproval(conversation, { ...approval, status: "denied", error: text, updatedAt: now } as ChatAppToolApproval);
    }
  }
  return true;
}

/**
 * Closes every own request of a member here that is to close now
 * (questionCloseReason). Once the chat is archived, only those still open:
 * one an item of which has not ended, with the main session's other tasks of
 * that turn (they resume it together). One whose items all ended is either
 * settled history (its resume was skipped long ago: denied, interrupted, too
 * old, its requester gone), left as it is, or still to resume its requester,
 * and that resume sees the archive and ends it (RequesterResumes).
 */
export function closeEndedQuestions(conversation: Conversation, writtenHere: (message: ChatMessage) => boolean, view: RequestView = requestView(conversation)): ClosedQuestion[] {
  const closed: ClosedQuestion[] = [];
  const archived = conversation.metadata.archived === true;
  const openTurns = new Set<string>();
  if (archived) {
    for (const message of view.requests) {
      const batch = message.metadata!.participantRequest!;
      if (batch.delegation?.turnId && participantRequestHasUnfinishedItems(batch)) openTurns.add(batch.delegation.turnId);
    }
  }
  for (const message of view.requests) {
    const batch = message.metadata!.participantRequest!;
    if (!resumesItsRequester(batch) || batch.status === "resuming_requester") continue;
    if (archived ? !participantRequestHasUnfinishedItems(batch) && !(batch.delegation?.turnId && openTurns.has(batch.delegation.turnId)) : !batch.servesRequestId) continue;
    if (!writtenHere(message)) continue;
    const reason = questionCloseReason(conversation, batch, view);
    if (reason && closeQuestion(conversation, message.id, reason)) closed.push({ requestMessageId: message.id, reason });
  }
  return closed;
}

/** Ends an item that waits on its member's own requests as the User stopped
 *  it. False when it does not wait. */
export function stopWaitingItem(conversation: Conversation, requestMessageId: string, participantId: string): boolean {
  const batch = messageById(conversation, requestMessageId)?.metadata?.participantRequest;
  const item = batch?.items.find((candidate) => candidate.targetParticipantId === participantId);
  if (!batch || !item || !itemWaitsOnOwnQuestions(conversation, item)) return false;
  const now = new Date().toISOString();
  const items = batch.items.map((candidate) => candidate === item ? { ...candidate, status: "interrupted" as const, error: requestStopText(conversation), updatedAt: now } : candidate);
  updateParticipantRequestBatch(conversation, requestMessageId, (current) => ({ ...current, items, status: rollupParticipantRequestStatus(items), updatedAt: now }));
  return true;
}

/** The items of this chat that wait on their members' own requests (not
 *  those whose members wait for answers to a task's cards: nothing of theirs
 *  runs, and a Stop leaves the cards). */
export function waitingItems(conversation: Conversation, view: RequestView = requestView(conversation)): Array<{ requestMessageId: string; participantId: string }> {
  return view.requests.flatMap((message) => message.metadata!.participantRequest!.items
    .filter((item) => itemWaitsOnOwnQuestions(conversation, item, view) && !view.message(item.replyMessageId)?.metadata?.requestAnswer?.onTaskCards)
    .map((item) => ({ requestMessageId: message.id, participantId: item.targetParticipantId })));
}
