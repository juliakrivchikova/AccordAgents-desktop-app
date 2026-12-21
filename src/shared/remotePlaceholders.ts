import { writesReplyBegunBefore } from "./timelineBottom";
import type { ChatMessage, ChatMessageMetadata, ChatParticipant } from "./types";

/** What a bubble shown here for a member on another device says from its
 *  first frame, as that device goes on to say it: waiting in the member's
 *  queue behind the reply it is writing (turnQueued), else waiting for its
 *  machine (a cloud member's preparation speaks first). A bare one put her
 *  waiting message above the running reply and changed its height with each
 *  stage (the User, 2026-12-21: «я отправляю сообщение и оно сначала в одном
 *  месте отображается, потом в другом»). */
export function remotePlaceholderMarks(
  messages: readonly ChatMessage[], participant: Pick<ChatParticipant, "id" | "homeMachineId" | "cloudRun">,
  trigger: Pick<ChatMessage, "createdAt">, machinePending: () => NonNullable<ChatMessageMetadata["machinePending"]>
): Pick<ChatMessageMetadata, "turnQueued" | "machinePending"> {
  if (writesReplyBegunBefore(messages, participant.id, trigger)) return { turnQueued: true };
  return participant.cloudRun && !participant.homeMachineId ? {} : { machinePending: machinePending() };
}

const WAIT_MARKS = ["machinePending", "cloudRunPreparation", "stopPending", "queuedBehind"] as const;

/** What a member's own bubble no longer waits for: all once it ended, its
 *  machine once it shows words or steps (a reopened chat never says it again). */
export function endedWaitMarks(bubble: Pick<ChatMessage, "status" | "content" | "metadata">): readonly string[] {
  if (bubble.status !== "pending") return WAIT_MARKS;
  return bubble.content.trim() || bubble.metadata?.activityEvents?.length ? ["machinePending"] : [];
}

/** The member's own bubble, under another id than the placeholder shown for
 *  it here, goes on saying what the placeholder said while the turn waits. */
export function withPlaceholderWaitMarks(bubble: ChatMessage, placeholder: ChatMessage | undefined): ChatMessage {
  const ended = endedWaitMarks(bubble);
  const kept = WAIT_MARKS.filter((key) => key !== "queuedBehind" && !ended.includes(key) && bubble.metadata?.[key] === undefined && placeholder?.metadata?.[key] !== undefined);
  return kept.length ? { ...bubble, metadata: { ...bubble.metadata, ...Object.fromEntries(kept.map((key) => [key, placeholder?.metadata?.[key]])) } } : bubble;
}
