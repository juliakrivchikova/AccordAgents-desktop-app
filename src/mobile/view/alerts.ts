import { urgentAlertAwaitsGotIt, urgentAlertOpen, type UrgentAlertView } from "../../shared/urgentAlerts";
import type { Place } from "../app/places";
import type { Chat } from "../protocol/chats";
import type { TimelineEvent } from "../protocol/timeline";
import type { Row } from "./rows";

export type AlertEvent = TimelineEvent & { urgentAlert: UrgentAlertView };

const isAlert = (event: TimelineEvent): event is AlertEvent => event.urgentAlert !== undefined;

/** Alerts that wait for her Got it: they stand above the composer, and not in the chat as well. */
export const waitingAlerts = (events: readonly TimelineEvent[]): AlertEvent[] => events.filter(isAlert).filter((event) => urgentAlertAwaitsGotIt(event.urgentAlert));

/** Alerts that stand open, red, wherever the chat is named: those that wait, and those that never left the app until she closes them. */
export const openAlerts = (events: readonly TimelineEvent[]): AlertEvent[] => events.filter(isAlert).filter((event) => urgentAlertOpen(event.urgentAlert));

/** Where an alert is answered: one that waits for her Got it stands above the composer, not among the messages. */
export const placeOfAlert = (chatId: string, { id, urgentAlert }: AlertEvent): Place => ({ kind: "chat", chatId, ...(urgentAlertAwaitsGotIt(urgentAlert) ? {} : { messageId: id }) });

/** What her server answered to a Got it or a cross here, laid over events read before it. */
export const withClosedAlerts = <E extends TimelineEvent>(events: readonly E[], closed: Readonly<Record<string, UrgentAlertView>>): E[] =>
  events.map((event) => {
    const answered = event.urgentAlert && !event.urgentAlert.closedAt ? closed[event.urgentAlert.id] : undefined;
    return answered ? { ...event, urgentAlert: answered } : event;
  });

/** Where the reply that a finished note tells of is read: a member's in its session, one of a thread in the thread. A long chat may hold the note alone. */
export const placeOfReply = (chat: Chat, note: Row, rows: readonly Row[]): Place => {
  const { messageId, participantId } = note.finishedNote!;
  const rootId = note.threadRootId ?? rows.find(({ id }) => id === messageId)?.threadRootId;
  if (chat.mainSessionParticipantId && participantId !== chat.mainSessionParticipantId) return { kind: "session", chatId: chat.id, memberId: participantId, messageId };
  if (rootId && !chat.mainSessionParticipantId) return { kind: "thread", chatId: chat.id, rootId, messageId };
  return { kind: "chat", chatId: chat.id, messageId };
};
