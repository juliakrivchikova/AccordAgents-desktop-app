import { sessionsMemberTitle } from "../../shared/mainSessionView";
import { sessionsViewNames, type SessionsViewNames } from "../../shared/sessionsViewText";
import type { Chat, Member } from "../protocol/chats";

const bare = (handle: string): string => handle.replace(/^@/, "").toLowerCase();

/** The member a handle names, with or without its `@`. */
export const memberNamed = (chat: Chat, handle: string): Member | undefined =>
  chat.members?.find((member) => bare(member.handle) === bare(handle) || bare(member.mentionHandle) === bare(handle));

/** How a chat with a main session names its members: by their tasks, never by a handle. Undefined in a chat that uses handles. */
export const namesIn = (chat: Chat): SessionsViewNames | undefined => {
  if (!chat.mainSessionParticipantId) return undefined;
  const members = chat.members ?? [];
  return sessionsViewNames(
    members.find((member) => member.id === chat.mainSessionParticipantId)?.handle,
    members.filter((member) => member.id !== chat.mainSessionParticipantId).map((member) => [member.handle, sessionsMemberTitle(member)])
  );
};
