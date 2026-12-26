import { chatInterimPostsOf } from "./interimPosts";
import { THOUGHT_LABEL } from "./sessionsActivity";
import type { ChatMessage } from "./types";

/** The note the app itself adds under a reply that left work running
 *  (noteClaudeBackgroundWorkStillRunning): no step of the member's. */
const LEFT_RUNNING_NOTE = /^Running in the background: /;

/** A finished reply with nothing in it: no words, steps, posts, pictures,
 *  tasks, questions or cards. A part of a turn the User's next message joined
 *  (ChatMessageMetadata.turnContinues), or a step Claude Code started and
 *  ended by itself with nothing to do (replies kept from before the app left
 *  those out), or a turn a notice woke that thought and had nothing to say.
 *  As in the CLI's transcript, no row is drawn for it. */
export function isEmptyFinishedReply(message: ChatMessage): boolean {
  if (message.role !== "participant" || message.status !== "done" || message.content.trim()) return false;
  const metadata = message.metadata;
  // A turn of the main session with nothing new, or a member's message it handled, keeps its line.
  if (!metadata || metadata.nothingNew || metadata.handledMemberIds?.length) return false;
  const steps = (metadata.activityEvents ?? []).filter((event) =>
    !(event.kind === "status" && LEFT_RUNNING_NOTE.test(event.label)) && !THOUGHT_LABEL.test(event.label));
  return steps.length === 0 && !metadata.processingTranscript?.content?.trim() &&
    !(Array.isArray(metadata.plan) && metadata.plan.length > 0) && !metadata.fileChanges?.files?.length &&
    chatInterimPostsOf(message).length === 0 && !(Array.isArray(metadata.imageAttachments) && metadata.imageAttachments.length > 0) &&
    !metadata.pendingChoice && !metadata.participantRequest && !metadata.pendingMentions?.length && !metadata.urgentAlert &&
    !metadata.accordResolution && !metadata.artifactEventId && !metadata.missingProjectCopy && !metadata.compaction &&
    !metadata.nativeCommand && Object.keys(metadata.reactions ?? {}).length === 0;
}
