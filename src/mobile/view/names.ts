import { sessionsMemberTitle, sessionsTitleWithoutHandles } from "../../shared/mainSessionView";
import { sessionsViewLabel, sessionsViewNames, sessionsViewText, type SessionsViewNames } from "../../shared/sessionsViewText";
import { ARTIFACT_USER_MEMBER } from "../../shared/types";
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

/** Who did something, for a line that begins with it. Empty for the main session: nothing names it. */
export const actorIn = (chat: Chat, label: string): string => {
  const names = namesIn(chat);
  return names && label.startsWith("@") ? sessionsViewLabel(label, names) : label;
};

/** A member where several stand side by side: by the model it runs on in a chat that uses no handles. */
export const nameIn = (chat: Chat, handle: string): string => {
  if (handle === ARTIFACT_USER_MEMBER) return "You";
  return chat.mainSessionParticipantId ? memberNamed(chat, handle)?.runtime?.model ?? actorIn(chat, `@${handle}`) : `@${handle}`;
};

/** Words a member wrote, as this chat shows them outside a message: a handle in them is a word where the chat uses none. */
export const saidIn = (chat: Chat, text: string): string => chat.mainSessionParticipantId ? sessionsTitleWithoutHandles(text) : text;

/** A line the app itself wrote, as this chat words it. The desktop parts such lines with middle dots, the phone with commas. */
export const wordsIn = (chat: Chat, text: string): string => sessionsViewText(text.replaceAll(" · ", ", "), namesIn(chat));
