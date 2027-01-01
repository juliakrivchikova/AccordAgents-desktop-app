import type { ChatMessage, Conversation } from "../../../../shared/types";
import { taskBlockOf, taskCardNoticeOf, turnSourceIds } from "../../../../shared/taskCards";
import { chatUserQuestionSet, keepsWorking } from "../../../../shared/userQuestions";
import { isTakenBackReply } from "../../../../shared/waitingMessages";
import { chatAppToolApprovals } from "../approvals/approvalRecords";
import { repliesOfRun } from "../compaction/compactionText";
import { runIdBase } from "../compaction/selfCompactionMarks";
import { PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION } from "../constants";
import { servedRequestId } from "../requests/requestAnswers";
import { isOpenParticipantRequestStatus } from "../requests/requestRecords";
import { INTERRUPTED_REPLY_TEXT } from "./interruptions";

export interface CutRun {
  runId: string;
  /** The message its turn answers. */
  triggerId?: string;
  /** Its CLI took that message (ActiveRuns.cliHas): the member's session has it. */
  taken?: boolean;
}

/** A member's work as it stood when the app ended (WorkingMembers). */
export interface CutWork {
  conversationId: string;
  participantId: string;
  /** Its turns, running and waiting. */
  runs: CutRun[];
  /** Background work ran after its turns: the replies that started it. */
  backgroundOf?: string[];
  /** When this was stored, the last time any member's work changed. */
  at?: string;
}

/** A turn that has a member go on with what the app's end cut. */
export interface CutTurn {
  /** The turns it goes on from. */
  runIds: string[];
  /** What they answered. */
  source?: ChatMessage;
  /** "started": it was at work; "waiting": it had not been given the
   *  message yet; "background": its turns had ended, and background work
   *  ran on. */
  kind: "started" | "waiting" | "background";
  /** How many times in a row the app's end cut it before this one. */
  times: number;
}

/**
 * The turns a member goes on in after the app's end cut its work: one for
 * each request it was at (its reply there is the answer its requester waits
 * for), one for everything else it was at, and one for each message it had
 * not been given. None for a turn that ended by itself or by a Stop, waits
 * for the User's answer to its question (which starts it), is started again
 * by the app itself (a follow-up's wake), or was gone on with since: by
 * Continue on its task, an earlier decision here, or a message of the User's
 * to the member after the app ended.
 */
export function cutTurnsOf(conversation: Conversation, work: CutWork): CutTurn[] {
  const started = new Map<string, CutTurn>();
  const waiting: CutTurn[] = [];
  for (const run of work.runs) {
    const turn = cutTurnOf(conversation, work, run);
    if (turn?.kind === "waiting") waiting.push(turn);
    if (turn?.kind !== "started") continue;
    const request = servedRequestId(conversation, turn.source, work.participantId) ?? "";
    const known = started.get(request);
    started.set(request, known ? { ...known, runIds: [...known.runIds, ...turn.runIds], times: Math.max(known.times, turn.times) } : turn);
  }
  const turns = [...started.values(), ...waiting];
  if (turns.length > 0 || !work.backgroundOf || work.runs.some(({ runId }) => questionWaits(conversation, work.participantId, runId))) return turns;
  const source = work.backgroundOf.flatMap((id) => messageById(conversation, id) ?? []).at(-1);
  const since = conversation.messages.some((message) => message.role === "participant" && message.participantId === work.participantId && isAfter(message, work));
  const times = Math.max(0, ...work.backgroundOf.map((id) => timesCut(conversation, work.participantId, messageById(conversation, id)?.metadata?.runId)));
  return since ? [] : [{ runIds: [], ...(source ? { source } : {}), kind: "background", times }];
}

function cutTurnOf(conversation: Conversation, work: CutWork, run: CutRun): CutTurn | undefined {
  const { participantId } = work;
  const replies = repliesOfRun(conversation, participantId, run.runId);
  const reply = replies.find(cutReply);
  if (replies.length > 0 && !reply) return undefined;
  const triggerId = run.triggerId ?? reply?.metadata?.sourceMessageId;
  const trigger = messageById(conversation, triggerId);
  const wake = trigger?.metadata?.followUpWake;
  // A reply its CLI began by itself may answer nothing the chat has. A turn
  // with no reply yet and no message known waited for the User's server,
  // which starts it again by itself (ServerTurns.startServerTurn).
  if ((triggerId ? !trigger : !reply) || (wake && !wake.ran && !wake.notRun) || !stillAsked(conversation, trigger, participantId)) return undefined;
  if (questionWaits(conversation, participantId, run.runId) || wentOnSince(conversation, work, run.runId, trigger)) return undefined;
  const byItself = trigger?.participantId === participantId;
  const times = Math.max(timesCut(conversation, participantId, run.runId), byItself ? timesCut(conversation, participantId, trigger.metadata?.runId) : 0);
  // One its CLI began as its background work ended stands next to the reply
  // that started that work: there is no message to give again.
  if (!run.taken && trigger && !byItself) return { runIds: [run.runId], source: trigger, kind: "waiting", times };
  // A line that had it go on after an earlier end of the app leads to what
  // it was at then: lines never pile up between a turn and its request.
  const source = trigger?.metadata?.goesOnAfterRestart ? messageById(conversation, trigger.metadata.sourceMessageId) : trigger;
  return { runIds: [run.runId], ...(source ? { source } : {}), kind: "started", times };
}

/** How many times in a row the app's end had cut what this run goes on with. */
function timesCut(conversation: Conversation, participantId: string, runId: string | undefined): number {
  if (!runId) return 0;
  return conversation.messages.map((message) => message.metadata?.goesOnAfterRestart)
    .find((line) => line?.participantId === participantId && runIdBase(line.runId) === runIdBase(runId))?.times ?? 0;
}

/** A reply the app's end cut, or that ended for a compaction the end cut. */
function cutReply(reply: ChatMessage): boolean {
  if (reply.metadata?.selfCompaction?.reason === "interrupted") return true;
  if (reply.status !== "error" || isTakenBackReply(reply) || reply.metadata?.terminalReason === "stop-unconfirmed") return false;
  return Boolean(reply.metadata?.endedByQuit || reply.metadata?.staleRunRecovery) || reply.content.trim() === INTERRUPTED_REPLY_TEXT;
}

/** Whether the request the turn answers, if any, still wants its answer: not
 *  answered another way, withdrawn or stopped. The User's own message does. */
function stillAsked(conversation: Conversation, trigger: ChatMessage | undefined, participantId: string): boolean {
  if (trigger?.role === "user") return true;
  const request = messageById(conversation, servedRequestId(conversation, trigger, participantId));
  const item = request?.metadata?.participantRequest?.items.find((candidate) => candidate.targetParticipantId === participantId);
  return !item || isOpenParticipantRequestStatus(item.status) || (item.status === "interrupted" && item.error === PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION);
}

/** Its CLI's question waits for the User: her answer has the member go on.
 *  One it worked on without (keepsWorking) does not stand for the turn cut. */
function questionWaits(conversation: Conversation, participantId: string, runId: string): boolean {
  return chatAppToolApprovals(conversation).some((approval) => approval.status === "pending" && approval.requesterParticipantId === participantId &&
    Boolean(approval.resumeContext?.runId) && runIdBase(approval.resumeContext!.runId!) === runIdBase(runId) &&
    Boolean(chatUserQuestionSet(approval.request)) && !keepsWorking(approval) && !taskBlockOf(approval));
}

function wentOnSince(conversation: Conversation, work: CutWork, runId: string, trigger: ChatMessage | undefined): boolean {
  const { messages } = conversation;
  const cut = new Set(work.runs.map((run) => runIdBase(run.runId)));
  return messages.slice(trigger ? messages.indexOf(trigger) + 1 : 0).some((message) => {
    const again = message.metadata?.goesOnAfterRestart;
    // Said, and its turn began: an end of the app in between leaves it to the next start.
    if (again) return again.participantId === work.participantId && again.cutRunIds.includes(runId) &&
      (cut.has(runIdBase(again.runId)) || repliesOfRun(conversation, work.participantId, again.runId).length > 0);
    if (message.role !== "participant" || message.participantId !== work.participantId || !isAfter(message, work) || cut.has(runIdBase(message.metadata?.runId ?? ""))) return false;
    return turnSourceIds(message).some((id) => {
      const source = messageById(conversation, id);
      if (!source) return false;
      const answer = taskCardNoticeOf(source);
      return source.id === trigger?.id || (answer?.kind === "answer" && answer.cardKind === "failure") || (source.role === "user" && isAfter(source, work));
    });
  });
}

function isAfter(message: ChatMessage, { at }: CutWork): boolean {
  return Boolean(at) && message.createdAt > at!;
}

function messageById(conversation: Conversation, id: string | undefined): ChatMessage | undefined {
  return id ? conversation.messages.find((message) => message.id === id) : undefined;
}

/** What a member reads as it goes on. Never worded as a requester's resume
 *  (PARTICIPANT_REQUEST_AUTO_RESUME_PREFIX). `others`: members of the chat
 *  that go on at the same time. */
export function goOnAfterRestartText(handle: string, kind: CutTurn["kind"], others: readonly string[]): string {
  const left = "If nothing is left to do, say so in one line.";
  const said = {
    started: "The app ended and started again while you were working. Your turn was cut short, and your process ended with the commands and the background work it ran. "
      + "Go on where you left off. Before you repeat anything that changes something (a command, a message, a commit, a payment), check whether it already took effect; if you cannot tell, say so instead of repeating it. " + left,
    waiting: "The app ended and started again before you were given this message.",
    background: "The app ended and started again. Your last turn was over, but the background work it left running ended with your process. Start it again only if you still need it. " + left
  }[kind];
  return [
    `@${handle} goes on after a restart of the app.`,
    said,
    ...(others.length > 0 ? [`Going on at the same time, each with its own work: ${others.map((other) => `@${other}`).join(", ")}. Do not give them that work again: their answers reach you as usual.`] : [])
  ].join("\n");
}
