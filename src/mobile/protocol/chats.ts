import type { MobileChatListItem, MobileChatMember } from "../../main/services/mobileTimeline";
import { readCard } from "./cards";
import type { ChatParticipant } from "../../shared/types";
import { asSent, list, moment, name, oneOf, or, shape, words, yes, yesOrNo, type Reader } from "./read";
import { readEvent } from "./timeline";

/** A chat as the list shows it: what the server says of one, whatever page of it the phone holds. */
export type Chat = MobileChatListItem;
export type Member = MobileChatMember;

const handle: Reader<string> = (value) => name(value)?.trim().replace(/^@/, "") || undefined;

const readFields = shape<Omit<Member, "id" | "mentionHandle" | "displayName"> & Partial<Pick<Member, "id" | "mentionHandle" | "displayName">>>({
  handle,
  roleLabel: or(words, ""),
  kind: or(oneOf("claude-code", "codex-cli", "gemini-cli", "grok-cli"), "claude-code")
}, {
  id: name,
  mentionHandle: handle,
  displayName: name,
  avatarId: name,
  isAssistant: yesOrNo,
  homeMachineId: name,
  homeMachineName: name,
  cloudRun: yesOrNo,
  roleConfigId: name,
  taskTitle: name,
  participant: asSent(),
  runtime: shape<NonNullable<Member["runtime"]>>({}, { model: name, effort: name, mode: name })
});

const readMember: Reader<Member> = (value) => {
  const read = readFields(value);
  return read && { ...read, id: read.id ?? read.handle, mentionHandle: read.mentionHandle ?? read.handle, displayName: read.displayName ?? `@${read.handle}` };
};

export const readChat: Reader<Chat> = shape<Chat>({
  id: name,
  title: or(name, "Chat"),
  group: or(name, "AccordAgents"),
  snippet: or(name, "No messages yet"),
  updatedAt: or(moment, ""),
  running: or(yesOrNo, false),
  participants: or(list(name), [])
}, {
  accordClosed: list(name),
  who: name,
  lastMessageAt: moment,
  members: list(readMember),
  activity: list(readEvent),
  pendingCards: list(readCard),
  pinned: yes,
  pinnedAt: moment,
  waitingChoice: yes,
  waitsForUser: yes,
  mainSessionParticipantId: name,
  chatView: oneOf("classic", "sessions")
});

/** A member of a chat the server has not listed yet: one she has just started. */
export const memberOf = (participant: ChatParticipant): Member => ({
  id: participant.id,
  handle: participant.handle,
  mentionHandle: participant.handle,
  displayName: `@${participant.handle}`,
  roleLabel: "",
  kind: participant.kind,
  roleConfigId: participant.roleConfigId,
  ...(participant.avatarId ? { avatarId: participant.avatarId } : {}),
  ...(participant.homeMachineId ? { homeMachineId: participant.homeMachineId, participant } : {}),
  ...(participant.cloudRun ? { cloudRun: true } : {})
});
