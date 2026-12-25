import { MAIN_SESSION_HANDLE } from "../../shared/mainSession";
import { sessionsMemberTitle } from "../../shared/mainSessionView";
import type { ChatProviderKind } from "../../shared/types";
import type { Chat } from "../protocol/chats";

/** Another member of a chat with a main session. Its task names it there. */
export interface SessionMember {
  id: string;
  title: string;
  /** Never shown: what the members call it in their texts. */
  handle: string;
  kind?: ChatProviderKind;
}

export interface Sessions {
  main: { id: string; handle: string };
  members: ReadonlyMap<string, SessionMember>;
}

/** Undefined for a chat from before the main session. */
export const sessionsOf = (chat: Chat): Sessions | undefined => {
  const mainId = chat.mainSessionParticipantId;
  if (!mainId) return undefined;
  const members = chat.members ?? [];
  return {
    main: members.find((member) => member.id === mainId) ?? { id: mainId, handle: MAIN_SESSION_HANDLE },
    members: new Map(members.filter((member) => member.id !== mainId).map((member) => [member.id, { id: member.id, handle: member.handle, kind: member.kind, title: sessionsMemberTitle(member) }]))
  };
};

/** Whom an `@handle` in a text means, for the chip that stands for it. Undefined: the main session, or nobody here. */
export const memberNamed = (sessions: Sessions, handle: string): (SessionMember & { messageId?: string }) | undefined => {
  const wanted = handle.replace(/^@/, "").toLowerCase();
  return [...sessions.members.values()].find((candidate) => candidate.handle.toLowerCase() === wanted);
};
