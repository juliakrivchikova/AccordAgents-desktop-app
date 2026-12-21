import { writesReplyBegunBefore } from "./timelineBottom";
import type { ChatMessage, ChatMessageMetadata, ChatParticipant } from "./types";

/** What a bubble shown here for a member on another device says from its first frame, as that device goes on to say it: queued
 *  behind the reply it writes, else waiting for its machine (a cloud member's preparation speaks first). A bare one moved her
 *  message and changed height (the User, 2026-12-21: «я отправляю сообщение и оно сначала в одном месте отображается, потом в другом»). */
export function remotePlaceholderMarks(messages: readonly ChatMessage[], participant: Pick<ChatParticipant, "id" | "homeMachineId" | "cloudRun">,
  trigger: Pick<ChatMessage, "createdAt">, machinePending: () => NonNullable<ChatMessageMetadata["machinePending"]>): Pick<ChatMessageMetadata, "turnQueued" | "machinePending"> {
  if (writesReplyBegunBefore(messages, participant.id, trigger)) return { turnQueued: true };
  return participant.cloudRun && !participant.homeMachineId ? {} : { machinePending: machinePending() };
}

const WAIT_MARKS = ["machinePending", "cloudRunPreparation", "stopPending", "queuedBehind"] as const;

/** What a member's own bubble no longer waits for: all once it ended, its machine once it shows words or steps (a reopened chat never says it again). */
export function endedWaitMarks(bubble: Pick<ChatMessage, "status" | "content" | "metadata">): readonly string[] {
  return bubble.status !== "pending" ? WAIT_MARKS : bubble.content.trim() || bubble.metadata?.activityEvents?.length ? ["machinePending"] : [];
}

/** The member's own bubble, under another id than its placeholder here, goes on saying what the placeholder said while the turn waits. */
export function withPlaceholderWaitMarks(bubble: ChatMessage, placeholder: ChatMessage | undefined): ChatMessage {
  const ended = endedWaitMarks(bubble);
  const kept = WAIT_MARKS.filter((key) => key !== "queuedBehind" && !ended.includes(key) && bubble.metadata?.[key] === undefined && placeholder?.metadata?.[key] !== undefined);
  return kept.length ? { ...bubble, metadata: { ...bubble.metadata, ...Object.fromEntries(kept.map((key) => [key, placeholder?.metadata?.[key]])) } } : bubble;
}
