import {
  PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION, PARTICIPANT_REQUEST_STOPPED_BY_MAIN, PARTICIPANT_REQUEST_STOPPED_BY_USER
} from "../main/services/chat/constants";
import type { ChatMessage, ChatParticipantRequestItem } from "../shared/types";

/** A task's request whose member's turn on it ended without its member being
 *  able to move the task (the User, 2026-12-02): stopped, failed, cut off. */
export interface TaskTurnEnd {
  taskId: string;
  /** The member the request went to: the task's assignee. */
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

/**
 * The task requests a change of a request message ended (an item with a
 * task went from open to interrupted or failed), and where each task goes.
 * A request withdrawn, cut for a message delivered now (its member goes
 * on), or ended by the chat's archive (followChats moves those tasks) is
 * none of these.
 */
export function taskTurnEnds(previous: Pick<ChatMessage, "metadata"> | undefined, message: Pick<ChatMessage, "metadata">): TaskTurnEnd[] {
  const items = message.metadata?.participantRequest?.items ?? [];
  const before = new Map((previous?.metadata?.participantRequest?.items ?? []).map((item) => [item.targetParticipantId, item]));
  const ends: TaskTurnEnd[] = [];
  for (const item of items) {
    const was = before.get(item.targetParticipantId);
    if (!item.taskId || !was || !OPEN.has(was.status) || (item.status !== "interrupted" && item.status !== "failed")) continue;
    const end = item.status === "interrupted" ? interruption(item.error) : failure(item.error);
    if (end) ends.push({ taskId: item.taskId, participantId: item.targetParticipantId, ...end });
  }
  return ends;
}

function interruption(error: string | undefined): Pick<TaskTurnEnd, "to" | "note"> | undefined {
  if (error === PARTICIPANT_REQUEST_STOPPED_BY_USER) return { to: "paused", note: "Stopped by you" };
  if (error === PARTICIPANT_REQUEST_STOPPED_BY_MAIN) return { to: "paused", note: "Stopped by the main session" };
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
