import { MAIN_SESSION_ROLE_ID } from "../../../../shared/mainSession";
import { chatInterimPostsOf } from "../../../../shared/interimPosts";
import { NOTHING_NEW, withoutNothingNew } from "../../../../shared/nothingNew";
import type { ChatMessage, ChatMessageMetadata, ChatParticipant, Conversation } from "../../../../shared/types";
import { cliFailureNoticeText } from "../../../../shared/warnings";
import type { ParticipantRunResult } from "../../providers";
import { servedRequestId } from "../requests/requestAnswers";
import { isUsersOwnWords } from "./promptSections";

/** Whom a turn owes an answer: a member whose request it serves, else the
 *  User, whose own words it answers; those of the running turn it joins
 *  included. None for a turn the app or a scheduled task woke. */
export function answerOwedTo(conversation: Pick<Conversation, "messages" | "metadata">, participant: ChatParticipant, triggers: readonly ChatMessage[], continuesRunIds: readonly string[] = []): "member" | "user" | undefined {
  if (triggers.some((trigger) => servedRequestId(conversation, trigger, participant.id))) return "member";
  let hers = triggers.some((trigger) => isUsersOwnWords(participant, trigger));
  // Each joined run once: every message sent into a running turn names all the runs before it.
  const runIds = new Set(continuesRunIds);
  const replies = runIds.size > 0 ? conversation.messages.filter((reply) => reply.participantId === participant.id && reply.metadata?.runId) : [];
  for (const runId of runIds) {
    for (const { metadata } of replies.filter((reply) => reply.metadata!.runId === runId)) {
      const trigger = conversation.messages.find((message) => message.id === metadata!.sourceMessageId);
      if (servedRequestId(conversation, trigger, participant.id)) return "member";
      hers ||= Boolean(trigger && isUsersOwnWords(participant, trigger));
      for (const earlier of metadata!.continuesRunIds ?? []) runIds.add(earlier);
    }
  }
  return hers ? "user" : undefined;
}

/**
 * Whether the main session is told that its turn may end without a word to
 * the User (the User, 2026-12-26): when a member's answer or card, a task, a
 * paper, a scheduled task or another chat woke it, and it owes no answer.
 */
export function mayHaveNothingNew(participant: Pick<ChatParticipant, "roleConfigId">, triggers: readonly ChatMessage[], owes: boolean): boolean {
  return participant.roleConfigId === MAIN_SESSION_ROLE_ID && !owes && triggers.length > 0 && triggers.every(wakesByItself);
}

function wakesByItself({ role, metadata }: ChatMessage): boolean {
  if (role === "script") return true;
  return role === "system" && Boolean(metadata?.fromMemberIds?.length || metadata?.taskWake || metadata?.taskNotice || metadata?.crossChat || metadata?.paperNotice);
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
 *  that owed a member an answer and gave only them failed: its request comes
 *  back unanswered. One on the User's own message ends quietly (noteNothingNew). */
export function resultWithoutNothingNew(participant: Pick<ChatParticipant, "roleConfigId">, result: ParticipantRunResult, owedTo?: "member" | "user"): ParticipantRunResult {
  if (participant.roleConfigId !== MAIN_SESSION_ROLE_ID || !result.content) return result;
  const content = withoutNothingNew(result.content);
  if (content || owedTo !== "member" || !result.ok || result.turnContinues) return { ...result, content };
  const error = "The turn ended without an answer.";
  return { ...result, ok: false, content: cliFailureNoticeText(error, { label: result.participant.label }), error };
}

/** Marks a reply that ended with nothing said: the main session's to what the
 *  app woke it with, and any member's to the User's own message (the User,
 *  2026-12-29), as Claude Code shows such a turn: only how long it worked. One
 *  that posted or showed something during its turn did say it: `saved` is the
 *  reply as the chat has it now, since posts are saved on another copy. */
export function noteNothingNew(participant: Pick<ChatParticipant, "roleConfigId">, reply: ChatMessage, owedTo?: "member" | "user", saved: ChatMessage = reply): void {
  if (owedTo === "member" || (!owedTo && participant.roleConfigId !== MAIN_SESSION_ROLE_ID)) return;
  if (reply.status !== "done" || reply.content.trim() || reply.metadata?.turnContinues) return;
  if (owedTo && [reply, saved].some((copy) => chatInterimPostsOf(copy).length > 0 || copy.metadata?.imageAttachments?.length)) return;
  reply.metadata = { ...reply.metadata, nothingNew: true };
}
