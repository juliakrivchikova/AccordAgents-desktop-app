import { isKind, type QueueEntry } from "../queue/entry";
import type { LocalStore, WayBackMarks } from "../storage/local";
import { startedChats } from "../view/chats";
import type { ChatList } from "./server";
import { derive, type ReadableStore } from "./store";

const OUTCOME_MAX_CHARS = 200;

/**
 * The app before this one keeps marks beside the queue: what she answered to a
 * card, and which chats she started here. This one has it all from the queue,
 * and writes them only so that after a way back an answered card is not open
 * again, and a chat the server has not made yet is in the list. Returns how to stop.
 */
export const keepWayBack = (deps: { local: LocalStore; deviceId: string; openedAt: string; list: ReadableStore<ChatList>; queue: ReadableStore<{ entries: readonly QueueEntry[] }> }): (() => void) => {
  const marks = derive([deps.list, deps.queue], () => marksOf(deps.list.get(), deps.queue.get().entries, deps));
  let written: Partial<WayBackMarks> = {};
  const write = (): void => {
    const next = marks.get();
    if (next.answeredCards !== written.answeredCards) deps.local.write("answeredCards", next.answeredCards);
    if (next.startedChats !== written.startedChats) deps.local.write("startedChats", next.startedChats);
    if (next.ownChats !== written.ownChats) deps.local.write("ownChats", next.ownChats);
    written = next;
  };
  write();
  return marks.subscribe(write);
};

const marksOf = (list: ChatList, entries: readonly QueueEntry[], { deviceId, openedAt }: { deviceId: string; openedAt: string }): WayBackMarks => {
  const answers = entries.filter((entry) => isKind(entry, "card.answer")).filter((entry) => entry.status !== "superseded").sort((left, right) => left.order - right.order);
  return {
    answeredCards: Object.fromEntries(answers.map(({ eventId, createdAt, payload: { cardId, label } }) =>
      [cardId, { at: createdAt, eventId, operationId: eventId, ...(label ? { outcome: label.length > OUTCOME_MAX_CHARS ? `${label.slice(0, OUTCOME_MAX_CHARS - 1)}…` : label } : {}) }])),
    startedChats: startedChats(list, entries, openedAt).map((chat) => ({ ...chat, startedHere: true as const, deviceId })),
    ownChats: entries.filter((entry) => entry.kind === "conversation.create" && entry.status !== "refused").map((entry) => entry.conversationId)
  };
};
