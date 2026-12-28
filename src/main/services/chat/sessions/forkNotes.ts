import { memberHasFinishedReply } from "../../../../shared/forkToNewChat";
import { cliProviderMetadata } from "../../../../shared/cliReadiness";
import { INSERT_KIND_ORDER, insertsTotal } from "../../../../shared/providerSwitch";
import type {
  ChatMessage, ChatParticipant, ChatParticipantSession, ChatParticipantForkOrigin, ChatSessionForkSource, Conversation, SessionInsertKind
} from "../../../../shared/types";
import { forkCopyNotMade } from "../../cliAgents";
import type { ParticipantRunResult } from "../../providers";
import { chatParticipants, mainSessionHandleForMember } from "../members/identity";
import { normalizedLastMessageByParticipant } from "../store/lastMessages";
import { mainSessionMemberRules } from "../turns/promptSections";
import { instructionsWithoutFrontmatter } from "../members/roleRuntime";

/**
 * What a member made as a fork of another member's session is told before
 * its task: both CLIs keep the source's system and developer instructions
 * in a fork (Claude Code 2.1.329, Codex 0.155.1), so the copy would
 * otherwise go on as the main session. Its messages carry the whole note
 * with its own instructions until a turn of it succeeded (`firstTurn`). A
 * fork is made only in a chat with a main session, which has no roles (the
 * User, 2026-12-06): it is told what it does, not a role.
 */
export function forkedMemberIdentityNote(
  conversation: Conversation,
  participant: ChatParticipant,
  session: ChatParticipantSession,
  firstTurn: boolean
): string | undefined {
  // Said once, with the fork's first message: it stays in the copy's
  // context, and once the CLI compacts it renders the system prompt again
  // from the member's own instructions (Claude Code 2.1.330), so later
  // messages carry no reminder.
  const sourceId = session.forkFrom?.participantId ?? session.forkedFromParticipantId;
  if (!sourceId || !firstTurn) {
    return undefined;
  }
  const origin = otherChatForkOrigin(conversation, participant, sourceId);
  if (origin) {
    return forkedMainSessionIdentityNote(conversation, participant, session, origin);
  }
  const source = chatParticipants(conversation).find((item) => item.id === sourceId);
  const sourceName = source ? `@${source.handle}` : "the main session";
  const mainSessionHandle = mainSessionHandleForMember(conversation, participant);
  return [
    `You were forked from ${sourceName}'s session: you keep everything it knew, but from now on you are a different member of this chat.`,
    `- You are @${participant.handle}. You are not the main session; the instructions this session started with for ${sourceName} no longer apply to you, yours are below.`,
    "- Do only the task in the request below and report the result in your reply; it goes back to the member that gave you the task.",
    "- Do not create members or give work to other members unless your task says so.",
    ...(mainSessionHandle ? mainSessionMemberRules(mainSessionHandle) : []),
    "",
    "Your instructions:",
    instructionsWithoutFrontmatter(session.roleInstructions)
  ].join("\n");
}

/** The main session of a chat made by Fork to new chat, when its session
 *  was (or is to be) copied from this member of another chat. */
export function otherChatForkOrigin(conversation: Conversation, participant: ChatParticipant, sourceId: string | undefined): ChatParticipantForkOrigin | undefined {
  const origin = participant.forkOrigin;
  return origin && sourceId && origin.participantId === sourceId && origin.conversationId !== conversation.id ? origin : undefined;
}

/**
 * What the main session of a chat made by Fork to new chat is told: it
 * keeps what the member it was copied from knew, but it is this chat's
 * main session now, with the main session's instructions (both CLIs keep
 * the source's system and developer instructions in a fork). Its first
 * turn gets the whole note with them, once.
 */
function forkedMainSessionIdentityNote(
  conversation: Conversation,
  participant: ChatParticipant,
  session: ChatParticipantSession,
  origin: ChatParticipantForkOrigin
): string {
  const sourceName = forkOriginSessionName(origin);
  return [
    `You were forked from ${sourceName}: you keep everything it knew, but from now on you are the main session of a new chat, "${conversation.title}".`,
    `- You are @${participant.handle}. The instructions this session started with for @${origin.handle} no longer apply to you; yours are below.`,
    "- The earlier chat is not this one: its members are not here, and the app's chat tools read and write this chat only.",
    "- User talks to you here: a message without an addressee comes to you, and you create members and give them tasks as your instructions say.",
    "",
    "Your instructions:",
    instructionsWithoutFrontmatter(session.roleInstructions)
  ].join("\n");
}

/** What a member made as a fork is told when the CLI could not copy the
 *  source session and starts it clean from the saved chat context: who it
 *  is and what it does, as the fork would have been told, without saying
 *  it knows what the source knew. Its instructions come with it. */
export function forkStartedCleanIdentityNote(conversation: Conversation, participant: ChatParticipant, session: ChatParticipantSession): string {
  const sourceId = session.forkFrom?.participantId ?? session.forkedFromParticipantId;
  const origin = otherChatForkOrigin(conversation, participant, sourceId);
  if (origin) {
    return [
      `You were to start from a copy of ${forkOriginSessionName(origin)}, but it could not be copied: you start a new session with the chat context below.`,
      `- You are @${participant.handle}: the main session of this chat. User talks to you here; you create members and give them tasks as your instructions say.`
    ].join("\n");
  }
  const source = sourceId ? chatParticipants(conversation).find((item) => item.id === sourceId) : undefined;
  const sourceName = source ? `@${source.handle}'s` : "the main session's";
  const mainSessionHandle = mainSessionHandleForMember(conversation, participant);
  return [
    `You were to start from a copy of ${sourceName} session, but it could not be copied: you start a new session with the chat context below. Read the chat through the app's chat tools for anything earlier you need.`,
    `- You are @${participant.handle}. You are not the main session.`,
    "- Do only the task in the request below and report the result in your reply; it goes back to the member that gave you the task.",
    "- Do not create members or give work to other members unless your task says so.",
    ...(mainSessionHandle ? mainSessionMemberRules(mainSessionHandle) : [])
  ].join("\n");
}

/** The chat's line that a fork could not copy its source's session and
 *  started a clean session in that turn ("now": the CLI started it clean
 *  itself, Claude Code's one-shot start); `cutRefused`: Fork from here's copy
 *  could not end at the message, why. */
export function forkStartedCleanNotice(
  conversation: Conversation,
  participant: ChatParticipant,
  forkSource: ChatSessionForkSource,
  when: "now" | "turn",
  cutRefused?: string
): string {
  const origin = otherChatForkOrigin(conversation, participant, forkSource.participantId);
  if (origin && cutRefused) {
    return `@${participant.handle} could not copy @${origin.handle}'s session up to the message you forked from (${cutRefused}), so it starts a clean session.`;
  }
  const source = origin ? undefined : chatParticipants(conversation).find((item) => item.id === forkSource.participantId);
  const sessionName = origin ? forkOriginSessionName(origin) : source ? `@${source.handle}'s session` : "the session it was forked from";
  return when === "now"
    ? `@${participant.handle} could not start from a copy of ${sessionName}, so it started a clean session from the saved chat context.`
    : `@${participant.handle} could not start from a copy of ${sessionName}, so this turn started a clean session.`;
}

/** A fork's run that failed while its CLI made the copy (no session of its
 *  own exists): the CLI said the source is gone, or failed before it took
 *  the message. Not a Stop, nor a start the CLI already made clean. */
export function forkCopyFailed(result: ParticipantRunResult, signal: AbortSignal | undefined): boolean {
  return !signal?.aborted && !result.ok && !result.sessionRestarted && forkCopyNotMade(result);
}

/** Whether the member has a finished reply in this chat (a reply still
 *  being written, or a placeholder for one, does not count). The chat's
 *  messages can be a window: its newest message outside it was finished. */
export function participantHasAnswered(conversation: Conversation, participantId: string): boolean {
  return memberHasFinishedReply(normalizedLastMessageByParticipant(conversation.metadata.lastMessageByParticipant), participantId, conversation.messages);
}

/** The session a main session made by Fork to new chat was copied from,
 *  as the chat and the main session are told: "@x's session in the chat
 *  "Title"". */
export function forkOriginSessionName(origin: ChatParticipantForkOrigin): string {
  return `@${origin.handle}'s session in the chat "${origin.conversationTitle}"`;
}

/** The line: "@main's copy of @x's session may include what @x did after
 *  you tapped Fork: <why>." Short enough for any chat's notices whatever
 *  the source chat's title (the new chat is named after it). */
export function forkCutNoteText(participant: ChatParticipant, reason: string): string | undefined {
  const origin = participant.forkOrigin;
  return origin ? `@${participant.handle}'s copy of @${origin.handle}'s session may include what @${origin.handle} did after you tapped Fork: ${reason}.` : undefined;
}

/** A reply that ended a turn records where its CLI session stood then
 *  (ChatMessageMetadata.sessionCut), so Fork to new chat can copy the
 *  session up to it. */
export function recordReplySessionCut(message: ChatMessage, result: Pick<ParticipantRunResult, "sessionId" | "sessionCut">): void {
  const sessionId = result.sessionId?.trim();
  const at = result.sessionCut?.trim();
  if (!sessionId || !at) return;
  message.metadata = { ...message.metadata, sessionCut: { sessionId, at } };
}

/** An imported thread's session at its first turn in the chat
 *  (importIntroPending): told where it is now, once, with the chat's full
 *  instructions above it. */
export function importedMainSessionNote(participant: ChatParticipant): string | undefined {
  const origin = participant.importOrigin;
  if (!origin) return undefined;
  const label = cliProviderMetadata(origin.kind).label;
  return [
    `This session is the User's own ${label} thread, now imported into an AccordAgents chat: everything before this message happened in ${label} itself, and the chat shows it as its history.`,
    `- You are @${participant.handle}, this chat's main session. The AccordAgents session instructions above apply from now on.`
  ].join("\n");
}

/** A session moved from another provider at its first turn there
 *  (providerSwitchedFrom, docs/design/provider-switch): told once what it
 *  holds, with the chat's full instructions above it. */
export function providerSwitchedNote(participant: ChatParticipant, from: NonNullable<ChatParticipantSession["providerSwitchedFrom"]>): string {
  const before = from.hostLabel ?? cliProviderMetadata(from.kind).label;
  const now = participant.hostLabel ?? cliProviderMetadata(participant.kind).label;
  const inserts = from.inserts && insertsTotal(from.inserts.counts) > 0 ? from.inserts : undefined;
  return [
    `This session was moved from ${before} to ${now}: everything before this message happened in ${before}, and its messages, tool calls and their results are here as they were${inserts ? ", except as noted below" : ""}. ${before}'s own reasoning did not move: no provider can read another's.`,
    ...(inserts ? [insertsLine(before, inserts)] : []),
    `- Earlier tool calls may name ${before}'s tools; use your own tools from now on.`,
    `- You are still @${participant.handle}. The AccordAgents session instructions above apply from now on.`
  ].join("\n");
}

/** A turn ran on the new provider: its note was said, and a move back no longer goes on with the session from before the switch. */
export function forgetProviderSwitch(session: ChatParticipantSession): void {
  delete session.providerSwitchedFrom;
  delete session.providerSwitchRestore;
}

/** What happened to the old CLI's own inserts (decisions-for-review.md items 22 and 26), in the note's words. */
function insertsLine(before: string, inserts: NonNullable<NonNullable<ChatParticipantSession["providerSwitchedFrom"]>["inserts"]>): string {
  const total = insertsTotal(inserts.counts);
  const asText = inserts.mode === "text";
  const parts = INSERT_KIND_ORDER.flatMap((kind) => {
    const count = inserts.counts[kind] ?? 0;
    if (count <= 0) return [];
    const [one, many] = INSERT_KIND_WORDS[kind];
    const words = (count === 1 ? one : many).replace("{cli}", before);
    return [`${count} ${words}${asText && kind === "loaded-tool" ? " (names only)" : ""}`];
  }).join(", ");
  if (!asText) {
    return `- The User chose to leave out ${total} ${total === 1 ? "part" : "parts"} ${before} kept in its own form: ${parts}. Where the rest of the session refers to them, their content is not here.`;
  }
  const approximate = INSERT_KIND_ORDER.filter((kind) => inserts.approximate?.includes(kind)).map((kind) => INSERT_KIND_WORDS[kind][1].replace("{cli}", before));
  const wording = approximate.length > 0
    ? ` Those marked "Moved from ${before}, not word for word" (among ${approximate.join(", ")}) are not as ${before} gave them to its model: what its record did not keep is not here.`
    : ` They are in ${before}'s words.`;
  return `- ${total} ${total === 1 ? "part" : "parts"} ${before} kept in its own form ${total === 1 ? "is" : "are"} here as text: ${parts}. They are earlier history, not new requests; tools they name are ${before}'s.${wording}`;
}

const INSERT_KIND_WORDS: Record<SessionInsertKind, [string, string]> = {
  "queued-message": ["message that reached you while you worked", "messages that reached you while you worked"],
  skill: ["skill", "skills"],
  file: ["file", "files"],
  "loaded-tool": ["loaded tool", "loaded tools"],
  note: ["note", "notes"],
  "web-search": ["web search", "web searches"],
  "agent-message": ["message exchanged with a {cli} subagent", "messages exchanged with a {cli} subagent"],
  attachment: ["attachment", "attachments"]
};
