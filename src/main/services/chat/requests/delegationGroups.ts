import { firstTextLine, sessionsTaskTitle } from "../../../../shared/mainSessionView";
import type {
  ChatMessage, ChatParticipant, ChatParticipantRequestBatch, ChatParticipantRequestItem, Conversation
} from "../../../../shared/types";
import { chatMessageTurnText } from "../../../../shared/interimPosts";
import {
  PARTICIPANT_REQUEST_CUT_BY_SEND_NOW, PARTICIPANT_REQUEST_STOPPED_BY_USER, PARTICIPANT_REQUEST_TAKEN_BACK, PARTICIPANT_REQUEST_WITHDRAWN,
  PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW
} from "../constants";
import { taskMoveNote } from "../tasks/chatTasks";

/** What a resume of the main session's tasks of one turn reads of their
 *  replies: each at most this long, all of them together at most the next. */
export const TASK_REPLY_PROMPT_MAX_CHARS = 12_000;

export const TASK_REPLIES_PROMPT_MAX_CHARS = 60_000;

/** At most this much of one reply's whole turn's text reaches the member
 *  that asked for it on its own (its prompt, the request's result and
 *  status): a turn may keep up to 2,000,000 characters of text. On the
 *  User's chat (2026-11-29) the longest of 8,095 was 45,000, most 1,300. */
export const REQUEST_REPLY_TEXT_MAX_CHARS = 32_000;

/** The requests one auto-resume answers, in chat order: the main
 *  session's tasks given in the same turn as this one (each a request of
 *  its own, app_chat_delegate_task), else this request alone. */
export function delegationTurnGroup(
  conversation: Conversation,
  requestMessage: ChatMessage,
  batch: ChatParticipantRequestBatch
): Array<{ message: ChatMessage; batch: ChatParticipantRequestBatch }> {
  const turnId = batch.delegation?.turnId;
  if (!turnId) {
    return [{ message: requestMessage, batch }];
  }
  const group = conversation.messages.flatMap((message) => {
    const candidate = message.metadata?.participantRequest;
    return candidate?.delegation?.turnId === turnId && candidate.requesterParticipantId === batch.requesterParticipantId &&
      candidate.resumeRequester && !candidate.completedInToolCall && !candidate.autoResumeMessageId
      ? [{ message, batch: candidate }]
      : [];
  });
  return group.length > 0 ? group : [{ message: requestMessage, batch }];
}

/** The line that resumes the main session after all the tasks of one turn
 *  ended: each task, whom it went to and how it ended. The replies come
 *  with the turn as untrusted context (extraPromptContextMessageIds). */
export function delegationGroupResumeText(
  conversation: Conversation,
  requester: ChatParticipant,
  group: Array<{ message: ChatMessage; batch: ChatParticipantRequestBatch }>,
  /** Answered tasks still in the board's work column, with its name
   *  (ChatTasks.stillInWork): their resume line asks to move them. */
  stillInWork: ReadonlyMap<string, string> = new Map(),
  /** Whether its member's background work on an answered task still runs
   *  (ChatTasks.backgroundWorkOn): its line says the work goes on. */
  backgroundOn: (item: ChatParticipantRequestItem) => boolean = () => false
): string {
  const items = group.flatMap((entry) => entry.batch.items);
  const moved = (item: ChatParticipantRequestItem): string => {
    const entry = group.find((candidate) => candidate.batch.items.includes(item));
    const note = entry ? taskMoveNote(conversation, entry.message, item) : "";
    if (item.taskId && item.status === "failed") return `${note}; AccordAgents blocks its task with a card that gives User the reason and Continue, so do not ask her whether to go on`;
    const answered = Boolean(item.taskId) && (item.status === "answered" || item.status === "completed");
    if (answered && backgroundOn(item)) return `${note}; its background work on task ${item.taskId} still runs: the work is not over, leave the task where it stands`;
    const column = answered ? stillInWork.get(item.taskId!) : undefined;
    return column ? `${note}; its task ${item.taskId} is still in ${column} on the board: move it to where the work stands (In review or Done) with app_tasks_update, or block it with app_tasks_block when it waits for an answer` : note;
  };
  const outcome = (item: ChatParticipantRequestItem): string => {
    const reply = item.replyMessageId ? conversation.messages.find((message) => message.id === item.replyMessageId) : undefined;
    const where = item.replyMessageId ? ` (message ${item.replyMessageId})` : "";
    switch (item.status) {
      case "answered":
      case "completed":
        return `answered${where}`;
      case "denied":
        return "denied";
      case "interrupted":
        // Why, when it was cut for a message to take now (its reply may hold
        // no words at all).
        if (item.error === PARTICIPANT_REQUEST_WITHDRAWN || item.error === PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW) return `withdrawn by you${where}`;
        if (item.error === PARTICIPANT_REQUEST_TAKEN_BACK) return "taken back by User before the member started on it (the member was not stopped)";
        return item.error === PARTICIPANT_REQUEST_STOPPED_BY_USER ? `stopped by User${where}`
          : item.error === PARTICIPANT_REQUEST_CUT_BY_SEND_NOW ? `interrupted${where}: ${item.error}` : `interrupted${where}`;
      default:
        // A reply carries its own error; without one, the app's reason.
        return reply ? `failed${where}` : `failed: ${firstTextLine(item.error, 200) || "no reply"}`;
    }
  };
  const one = items.length === 1;
  const oneTurn = one || (group[0]!.batch.delegation?.turnId !== undefined && group.every((entry) => entry.batch.delegation?.turnId === group[0]!.batch.delegation?.turnId));
  const oneReply = !one && items.every((item) => item.replyMessageId && item.replyMessageId === items[0]!.replyMessageId);
  return [
    `Auto-resumed @${requester.handle} after member request.`,
    one ? "The task you gave has ended:" : oneTurn ? `All ${items.length} tasks you gave in one turn have ended:`
      : `${items.length} requests of yours have ended${oneReply ? ", all with the same reply" : ""}:`,
    ...items.map((item) => `- @${item.targetHandle} (${oneTurn || item.taskId ? "task" : "request"} "${sessionsTaskTitle(item)}"): ${outcome(item)}${moved(item)}`),
    one || oneReply
      ? `${one ? "Its" : "The"} reply or error is in the context above. Continue from your ${one ? "request" : "requests"} using it.`
      : "Their replies and errors are in the context above. Continue from your requests using the available answers and errors."
  ].join("\n");
}

export function turnSegmentKey(conversationId: string, turnSegmentId: string): string {
  return `${conversationId}\u0000${turnSegmentId}`;
}

/** The replies a resume of the main session's tasks of one turn reads, cut
 *  so the prompt stays far from a CLI's argument limit (Antigravity takes
 *  its prompt on the command line) and from flooding the context: each
 *  reply to TASK_REPLY_PROMPT_MAX_CHARS, all of them together to
 *  TASK_REPLIES_PROMPT_MAX_CHARS, a cut one saying where the rest is. A
 *  reply is its whole turn's text (chatMessageTurnText), whose result is
 *  at its end: a cut one keeps its end. */
export function cappedTaskReplyRecords(records: Array<{ message: ChatMessage; sequence: number }>): Array<{ message: ChatMessage; sequence: number }> {
  let budget = TASK_REPLIES_PROMPT_MAX_CHARS;
  return records.map((record) => {
    const text = chatMessageTurnText(record.message).trim();
    const room = Math.max(0, Math.min(TASK_REPLY_PROMPT_MAX_CHARS, budget));
    if (text.length <= room) {
      budget -= text.length;
      return record;
    }
    budget -= room;
    const { interimPosts: _posts, processingTranscript: _transcript, ...metadata } = record.message.metadata ?? {};
    return { ...record, message: { ...record.message, content: turnTextEnd(record.message.id, text, room), metadata } };
  });
}

/** A reply to a member's own request as that member reads it: its whole
 *  turn's text (chatMessageTurnText), cut from its start past `maxChars`
 *  (its result is at its end), saying where the rest is. */
export function requesterReplyText(message: Pick<ChatMessage, "id" | "content" | "metadata">, maxChars = REQUEST_REPLY_TEXT_MAX_CHARS): string {
  const text = chatMessageTurnText(message).trim();
  return text.length <= maxChars ? text : turnTextEnd(message.id, text, maxChars);
}

function turnTextEnd(messageId: string, text: string, room: number): string {
  const kept = room > 0 ? text.slice(text.length - room).trimStart() : "";
  const note = `(Its first ${text.length - kept.length} characters are cut; read them with app_chat_read_messages, messageId ${messageId}, detail "turn".)`;
  return kept ? `${note}\n\n…${kept}` : note;
}

/** What a restart weighs once to resume a requester: one key a turn of
 *  the main session's tasks, one each request made with a tool on its own
 *  (app_chat_request_participants, or a task given after its turn ended).
 *  Undefined for a request a restart leaves nobody waiting on (answered in
 *  its tool call, inline, already resumed) and for an inferred request
 *  (a mention in a reply, not a wait its requester asked for). */
export function requesterResumeRecoveryKey(conversationId: string, requestMessageId: string, batch: ChatParticipantRequestBatch): string | undefined {
  if (!batch.resumeRequester || batch.completedInToolCall || batch.autoResumeMessageId || batch.source !== "mcp") return undefined;
  const turnId = batch.delegation?.turnId;
  return turnId ? turnSegmentKey(conversationId, turnId) : `${conversationId}\u0000request\u0000${requestMessageId}`;
}
