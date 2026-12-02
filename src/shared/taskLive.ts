import { buildChatParticipantStatusMap } from "./chatRosterStatus";
import { sessionsMembersWaitingSince } from "./mainSessionView";
import type { TaskLive, TaskLiveState } from "./tasks";
import type { ChatAppToolApproval, ChatParticipant, Conversation } from "./types";

/**
 * How a task's assignee is doing, from its chat as the app has it: the same
 * data the side panel's member rows use (running, waiting for the User's
 * answer on a card of its own), or that it left the chat, or that the chat
 * went to the archive.
 */
export function taskLiveFor(
  conversation: Pick<Conversation, "metadata" | "messages">,
  participantId: string,
  previous: TaskLive | undefined,
  /** The live step line its CLI shows now, while it runs. */
  step: string | undefined,
  now: string
): TaskLive {
  const since = (state: TaskLiveState, at = now): string => previous?.state === state ? previous.since : at;
  if (conversation.metadata.archived === true) return { state: "archived", since: since("archived") };
  const participants = (conversation.metadata.participants ?? []) as ChatParticipant[];
  if (!participants.some((participant) => participant.id === participantId)) return { state: "removed", since: since("removed") };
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
