import { machineWaitingText } from "../../../shared/machineWaitingText";
import type { ChatMessage } from "../../../shared/types";
import { statusShownAsLine } from "./chat-sessions-activity";
import type { ChatMessageDerived } from "./chat-message-derived";
import type { AppText } from "@/renderer/lib/i18n";

/**
 * What a running reply of a member on a machine says while the machine has
 * not taken its turn yet ("Waiting for Mac mini · updating to …"), shown as
 * its live step line under "Working for" (the User, 2026-12-22). It shows
 * until the reply shows a line of its own, and never again after it: a bare
 * bubble between the two lines made the timeline below it shake (the User,
 * 2026-12-21).
 */
export function machineWaitOf(message: ChatMessage, d: ChatMessageDerived): AppText | undefined {
  const pending = d.isStreaming ? message.metadata?.machinePending : undefined;
  if (!pending) return undefined;
  if (!OWN_LINE_SHOWN.has(message.id) && replyShowsOwnLine(d)) {
    OWN_LINE_SHOWN.add(message.id);
    if (OWN_LINE_SHOWN.size > 500) OWN_LINE_SHOWN.delete(OWN_LINE_SHOWN.values().next().value!);
  }
  if (OWN_LINE_SHOWN.has(message.id) || d.stopPending || d.queuedBehind || d.heldForUser || message.metadata?.cloudRunPreparation) return undefined;
  return machineWaitingText(pending.machineName, pending.reason);
}

/** Replies that showed a line of their own in this window: kept across a
 *  remount (scrolling, another chat opened and back), so their wait never
 *  shows again. */
const OWN_LINE_SHOWN = new Set<string>();

/** Whether the running reply shows a line of its own: a step, its words, a
 *  post, its plan, where its run stands (as ChatSessionsRunningReply shows
 *  it), or in the classic view the step its progress names (as
 *  StreamingContentWithInterimPosts shows it). */
function replyShowsOwnLine(d: ChatMessageDerived): boolean {
  return d.liveActivityEvents.length > 0 || Boolean(d.streamedContent?.trim()) || d.interimPosts.length > 0 || Boolean(d.livePlan?.length) ||
    statusShownAsLine(d.streamedRemoteRunStatus?.label) ||
    (!d.sessions && Boolean(d.streamedActivity) && d.streamedActivity !== (d.streamedRemoteRunStatus?.label || "Thinking"));
}
