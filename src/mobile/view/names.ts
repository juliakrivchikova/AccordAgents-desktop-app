import { MEMBER_DEFAULT_EFFORT_LABEL } from "../../shared/memberEffectiveRuntime";
import { PLAN_USAGE_CLI_NAMES } from "../../shared/planUsage";
import { sessionsViewLabel, sessionsViewNamesOf, sessionsViewText, type SessionsViewNames } from "../../shared/sessionsViewText";
import { ARTIFACT_USER_MEMBER, type ChatMessage, type ChatParticipant } from "../../shared/types";
import type { Chat, Member } from "../protocol/chats";
import type { Row } from "./rows";

/** A handle as handles are compared. */
export const bare = (handle: string): string => handle.trim().replace(/^@/, "").toLowerCase();

/** The member a handle names, with or without its `@`. */
export const memberNamed = (chat: Chat, handle: string): Member | undefined =>
  chat.members?.find((member) => bare(member.handle) === bare(handle) || bare(member.mentionHandle) === bare(handle));

/** How a chat with a main session names its members: by their tasks, never by a handle. Undefined in a chat that uses handles. `messages` name those that have left it too. */
export const namesIn = (chat: Chat, messages?: readonly ChatMessage[]): SessionsViewNames | undefined =>
  sessionsViewNamesOf({ metadata: { mainSessionParticipantId: chat.mainSessionParticipantId, participants: chat.members as Partial<ChatParticipant>[] | undefined }, messages });

/** Whose a message is. In a chat that uses no handles a member's is its program's. */
export const authorOf = ({ role, script, participantId, participantLabel }: Row, { members, mainSessionParticipantId }: Chat): string => {
  if (role === "you") return "You";
  const member = members?.find(({ id }) => id === participantId);
  if (mainSessionParticipantId && !script) return member ? PLAN_USAGE_CLI_NAMES[member.kind] : "Agent";
  return participantLabel ?? member?.displayName ?? "Agent";
};

/** Who did something, for a line that begins with it. Empty for the main session: nothing names it. */
export const actorIn = (names: SessionsViewNames | undefined, label: string): string => names && label.startsWith("@") ? sessionsViewLabel(label, names) : label;

/**
 * A member where several stand side by side. In a chat that uses no handles by
 * the model it runs on and its effort, for one Accord gives them all the same
 * task; one that has left by its task. Empty for the main session.
 */
export const nameIn = (chat: Chat, names: SessionsViewNames | undefined, handle: string): string => {
  if (handle === ARTIFACT_USER_MEMBER) return "You";
  if (!names) return `@${handle}`;
  const label = sessionsViewLabel(handle, names);
  const { model, effort } = memberNamed(chat, handle)?.runtime ?? {};
  return label && model ? `${model} ${effort === MEMBER_DEFAULT_EFFORT_LABEL ? "" : effort ?? ""}`.trim() : label;
};

/** A line the app itself wrote, as this chat words it. The desktop parts such lines with middle dots, the phone with commas. */
export const wordsIn = (names: SessionsViewNames | undefined, text: string): string => sessionsViewText(text.replaceAll(" · ", ", "), names);
