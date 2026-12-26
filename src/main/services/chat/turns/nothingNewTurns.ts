import { MAIN_SESSION_ROLE_ID } from "../../../../shared/mainSession";
import { NOTHING_NEW, withoutNothingNew } from "../../../../shared/nothingNew";
import type { ChatMessage, ChatMessageMetadata, ChatParticipant, Conversation } from "../../../../shared/types";
import { cliFailureNoticeText } from "../../../../shared/warnings";
import type { ParticipantRunResult } from "../../providers";
import { servedRequestId } from "../requests/requestAnswers";
import { isUsersOwnWords } from "./promptSections";

/** Whether a turn owes an answer: to the User's own words, those of the
 *  running turn it joins included, or to a member's request. */
export function owesAnswer(conversation: Pick<Conversation, "messages">, participant: ChatParticipant, triggers: readonly ChatMessage[], continuesRunIds: readonly string[] = []): boolean {
  return triggers.some((trigger) => isUsersOwnWords(participant, trigger)) || Boolean(servedRequestId(conversation, triggers[0], participant.id)) ||
    conversation.messages.some((reply) => reply.participantId === participant.id && Boolean(reply.metadata?.runId) && continuesRunIds.includes(reply.metadata!.runId!) &&
      owesAnswer(conversation, participant, conversation.messages.filter((message) => message.id === reply.metadata?.sourceMessageId), reply.metadata?.continuesRunIds));
}

/**
 * Whether the main session is told that its turn may end without a word to
 * the User (the User, 2026-12-26): when a member's answer or card, a task, a
 * scheduled task or another chat woke it, and it owes no answer.
 */
export function mayHaveNothingNew(participant: Pick<ChatParticipant, "roleConfigId">, triggers: readonly ChatMessage[], owes: boolean): boolean {
  return participant.roleConfigId === MAIN_SESSION_ROLE_ID && !owes && triggers.length > 0 && triggers.every(wakesByItself);
}

function wakesByItself({ role, metadata }: ChatMessage): boolean {
  if (role === "script") return true;
  return role === "system" && Boolean(metadata?.fromMemberIds?.length || metadata?.taskWake || metadata?.taskNotice || metadata?.crossChat);
}

/** What the main session is told with the message of such a turn. */
export const NOTHING_NEW_NOTE = [
  `If nothing in this is new for User, or it says to end your turn without a message, end the turn with exactly ${NOTHING_NEW} and no other word: she gets no message and no notification.`,
  "A result, a failure and a decision she has to make are always new: write about them. Do not repeat a question that already waits for her on a card.",
  "If she writes to you meanwhile, answer her as always."
].join(" ");

/** The mark of the main session's reply to a line that a member's message woke it with. */
export function handledMembers(participant: Pick<ChatParticipant, "roleConfigId">, trigger: ChatMessage): Pick<ChatMessageMetadata, "handledMemberIds"> {
  const ids = trigger.metadata?.fromMemberIds;
  return participant.roleConfigId === MAIN_SESSION_ROLE_ID && ids?.length ? { handledMemberIds: ids } : {};
}

/** What the CLI answered, without the words the User is never shown. A turn
 *  that owed an answer and gave only them failed, as one that wrote nothing. */
export function resultWithoutNothingNew(participant: Pick<ChatParticipant, "roleConfigId">, result: ParticipantRunResult, owes = false): ParticipantRunResult {
  if (participant.roleConfigId !== MAIN_SESSION_ROLE_ID || !result.content) return result;
  const content = withoutNothingNew(result.content);
  if (content || !owes || !result.ok || result.turnContinues) return { ...result, content };
  const error = "The turn ended without an answer.";
  return { ...result, ok: false, content: cliFailureNoticeText(error, { label: result.participant.label }), error };
}

/** Marks the main session's reply that ended with nothing said. */
export function noteNothingNew(participant: Pick<ChatParticipant, "roleConfigId">, reply: ChatMessage): void {
  if (participant.roleConfigId === MAIN_SESSION_ROLE_ID && reply.status === "done" && !reply.content.trim() && !reply.metadata?.turnContinues) {
    reply.metadata = { ...reply.metadata, nothingNew: true };
  }
}
