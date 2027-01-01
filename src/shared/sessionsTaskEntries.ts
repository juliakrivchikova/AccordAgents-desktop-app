// What the main session handed its members in a turn, as the sessions view
// lists it under that turn's reply (docs/main-session.md): a row for each task
// and each plain message. Pure rules, the same for the desktop and the phone.

import type { ChatParticipantRosterStatus } from "./chatParticipantStatus";
import { type AppText, appSentence } from "./i18n/appText";
import { withoutLeadingMention } from "./mainSession";
import {
  firstTextLine, sessionsMemberTitle, sessionsOwnRequestWaitLabel, sessionsTaskDurationMs, sessionsTaskReplyLine, sessionsTaskStatus, sessionsTaskWaitsOn,
  SESSIONS_WORK_STATUS_LABELS, type SessionsMemberActivity, type SessionsWorkStatus
} from "./mainSessionView";
import type { ChatMessage, ChatParticipantRequestBatch, ChatParticipantRequestItem } from "./types";

/** One task or message of a request as the sessions view shows it: whom it
 *  went to, its title, its state, since when it runs, how long it took and one
 *  line of its result or error. Worked out once per change of the loaded chat. */
export interface SessionsTaskEntry {
  messageId: string;
  item: ChatParticipantRequestItem;
  /** The task's; a message's: the title of the member it went to. */
  title: string;
  /** Only a message has it: the beginning of its text. Its row names the
   *  member and shows neither a state nor a time, which are those of the
   *  member's whole turn (the User, 2027-01-01). */
  messageText?: string;
  status: Exclude<SessionsWorkStatus, "idle">;
  /** While it runs: when its member's work on it started. */
  since?: string;
  /** Once it ended: how long it took. */
  durationMs?: number;
  /** One line of the member's reply, or of why it failed; "Stopped" for a
   *  stopped task. */
  line?: string;
  /** The line is a state, not words of the member (shown muted). */
  lineMuted?: true;
  /** What its member wrote on it on its own after it answered (a background
   *  command finished), under its first answer (the User, 2026-11-28). */
  followUpLine?: string;
}

/** How a follow-up's line starts, under the task's first answer. */
export const SESSIONS_FOLLOW_UP_PREFIX = "Follow-up: ";

/** Whether the main session only wrote to the member
 *  (app_chat_request_participants). A task it gave (app_chat_delegate_task)
 *  says so by itself: one that made its member by `delegation`, one for a
 *  member already in the chat by its title and its id on the board. A request
 *  the app made from a mention is no message of its own. */
export function isPlainMemberMessage(
  batch: Partial<Pick<ChatParticipantRequestBatch, "source" | "delegation">>,
  item: Pick<ChatParticipantRequestItem, "title" | "taskId">
): boolean {
  return batch.source !== "inferred" && !batch.delegation && !item.title && !item.taskId;
}

/** How a message begins, without the mention of its member it may start with;
 *  empty when nothing else is there (the phone gets the first line alone). */
export function sessionsMessageText(prompt: string, targetHandle: string): string {
  const text = withoutLeadingMention(prompt, targetHandle);
  return /^@\S+$/.test(text.trim()) ? "" : firstTextLine(text);
}

/** What is said under the title: its line, else its state where nothing else
 *  on the row says it (a message has no dot; on the phone, a task too). */
export function sessionsSaidUnder({ line, status }: Pick<SessionsTaskEntry, "line" | "status">): string | undefined {
  return line ?? (status === "waiting" || status === "failed" ? SESSIONS_WORK_STATUS_LABELS[status] : undefined);
}

/** The summary over the rows of a reply: its tasks and its messages, counted apart. */
export function sessionsDelegationSummary(entries: readonly Pick<SessionsTaskEntry, "messageText">[]): AppText {
  const messages = entries.filter((entry) => entry.messageText !== undefined).length;
  const tasks = entries.length - messages;
  const delegated = `Delegated ${tasks} ${tasks === 1 ? "task" : "tasks"}`;
  const sent = `${messages} ${messages === 1 ? "message" : "messages"}`;
  if (messages === 0) return appSentence(delegated);
  return appSentence(tasks === 0 ? `Sent ${sent}` : `${delegated}, sent ${sent}`);
}

export function sessionsTaskEntries(
  message: Pick<ChatMessage, "id">,
  batch: Pick<ChatParticipantRequestBatch, "items"> & Partial<Pick<ChatParticipantRequestBatch, "source" | "delegation">>,
  statusById: ReadonlyMap<string, ChatParticipantRosterStatus>,
  activity: SessionsMemberActivity,
  messagesById: ReadonlyMap<string, ChatMessage>,
  /** The title the view names a member by (sessionsMemberTitle). */
  memberTitle: (participantId: string) => string,
  /** The sessions view's words for what the app wrote (why a task failed),
   *  without handles (sessionsViewText). */
  appText: (text: string) => string = (text) => text,
  /** The view's reading of a member's own words (its reply's line), by its
   *  mention rule (sessionsMentionText). */
  wordsText: (text: string) => string = (text) => text,
  /** Members held up by the User (sessionsMembersWaitingForUser): a task
   *  of theirs that runs waits for her, as their row in the side panel. */
  waitingForUser?: ReadonlySet<string>
): SessionsTaskEntry[] {
  return batch.items.map((item) => {
    const memberId = item.targetParticipantId;
    const isMessage = isPlainMemberMessage(batch, item);
    const memberStatus = statusById.get(memberId);
    // What holds its member up is the member's state, not a message's.
    const held = !isMessage && waitingForUser?.has(memberId) === true;
    const taskStatus = sessionsTaskStatus(item, isMessage && memberStatus === "pending" ? "running" : memberStatus, activity.finishedAt.get(memberId));
    const ownWait = taskStatus === "running" ? sessionsTaskWaitsOn(item, messagesById) : undefined;
    const status = taskStatus === "running" && (held || ownWait) ? "waiting" : taskStatus;
    const running = activity.runningSince.get(memberId);
    const durationMs = sessionsTaskDurationMs(item, messagesById);
    const replyLine = status === "done" ? sessionsTaskReplyLine(item, messagesById) : undefined;
    const followUpId = status === "done" ? item.followUpReplyMessageIds?.at(-1) : undefined;
    const followUpText = followUpId ? sessionsTaskReplyLine({ replyMessageId: followUpId }, messagesById) : undefined;
    const line = status === "done" ? (replyLine ? wordsText(replyLine) : replyLine)
      : status === "failed" ? appText(firstTextLine(item.error)) || undefined
        : status === "stopped" ? SESSIONS_WORK_STATUS_LABELS.stopped
          : ownWait ? sessionsOwnRequestWaitLabel(ownWait) : undefined;
    const common = {
      messageId: message.id,
      item,
      status,
      ...(line ? { line } : {}),
      ...(status === "stopped" ? { lineMuted: true as const } : {}),
      ...(followUpText ? { followUpLine: `${SESSIONS_FOLLOW_UP_PREFIX}${wordsText(followUpText)}` } : {})
    };
    if (isMessage) return { ...common, title: memberTitle(memberId), messageText: wordsText(sessionsMessageText(item.prompt, item.targetHandle)) };
    return {
      ...common,
      title: sessionsMemberTitle(undefined, item),
      ...(status === "running" ? { since: running && running >= item.createdAt ? running : item.createdAt } : {}),
      ...(status !== "running" && status !== "waiting" && durationMs !== undefined ? { durationMs } : {})
    };
  });
}
