import type { Chat } from "../protocol/chats";
import type { Failure } from "../protocol/failures";
import type { Database } from "../storage/database";
import type { LocalStore } from "../storage/local";
import { createStore, type ReadableStore } from "../data/store";
import { isOwed, type EntryKind, type NewEntry, type QueueEntry } from "./entry";
import { isPicture } from "./message";

const KEPT = 200;
const TEXT_MAX_CHARS = 80;

/** One attempt that did not get through, as today's app keeps it. */
export interface SendFailure {
  /** Given by the database as it is written. */
  id?: number;
  entryId?: string;
  kind: EntryKind;
  conversationId: string;
  chatTitle?: string;
  /** What it was, short. */
  text: string;
  cause: Failure["cause"] | "refused";
  reason: string;
  attempt?: number;
  at: string;
  /** A chat that could not be started, once she had left the screen it was started from. */
  notStarted?: boolean;
}

/** Attempts of one thing that failed the same way one after another: one row of the log. */
export interface SendFailureGroup extends SendFailure {
  count: number;
  firstAt: string;
}

export interface SendLog {
  /** Newest first. */
  failures: ReadableStore<readonly SendFailure[]>;
  note(what: NewEntry | Unqueued, failure: Pick<SendFailure, "cause" | "reason" | "attempt" | "notStarted">): void;
  /** She opened the log: the header points at it no more, unless something still waits. */
  markSeen(): void;
  seenAt: ReadableStore<string>;
}

/** What did not come to an entry: a Stop whose turn the phone cannot name, a chat that could not be started. `text`: what it was, short. */
export type Unqueued = Pick<SendFailure, "kind" | "conversationId" | "text">;

type ChatOf = (conversationId: string) => Pick<Chat, "title" | "members"> | undefined;

export const createSendLog = (deps: { database: Database; local: LocalStore; chatOf: ChatOf }): SendLog & { load(): Promise<void> } => {
  const failures = createStore<readonly SendFailure[]>([]);
  const kept = deps.local.read("sendLogSeenAt");
  const seenAt = createStore(typeof kept === "string" ? kept : "");
  return {
    failures,
    seenAt,
    load: async () => failures.set((await deps.database.read(["sendFailures"], (transaction) => transaction.all("sendFailures"))).reverse()),
    note: (what, failure) => {
      const { kind, conversationId } = what;
      const chat = deps.chatOf(conversationId);
      const text = "text" in what ? what.text : textOf(what, chat);
      const record: SendFailure = {
        ...("eventId" in what ? { entryId: what.eventId } : {}),
        kind,
        conversationId,
        ...(chat?.title ? { chatTitle: chat.title } : {}),
        text: text.length > TEXT_MAX_CHARS ? `${text.slice(0, TEXT_MAX_CHARS - 1)}…` : text,
        ...failure,
        at: new Date().toISOString()
      };
      failures.set([record, ...failures.get()].slice(0, KEPT));
      // Nothing waits for it: a database in trouble must not hold the sending too.
      deps.database.write(["sendFailures"], async (transaction) => {
        transaction.put("sendFailures", record);
        const keys = await transaction.keys("sendFailures");
        for (const key of keys.slice(0, -KEPT)) transaction.remove("sendFailures", key);
      }).catch((error: unknown) => console.warn("The send log was not written.", error));
    },
    markSeen: () => {
      const now = new Date().toISOString();
      seenAt.set(now);
      deps.local.write("sendLogSeenAt", now);
    }
  };
};

/** Why the header points at the log: something still fails to go, or she has not seen that something was not taken. */
export const pointsAtLog = (entries: readonly QueueEntry[], failures: readonly SendFailure[], seenAt: string): "failing" | "not-started" | "refused" | undefined => {
  if (entries.some((entry) => isOwed(entry) && entry.failedAt)) return "failing";
  const unseen = failures.find((failure) => failure.notStarted || failure.cause === "refused");
  if (!unseen || unseen.at <= seenAt) return undefined;
  return unseen.notStarted ? "not-started" : "refused";
};

export const groupFailures = (failures: readonly SendFailure[]): SendFailureGroup[] => {
  const groups: SendFailureGroup[] = [];
  for (const failure of failures) {
    const last = groups.at(-1);
    if (last?.entryId && last.entryId === failure.entryId && last.reason === failure.reason) {
      last.count += 1;
      last.firstAt = failure.at;
    } else {
      groups.push({ ...failure, count: 1, firstAt: failure.at });
    }
  }
  return groups;
};

const textOf = (entry: NewEntry, chat: ReturnType<ChatOf>): string => {
  const title = chat?.title ? `“${chat.title}”` : "a chat";
  switch (entry.kind) {
    case "message.created": {
      const words = entry.payload.content.replace(/\s+/g, " ").trim();
      if (words) return words;
      return entry.payload.attachments?.every(isPicture) ? "A picture" : "An attachment";
    }
    case "message.system":
      return entry.payload.message.content;
    case "turn.stop":
    case "request.stop": {
      const { participantId } = entry.payload;
      const member = chat?.members?.find((item) => item.id === participantId);
      const action = entry.kind === "turn.stop" && entry.payload.sendNow ? "Send now" : "Stop";
      return member ? `${action} @${member.handle}` : action;
    }
    case "turn.edit":
      return "Edit a queued message";
    case "card.answer":
      return entry.payload.label || "Your answer";
    case "conversation.create":
      return entry.payload.conversation.title;
    case "message.remove":
      return "Dismiss a finished-answering note";
    case "conversation.pin":
      return `${entry.payload.pinned ? "Pin" : "Unpin"} ${title}`;
    case "conversation.view":
      return `Show ${title} in the ${entry.payload.view === "classic" ? "Classic" : "Sessions"} view`;
  }
};
