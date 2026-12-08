import {
  PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION, PARTICIPANT_REQUEST_STOPPED_BY_USER
} from "../main/services/chat/constants";
import { INTERRUPTED_REPLY_TEXT } from "../main/services/chat/runs/interruptions";
import type { ChatMessage, ChatParticipantRequestItem } from "../shared/types";
import { isTakenBackReply } from "../shared/waitingMessages";

/** A member's turn that ended without its member being able to move its task
 *  (the User, 2026-12-02): stopped, failed, cut off. */
export interface TaskTurnEnd {
  /** The task its request was given with. None: a turn given without one (a
   *  question, the User's own message to it, its own follow-up), which ends
   *  its work on every task of it in the chat's Working column. */
  taskId?: string;
  /** The member whose turn it was: the task's assignee. */
  participantId: string;
  /** The Paused column after a Stop; a Blocked one after a failure or a cut-off turn. */
  to: "paused" | "blocked";
  /** Why, on its card and in its history. */
  note: string;
}

/** Statuses of an item whose member had not finished with it. */
const OPEN: ReadonlySet<ChatParticipantRequestItem["status"]> = new Set(["pending_approval", "running"]);

/** The longest reset time quoted from a usage limit's words. */
const RESET_MAX_CHARS = 60;

/** How much of a failed reply's end is read for its error: what the member
 *  wrote before it stays above. */
const REPLY_ERROR_TAIL_CHARS = 600;

/** How a reply the chat's archive stopped ends (memberStoppedText,
 *  CHAT_ARCHIVED_INTERRUPTION). */
const ARCHIVED_STOP = /\binterrupted: the chat was archived\./i;

type TurnMessage = Pick<ChatMessage, "id" | "role" | "participantId" | "status" | "content" | "metadata">;

/**
 * The turns a change of a message ended, and where their tasks go: a
 * request's item that went from open to interrupted or failed (the request
 * message), and a member's reply that went from running to an error that is
 * not a request's (the User's own message to it, its follow-up). A member
 * with another turn still running in the chat (`messages`) works on: none of
 * its ends count. A request withdrawn, cut for a message delivered now (its
 * member goes on), or ended by the chat's archive (followChats moves those
 * tasks) is none of these.
 */
export function taskTurnEnds(previous: TurnMessage | undefined, message: TurnMessage, messages?: readonly TurnMessage[]): TaskTurnEnd[] {
  const ends = [...requestEnds(previous, message), ...replyEnds(previous, message)];
  if (!messages) return ends;
  return ends.filter((end) => !messages.some((other) =>
    other.id !== message.id && other.role === "participant" && other.participantId === end.participantId && other.status === "pending"));
}

function requestEnds(previous: TurnMessage | undefined, message: TurnMessage): TaskTurnEnd[] {
  const items = message.metadata?.participantRequest?.items ?? [];
  const before = new Map((previous?.metadata?.participantRequest?.items ?? []).map((item) => [item.targetParticipantId, item]));
  const ends: TaskTurnEnd[] = [];
  for (const item of items) {
    const was = before.get(item.targetParticipantId);
    if (!was || !OPEN.has(was.status) || (item.status !== "interrupted" && item.status !== "failed")) continue;
    // A request given without a task counts once its member's turn on it ran.
    if (!item.taskId && (was.status !== "running" || !item.replyMessageId)) continue;
    // A failed item holds its reply's whole text: why it failed is at its end.
    const end = item.status === "interrupted" ? interruption(item.error) : failure(item.error?.slice(-REPLY_ERROR_TAIL_CHARS));
    if (end) ends.push({ ...(item.taskId ? { taskId: item.taskId } : {}), participantId: item.targetParticipantId, ...end });
  }
  return ends;
}

/** A member's reply that ended its turn with an error, not answering a
 *  request (whose item says how it ended, requestEnds). */
function replyEnds(previous: TurnMessage | undefined, message: TurnMessage): TaskTurnEnd[] {
  if (message.role !== "participant" || !message.participantId || previous?.status !== "pending" || message.status !== "error") return [];
  const metadata = message.metadata ?? {};
  if (metadata.requestAnswer && metadata.requestAnswer.state !== "follow-up") return [];
  // Its turn goes on (in a message's reply, or after its own compaction), or
  // its machine never confirmed the Stop: it may still work. A message the
  // User took back before its turn began stopped nothing: the member works on.
  if (metadata.turnContinues || metadata.terminalReason === "stop-unconfirmed" || isTakenBackReply(message)) return [];
  if (metadata.selfCompaction && metadata.runId && metadata.terminalReason !== "user-stopped") return [];
  const text = message.content ?? "";
  // Ended by the chat's archive (followChats moves those tasks).
  if (ARCHIVED_STOP.test(text)) return [];
  const end: Pick<TaskTurnEnd, "to" | "note"> = metadata.staleRunRecovery || text.trim() === INTERRUPTED_REPLY_TEXT
    ? { to: "blocked", note: "Interrupted" }
    : metadata.terminalReason === "user-stopped" ? { to: "paused", note: "Stopped by you" } : failure(text.slice(-REPLY_ERROR_TAIL_CHARS));
  return [{ participantId: message.participantId, ...end }];
}

function interruption(error: string | undefined): Pick<TaskTurnEnd, "to" | "note"> | undefined {
  if (error === PARTICIPANT_REQUEST_STOPPED_BY_USER) return { to: "paused", note: "Stopped by you" };
  // A quit, a crash or a restart of the device it ran on.
  if (error === PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION) return { to: "blocked", note: "Interrupted" };
  return undefined;
}

/** A failed turn: a usage limit (with when it resets, in the CLI's own
 *  words), the turn's time limit, or any other error of its CLI. */
function failure(error: string | undefined): Pick<TaskTurnEnd, "to" | "note"> {
  const text = (error ?? "").replace(/\s+/g, " ").trim();
  if (/\b(?:usage|rate|session|weekly|5-hour|daily) limit\b|\bhit your (?:\w+ )?limit\b|\blimit reached\b|\bquota\b/i.test(text)) {
    const reset = /\b(?:resets?|try again)( at| in| on)? ([^.·|()\n]+(?:\([^)]{1,40}\))?)/i.exec(text);
    const when = reset?.[2]?.trim().slice(0, RESET_MAX_CHARS);
    if (!when) return { to: "blocked", note: "Usage limit" };
    return { to: "blocked", note: reset?.[1]?.trim().toLowerCase() === "in" ? `Usage limit · resets in ${when}` : `Usage limit until ${when}` };
  }
  if (/\btimed out after\b/i.test(text)) return { to: "blocked", note: "Timed out" };
  if (/did not start on this request/i.test(text)) return { to: "blocked", note: "Did not start" };
  return { to: "blocked", note: "CLI error" };
}
