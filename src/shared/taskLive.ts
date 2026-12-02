import { buildChatParticipantStatusMap } from "./chatRosterStatus";
import { sessionsMembersWaitingSince } from "./mainSessionView";
import type { TaskLive, TaskLiveState } from "./tasks";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, Conversation } from "./types";

/**
 * How a task's assignee is doing, from its chat as the app has it: the same
 * data the side panel's member rows use (running, waiting for the User's
 * answer on a card of its own), or that it left the chat, or that the chat
 * went to the archive. A member at work on another of its tasks neither
 * runs nor waits for the User on this one (workingTaskOf).
 */
export function taskLiveFor(
  conversation: Pick<Conversation, "metadata" | "messages">,
  participantId: string,
  previous: TaskLive | undefined,
  /** The live step line its CLI shows now, while it runs. */
  step: string | undefined,
  now: string,
  /** The task this is for, and the one its member works on now (workingTasks). */
  onTask?: { taskId: string; working: string | undefined }
): TaskLive {
  const since = (state: TaskLiveState, at = now): string => previous?.state === state ? previous.since : at;
  if (conversation.metadata.archived === true) return { state: "archived", since: since("archived") };
  const participants = (conversation.metadata.participants ?? []) as ChatParticipant[];
  if (!participants.some((participant) => participant.id === participantId)) return { state: "removed", since: since("removed") };
  if (onTask && worksOnAnother(onTask.working, onTask.taskId)) return { state: "idle", since: since("idle") };
  const approvals = Array.isArray(conversation.metadata.pendingAppToolApprovals)
    ? conversation.metadata.pendingAppToolApprovals as ChatAppToolApproval[]
    : undefined;
  const waitingSince = sessionsMembersWaitingSince(conversation.messages, approvals).get(participantId);
  if (waitingSince) return { state: "waiting", since: since("waiting", waitingSince) };
  const status = buildChatParticipantStatusMap(conversation as Conversation).get(participantId);
  if (status === "running" || status === "compacting" || status === "background" || status === "pending") {
    return { state: "running", ...(step ? { step } : {}), since: since("running") };
  }
  return { state: "idle", since: since("idle") };
}

/** Whether two live states read the same on a card. */
export function sameTaskLive(left: TaskLive | undefined, right: TaskLive | undefined): boolean {
  return left?.state === right?.state && left?.step === right?.step && left?.since === right?.since;
}

/** The task a member works on now: that of the latest request with a task
 *  it was given, while it is still at it. Its plan, step and cards are that
 *  task's, not those of its other open tasks. */
export function workingTaskOf(messages: readonly Pick<ChatMessage, "metadata">[], participantId: string): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index].metadata?.participantRequest?.items
      .find((candidate) => candidate.targetParticipantId === participantId && candidate.taskId);
    if (item) return item.status === "running" ? item.taskId : undefined;
  }
  return undefined;
}

/** The task each member works on now (workingTaskOf), in one pass. */
export function workingTasks(messages: readonly Pick<ChatMessage, "metadata">[]): Map<string, string> {
  const seen = new Set<string>();
  const working = new Map<string, string>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    for (const item of messages[index].metadata?.participantRequest?.items ?? []) {
      if (!item.taskId || seen.has(item.targetParticipantId)) continue;
      seen.add(item.targetParticipantId);
      if (item.status === "running") working.set(item.targetParticipantId, item.taskId);
    }
  }
  return working;
}

/** Whether a member's work now belongs to another of its tasks than this one. */
export function worksOnAnother(working: string | undefined, taskId: string | undefined): boolean {
  return Boolean(working && taskId && working !== taskId);
}
