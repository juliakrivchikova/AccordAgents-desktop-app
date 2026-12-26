import { MAIN_SESSION_ROLE_ID } from "../../../../shared/mainSession";
import { NOTHING_NEW, withoutNothingNew } from "../../../../shared/nothingNew";
import type { ChatMessage, ChatMessageMetadata, ChatParticipant, Conversation } from "../../../../shared/types";
import { servedRequestId } from "../requests/requestAnswers";
import { isUsersOwnWords } from "./promptSections";

/**
 * Whether a member's turn may end without a word to the User (the User,
 * 2026-12-26): the main session's, when a member's answer or card, a task, a
 * scheduled task or another chat woke it. Her own words always get an answer,
 * and so does a member's request.
 */
export function mayHaveNothingNew(conversation: Pick<Conversation, "messages">, participant: ChatParticipant, triggers: readonly ChatMessage[]): boolean {
  return participant.roleConfigId === MAIN_SESSION_ROLE_ID && triggers.length > 0 &&
    triggers.every((trigger) => !isUsersOwnWords(participant, trigger) && wakesByItself(trigger)) &&
    !servedRequestId(conversation, triggers[0], participant.id);
}

function wakesByItself({ role, metadata }: ChatMessage): boolean {
  if (role === "script") return true;
  return role === "system" && Boolean(metadata?.fromMemberIds?.length || metadata?.taskWake || metadata?.taskNotice || metadata?.crossChat);
}

/** What the main session is told with the message of such a turn. */
export const NOTHING_NEW_NOTE = [
  `If nothing in this is new for User, end the turn with exactly ${NOTHING_NEW} and no other word: she gets no message and no notification.`,
  "A result, a failure and a decision she has to make are always new: write about them. Do not repeat a question that already waits for her on a card.",
  "If she writes to you meanwhile, answer her as always."
].join(" ");

/** The mark of the main session's reply to a line that a member's message woke it with. */
export function handledMembers(participant: Pick<ChatParticipant, "roleConfigId">, trigger: ChatMessage): Pick<ChatMessageMetadata, "handledMemberIds"> {
  const ids = trigger.metadata?.fromMemberIds;
  return participant.roleConfigId === MAIN_SESSION_ROLE_ID && ids?.length ? { handledMemberIds: ids } : {};
}

/** What the CLI answered, without the words the User is never shown. A run that failed may have answered nothing. */
export function resultWithoutNothingNew<T extends { content: string }>(participant: Pick<ChatParticipant, "roleConfigId">, result: T): T {
  return participant.roleConfigId === MAIN_SESSION_ROLE_ID && result.content ? { ...result, content: withoutNothingNew(result.content) } : result;
}

/** Marks a reply that ended with nothing said. */
export function noteNothingNew(reply: ChatMessage): void {
  if (reply.status === "done" && !reply.content.trim() && !reply.metadata?.turnContinues) reply.metadata = { ...reply.metadata, nothingNew: true };
}
