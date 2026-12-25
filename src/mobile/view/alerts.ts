import { urgentAlertAwaitsGotIt, urgentAlertOpen, type UrgentAlertView } from "../../shared/urgentAlerts";
import type { Place } from "../app/places";
import type { TimelineEvent } from "../protocol/timeline";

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
